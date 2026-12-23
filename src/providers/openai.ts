/**
 * OpenAI and every server with the same interface (company servers, Ollama …).
 * Such servers differ in detail, so unknown settings are left out step by step
 * instead of failing. Translates between Anthropic's message format and theirs.
 */
import { tr } from "../i18n.ts";
import OpenAI from "openai";
import { directFetch } from "../policy.ts";
import type { MessageParam } from "../session.ts";
import type { CompleteArgs, Completion, ContentBlock, Effort, Provider, StopReason, StreamUI } from "./types.ts";

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;

/**
 * OpenAI Chat Completions provider. Also works with any OpenAI-compatible
 * server via OPENAI_BASE_URL (Ollama, OpenRouter, LM Studio, Groq, …).
 */
export class OpenAIProvider implements Provider {
  name = "openai" as const;
  label: string;
  defaultModel: string;
  private client: OpenAI;
  /** Highest reasoning_effort this server accepted; null = not limited yet. */
  private effortCap: Effort | null = null;
  /** The server rejects reasoning_effort entirely: stop sending it. */
  private effortOff = false;

  /** Without options: api.openai.com (or OPENAI_BASE_URL) with OPENAI_API_KEY. */
  private contextLimits: Record<string, number>;

  id?: string;

  constructor(
    opts: {
      id?: string;
      label?: string;
      baseURL?: string;
      apiKey?: string;
      defaultModel?: string;
      contextLimits?: Record<string, number>;
      /** used to enforce the admin policy on every HTTP request */
      fetch?: typeof fetch;
      /** ignore OPENAI_BASE_URL / OPENAI_API_KEY from the environment */
      ignoreEnv?: boolean;
    } = {},
  ) {
    this.id = opts.id;
    this.label = opts.label ?? "openai";
    this.contextLimits = opts.contextLimits ?? {};
    this.defaultModel = opts.defaultModel ?? process.env.OPENAI_MODEL ?? "gpt-5";
    const env = opts.ignoreEnv ? {} : process.env;
    const baseURL = opts.baseURL ?? env.OPENAI_BASE_URL;
    // Local servers like Ollama need no key, but the SDK insists on one.
    const apiKey = opts.apiKey ?? env.OPENAI_API_KEY ?? (baseURL ? "local" : undefined);
    this.client = new OpenAI({ apiKey, baseURL, fetch: opts.fetch ?? directFetch, logLevel: "off" }); // its messages would end up in the middle of the screen
  }

