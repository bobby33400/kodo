/** Claude through Anthropic's own interface: streaming, thinking, prompt caching. */
import { tr } from "../i18n.ts";
import Anthropic from "@anthropic-ai/sdk";
import { directFetch } from "../policy.ts";
import type { CompleteArgs, Completion, Provider, StopReason, StreamUI } from "./types.ts";

export interface AnthropicProviderOptions {
  id?: string;
  label?: string;
  baseURL?: string;
  apiKey?: string;
  defaultModel?: string;
  /** used to enforce the admin policy on every HTTP request */
  fetch?: typeof fetch;
}

export class AnthropicProvider implements Provider {
  name = "anthropic" as const;
  id?: string;
  label: string;
  defaultModel: string;
  private opts: AnthropicProviderOptions;
  private _client: Anthropic | null = null;

  constructor(opts: AnthropicProviderOptions = {}) {
    this.opts = opts;
    this.id = opts.id;
    this.label = opts.label ?? "anthropic";
    this.defaultModel = opts.defaultModel ?? "claude-opus-5-5";
  }

  private get client() {
    return (this._client ??= new Anthropic({
      ...(this.opts.baseURL ? { baseURL: this.opts.baseURL } : {}),
      ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
      fetch: this.opts.fetch ?? directFetch,
      logLevel: "off", // its messages would end up in the middle of the screen
    }));
  }

  get endpoint(): string {
    return this.opts.baseURL ?? process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com";
  }

  /** Send the conversation and pass the answer on while it arrives. */
  async complete(args: CompleteArgs, ui: StreamUI, signal: AbortSignal, alive?: () => void): Promise<Completion> {
    const stream = this.client.beta.messages.stream(
      {
        model: args.model,
        max_tokens: 64000,
        system: args.system,
        tools: args.tools,
        messages: args.messages,
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: args.effort },
        cache_control: { type: "ephemeral" },
        // No server-side fallback: a request is answered by the chosen model or not at all.
      },
      { signal },
    );
    stream.on("streamEvent", (event) => {
      alive?.();
      if (event.type === "content_block_start") {
        const b = event.content_block;
        if (b.type === "thinking") ui.thinkingStart();
        else if (b.type === "text") ui.textStart();
        else if (b.type === "tool_use") ui.toolStart(b.name);
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "thinking_delta") ui.thinking(event.delta.thinking);
        else if (event.delta.type === "text_delta") ui.text(event.delta.text);
      }
    });
    const m = await stream.finalMessage();

    const known: StopReason[] = ["end_turn", "tool_use", "max_tokens", "refusal", "pause_turn"];
    return {
      content: m.content,
      stopReason: known.includes(m.stop_reason as StopReason) ? (m.stop_reason as StopReason) : "other",
      usage: {
        input: m.usage.input_tokens,
        output: m.usage.output_tokens,
        cacheRead: m.usage.cache_read_input_tokens ?? 0,
        cacheWrite: m.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }

  isRetryable(err: unknown) {
    return !(err instanceof Anthropic.APIError) && !isMissingLogin(err);
  }

  contextLimit(model: string): number | null {
    // Current Claude models have 1M tokens; Haiku 4.5 and older models 200K.
    if (/^claude-(haiku-4|3|sonnet-4-5|opus-4-5|opus-4-1|opus-4-0|sonnet-4-0)/.test(model)) return 200_000;
    return model.startsWith("claude-") ? 1_000_000 : null;
  }

  isContextOverflow(err: unknown) {
    return err instanceof Anthropic.BadRequestError && /prompt is too long|context window|too many tokens/i.test(err.message);
  }

  isUnavailable(err: unknown) {
    if (err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.NotFoundError) return true;
    if (err instanceof Anthropic.APIError && typeof err.status === "number" && (err.status >= 500 || err.status === 529)) return true;
    return false;
  }

  isAbort(err: unknown) {
    return err instanceof Anthropic.APIUserAbortError;
  }

  describeError(e: unknown): string | null {
    if (e instanceof Anthropic.AuthenticationError || isMissingLogin(e)) {
      return tr`Nicht angemeldet: ANTHROPIC_API_KEY setzen oder \`ant auth login\` ausführen.`;
    }
    if (e instanceof Anthropic.RateLimitError) return tr`Rate-Limit erreicht – kurz warten und erneut versuchen.`;
    if (e instanceof Anthropic.NotFoundError) return tr`Modell oder Endpunkt nicht gefunden: ${e.message}`;
    if (e instanceof Anthropic.APIError) return tr`API-Fehler ${e.status ?? ""}: ${e.message}`;
    return null;
  }
}

const isMissingLogin = (e: unknown) => e instanceof Error && e.message.includes("Could not resolve authentication method");