  /**
   * Send the conversation and pass the answer on while it arrives. Collects tool
   * calls, which come in pieces, and returns everything in Anthropic's format.
   */
  async complete(args: CompleteArgs, ui: StreamUI, signal: AbortSignal, alive?: () => void): Promise<Completion> {
    const tools: ChatTool[] = args.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description ?? "", parameters: t.input_schema as Record<string, unknown> },
    }));

    const base = {
      model: args.model,
      messages: toOpenAIMessages(args.system, args.messages),
      ...(tools.length ? { tools } : {}),
      stream: true as const,
      stream_options: { include_usage: true },
    };

    // Try the chosen effort, then step down (max → xhigh → high), then leave
    // the parameter out if the server does not know it at all.
    const wanted = args.effortExplicit && !this.effortOff ? effortLadder(args.effort, this.effortCap) : [];
    const attempts: (Effort | null)[] = [...wanted, null];
    let stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk> | undefined;
    for (const level of attempts) {
      try {
        stream = await this.client.chat.completions.create(
          level ? { ...base, reasoning_effort: level } : base,
          { signal },
        );
      } catch (err) {
        if (level && isEffortRejection(err)) continue;
        throw err;
      }
      if (wanted.length && level !== wanted[0]) {
        if (level) {
          this.effortCap = level;
          ui.notice(tr`ℹ ${this.label} unterstützt Effort „${args.effort}“ nicht – nutze „${level}“.`);
        } else {
          this.effortOff = true;
          ui.notice(tr`ℹ ${this.label}/${args.model} unterstützt keinen Effort – wird für diese Sitzung weggelassen.`);
        }
      }
      break;
    }
    if (!stream) throw new Error(tr`Keine Antwort vom Server`);

    let text = "";
    let textStarted = false;
    let thinkingStarted = false;
    let finish: string | null = null;
    const calls: { id: string; name: string; args: string }[] = [];
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

    for await (const chunk of stream) {
      alive?.();
      if (chunk.usage) {
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        usage.input = chunk.usage.prompt_tokens - cached;
        usage.cacheRead = cached;
        usage.output = chunk.usage.completion_tokens;
      }
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta as typeof choice.delta & { reasoning_content?: string; reasoning?: string };

      // Some compatible servers (DeepSeek, OpenRouter, Ollama) stream reasoning text.
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) {
        if (!thinkingStarted) ui.thinkingStart();
        thinkingStarted = true;
        ui.thinking(reasoning);
      }
      if (delta.content) {
        if (!textStarted) ui.textStart();
        textStarted = true;
        text += delta.content;
        ui.text(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const call = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) {
          call.name += tc.function.name;
          ui.toolStart(call.name);
        }
        if (tc.function?.arguments) call.args += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    if (!finish && !signal.aborted) {
      // the connection ended early; half a tool call must not run
      if (calls.length || !text) throw new Error(tr`Die Verbindung brach mitten in der Antwort ab.`);
      ui.notice(tr`⚠ Die Verbindung endete vorzeitig, die Antwort ist vielleicht unvollständig.`);
    }

    const content: ContentBlock[] = [];
    if (text) content.push({ type: "text", text, citations: null } as ContentBlock);
    calls.filter(Boolean).forEach((call, i) => {
      let input: unknown;
      try {
        input = call.args ? JSON.parse(call.args) : {};
      } catch {
        // Fails schema validation in the agent, which reports it back to the model.
        input = { INVALID_JSON: call.args };
      }
      content.push({ type: "tool_use", id: call.id || `call_${Date.now()}_${i}`, name: call.name, input } as ContentBlock);
    });

    const map: Record<string, StopReason> = {
      stop: "end_turn",
      tool_calls: "tool_use",
      function_call: "tool_use",
      length: "max_tokens",
      content_filter: "refusal",
    };
    let stopReason = map[finish ?? ""] ?? "other";
    // Some servers report "stop" even when they returned tool calls.
    if (calls.length && stopReason === "end_turn") stopReason = "tool_use";
    return { content, stopReason, usage };
  }

  isRetryable(err: unknown) {
    return !(err instanceof OpenAI.APIError);
  }

  contextLimit(model: string): number | null {
    if (this.contextLimits[model]) return this.contextLimits[model]!;
    if (this.label !== "openai") return null; // custom server: only what the config says
    // Rough values for well-known OpenAI models; override via config "limit.context".
    if (/^gpt-4\.1/.test(model)) return 1_000_000;
    if (/^gpt-5/.test(model)) return 400_000;
    if (/^(o3|o4)/.test(model)) return 200_000;
    if (/^gpt-4o/.test(model)) return 128_000;
    return null;
  }

  isContextOverflow(err: unknown) {
    if (!(err instanceof OpenAI.APIError) || (err.status !== 400 && err.status !== 413)) return false;
    const code = (err as { code?: string | null }).code;
    return code === "context_length_exceeded" || /context length|context window|maximum context|too many tokens|prompt is too long|reduce the length/i.test(err.message);
  }

  get endpoint(): string {
    return this.client.baseURL;
  }

  isUnavailable(err: unknown) {
    if (err instanceof OpenAI.APIConnectionError || err instanceof OpenAI.NotFoundError) return true;
    if (!(err instanceof OpenAI.APIError) || typeof err.status !== "number") return false;
    if (err.status >= 500) return true;
    // many OpenAI-compatible servers answer an unknown model with 400
    return err.status === 400 && /model.{0,80}(not found|does not exist|unknown|not available|not supported|nicht)/i.test(err.message);
  }

  isAbort(err: unknown) {
    return err instanceof OpenAI.APIUserAbortError;
  }

  describeError(e: unknown): string | null {
    if (e instanceof OpenAI.AuthenticationError) {
      return this.label === "openai"
        ? tr`OpenAI-Key ungültig oder fehlt (Server: ${this.client.baseURL}). OPENAI_API_KEY prüfen.`
        : tr`Key für ${this.label} ungültig oder fehlt (Server: ${this.client.baseURL}). apiKey in der Konfiguration prüfen.`;
    }
    if (e instanceof OpenAI.RateLimitError) return tr`Rate-Limit oder Guthaben erschöpft: ${e.message}`;
    if (e instanceof OpenAI.NotFoundError) return tr`Modell nicht gefunden: ${e.message} (mit -m ein anderes wählen)`;
    if (e instanceof OpenAI.APIConnectionError) return tr`Keine Verbindung zu ${this.client.baseURL}: ${e.message}`;
    if (e instanceof OpenAI.APIError) return tr`Fehler von ${this.label} ${e.status ?? ""}: ${e.message}`;
    return null;
  }
}

const STRONG: Effort[] = ["max", "xhigh", "high"];

/** Effort levels to try, strongest first, never above what the server accepted before. */
export function effortLadder(effort: Effort, cap: Effort | null): Effort[] {
  if (!STRONG.includes(effort)) return [effort];
  const from = Math.max(STRONG.indexOf(effort), cap && STRONG.includes(cap) ? STRONG.indexOf(cap) : 0);
  return STRONG.slice(from);
}

/** A 400/422 that complains about the reasoning/effort parameter (unknown or invalid value). */
function isEffortRejection(err: unknown): boolean {
  if (!(err instanceof OpenAI.APIError)) return false;
  if (err.status !== 400 && err.status !== 422) return false;
  return /reasoning|effort/i.test(err.message);
}

/** Translate the stored (Anthropic-format) history to Chat Completions messages. */
export function toOpenAIMessages(system: string, messages: MessageParam[]): ChatMessage[] {
  const result: ChatMessage[] = [{ role: "system", content: system }];
  for (const m of messages as Array<{ role: string; content: MessageParam["content"] }>) {
    const blocks = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);

    if (m.role === "system") {
      result.push({ role: "system", content: blocks.map((b) => ("text" in b ? b.text : "")).join("\n") });
    } else if (m.role === "user") {
      const texts: string[] = [];
      const images: string[] = [];
      for (const b of blocks) {
        if (b.type === "tool_result") {
          const c = b.content;
          const body = typeof c === "string" ? c : (c ?? []).map((x) => ("text" in x ? x.text : "")).join("\n");
          result.push({ role: "tool", tool_call_id: b.tool_use_id, content: (b.is_error ? "ERROR: " : "") + body });
        } else if (b.type === "text") {
          texts.push(b.text);
        } else if (b.type === "image" && b.source.type === "base64") {
          images.push(`data:${b.source.media_type};base64,${b.source.data}`);
        }
      }
      if (images.length) {
        result.push({
          role: "user",
          content: [...(texts.length ? [{ type: "text" as const, text: texts.join("\n\n") }] : []), ...images.map((url) => ({ type: "image_url" as const, image_url: { url } }))],
        });
      } else if (texts.length) result.push({ role: "user", content: texts.join("\n\n") });
    } else if (m.role === "assistant") {
      const text = blocks
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("");
      const toolCalls = blocks
        .filter((b) => b.type === "tool_use")
        .map((b) => {
          const u = b as { id: string; name: string; input: unknown };
          return { id: u.id, type: "function" as const, function: { name: u.name, arguments: JSON.stringify(u.input) } };
        });
      // Thinking/fallback blocks from Claude are dropped here.
      if (!text && !toolCalls.length) continue;
      result.push({ role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
    }
  }
  return result;
}
