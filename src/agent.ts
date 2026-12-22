import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { CompleteArgs, Completion, Provider, StreamUI } from "./providers/types.ts";
import { activePolicy, checkRequest, PolicyError } from "./policy.ts";
import { describeFlow, type FlowRecord } from "./dataflow.ts";
import { ALL_TOOLS, safePath, type ToolDef } from "./tools.ts";
import { c, out, toolLine, toolResultLine, diffPreview, section, activity, hasActivityBar, toolLabel, flowLine } from "./ui.ts";
import { MarkdownStream } from "./markdown.ts";
import type { MessageParam, Session } from "./session.ts";

type ToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export type Mode = "build" | "plan";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentOptions {
  provider: Provider;
  model: string;
  effort: Effort;
  /** the user chose the effort explicitly (only then is it sent to OpenAI-compatible servers) */
  effortExplicit?: boolean;
  autoApprove: boolean;
  /** Ask the user a question; resolves with their answer. Undefined = non-interactive. */
  ask?: (question: string) => Promise<string>;
}

// $ per million tokens (input, output, cache read). Cache writes are 1.25× input.
const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-fable-5-2": [8, 40, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
};

const MAX_TOOL_ROUNDS = 100;
/** compact automatically once the conversation uses this share of the context window */
const AUTO_COMPACT_AT = 0.85;

const SUMMARY_HEADER = "[Zusammenfassung der bisherigen Unterhaltung – der ältere Verlauf wurde komprimiert, um Platz zu sparen]";

const COMPACT_PROMPT = `Fasse die bisherige Unterhaltung so zusammen, dass die Arbeit in einem neuen Kontext nahtlos weitergehen kann. Rufe dafür keine Tools auf. Schreibe in der Sprache des Benutzers und sei konkret (Dateipfade, Funktionsnamen, Fehlermeldungen, Befehle).

Gliederung:
1. Ziel und Anfragen des Benutzers (inkl. der aktuellen, noch offenen Anfrage)
2. Wichtige Erkenntnisse über das Projekt
3. Geänderte und angelegte Dateien mit ihrem jetzigen Stand
4. Ausgeführte Befehle und Ergebnisse (Tests, Builds, Fehler)
5. Getroffene Entscheidungen und Wünsche des Benutzers
6. Offene Punkte und nächste Schritte`;

const SILENT_UI: StreamUI = {
  thinkingStart() {},
  thinking() {},
  textStart() {},
  text() {},
  toolStart() {},
  notice() {},
};

/** The chosen model could not be reached. The request is not sent anywhere else. */
export class UnavailableError extends Error {
  detail: string;
  constructor(detail: string) {
    super("Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet.");
    this.name = "UnavailableError";
    this.detail = detail;
  }
}

/** The SDKs wrap errors thrown by fetch (our policy guard) as connection errors. */
function findPolicyError(err: unknown): PolicyError | null {
  for (let e: unknown = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof PolicyError) return e;
  }
  return null;
}

/** 940 → "940", 62_300 → "62k", 1_000_000 → "1M" */
export function fmtTokens(n: number): string {
  return n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}

/** Append user content, merging into a trailing user message. */
function appendUser(messages: MessageParam[], content: MessageParam["content"]) {
  const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : (content ?? []);
  const last = messages.at(-1);
  if (last && last.role === "user") {
    const prev = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : (last.content ?? []);
    last.content = [...prev, ...blocks];
  } else {
    messages.push({ role: "user", content: blocks });
  }
}

/** Answer tool calls of a trailing assistant turn that never got results. */
function closeDangling(messages: MessageParam[], note: string) {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant" || typeof last.content === "string") return;
  const ids = last.content.filter((b) => b.type === "tool_use").map((b) => (b as ToolUseBlock).id);
  if (ids.length) {
    messages.push({
      role: "user",
      content: ids.map((id) => ({ type: "tool_result" as const, tool_use_id: id, content: note, is_error: true })),
    });
  }
}

/**
 * Keep roughly the newer half of a conversation, starting at a plain user
 * message (not a tool result) so the history stays valid.
 */
function dropOldestHalf(messages: MessageParam[]): MessageParam[] {
  const isPlainUser = (m: MessageParam) =>
    m.role === "user" && (typeof m.content === "string" || !(m.content ?? []).some((b) => b.type === "tool_result"));
  for (let i = Math.floor(messages.length / 2); i < messages.length; i++) {
    if (isPlainUser(messages[i]!)) {
      // thinking blocks belong to the full conversation; drop them from the shortened copy
      return messages.slice(i).map((m) =>
        m.role === "assistant" && typeof m.content !== "string"
          ? { ...m, content: (m.content ?? []).filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") }
          : m,
      );
    }
  }
  return [];
}

export class Agent {
  provider: Provider;
  mode: Mode = "build";
  private modeSent: Mode | null = null;
  private alwaysAllow = new Set<string>();
  private systemPrompt: string | null = null;
  usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  /** Size of the conversation as of the last request, in tokens (0 = not measured yet). */
  contextTokens = 0;
  /** contextTokens is an estimate (after /compact, before the next request) */
  private contextEstimated = false;
  /** every request of this run: where it went and what was new in it (memory only, never written to disk) */
  flows: FlowRecord[] = [];
  /** messages already sent to the provider (to tell what is new in the next request) */
  private sentCount = 0;
  private systemSent = false;
  private ruleFiles: string[] = [];

  session: Session;
  opts: AgentOptions;

  constructor(session: Session, opts: AgentOptions) {
    this.session = session;
    this.opts = opts;
    this.provider = opts.provider;
    // Resumed sessions already told the model which mode it was in.
    if (session.messages.length) this.modeSent = "build";
  }

  get root() {
    return this.session.root;
  }

  get messages(): MessageParam[] {
    return this.session.messages;
  }

  reset() {
    this.session.messages.length = 0;
    this.modeSent = null;
    this.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    this.contextTokens = 0;
    this.sentCount = 0;
    this.systemSent = false;
  }

  /**
   * The only way requests reach a model. Checks the admin policy first (also
   * for background work like summarizing), shows where the request goes and
   * what is new in it, and turns an unreachable model into a clear stop –
   * there is no fallback to another model.
   */
  private async request(args: CompleteArgs, ui: StreamUI, signal: AbortSignal, purpose: FlowRecord["purpose"]): Promise<Completion> {
    const policy = activePolicy();
    if (policy) checkRequest(policy, this.provider.id, this.provider.endpoint, args.model);

    const record = describeFlow({
      purpose,
      target: this.provider.label,
      endpoint: this.provider.endpoint,
      model: args.model,
      system: args.system,
      includeSystem: !this.systemSent,
      ruleFiles: this.ruleFiles,
      messages: args.messages,
      from: this.sentCount,
    });
    this.flows.push(record);
    this.systemSent = true;
    this.sentCount = args.messages.length;
    flowLine(record);

    try {
      return await this.provider.complete(args, ui, signal);
    } catch (err) {
      const blocked = findPolicyError(err);
      if (blocked) throw blocked;
      if (!this.provider.isAbort(err) && !signal.aborted && this.provider.isUnavailable(err)) {
        throw new UnavailableError(this.provider.describeError(err) ?? (err as Error)?.message ?? String(err));
      }
      throw err;
    }
  }

  get contextLimit(): number | null {
    return this.provider.contextLimit(this.opts.model);
  }

  /** e.g. "Kontext 62k / 1M (6 %)" */
  contextString(): string {
    if (!this.contextTokens) return "";
    const fmt = fmtTokens;
    const approx = this.contextEstimated ? "≈" : "";
    const limit = this.contextLimit;
    if (!limit) return `Kontext ${approx}${fmt(this.contextTokens)}`;
    const pct = Math.round((this.contextTokens / limit) * 100);
    const text = `Kontext ${approx}${fmt(this.contextTokens)} / ${fmt(limit)} (${pct} %)`;
    return pct >= AUTO_COMPACT_AT * 100 - 10 ? c.yellow(text) : text;
  }

  private needsCompaction(): boolean {
    const limit = this.contextLimit;
    return !!limit && this.contextTokens > limit * AUTO_COMPACT_AT && this.messages.length > 2;
  }

  /**
   * Replace the conversation with a summary written by the model.
   * Returns the token count before and (estimated) after, or null if there is nothing to compact.
   */
  async compact(signal: AbortSignal): Promise<{ before: number; after: number } | null> {
    if (this.messages.length < 2) return null;
    const system = await this.buildSystemPrompt();
    const tools = ALL_TOOLS.map((t) => t.spec);

    // Work on a copy; if even the summary request does not fit, leave out
    // the oldest part of the conversation until it does.
    let history = structuredClone(this.messages);
    let summary = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const req = structuredClone(history);
      if ((req.at(-1)?.role as string) === "system") req.pop();
      closeDangling(req, "Abgebrochen");
      appendUser(req, COMPACT_PROMPT);
      try {
        const res = await this.request(
          { model: this.opts.model, effort: "low", effortExplicit: false, system, tools, messages: req },
          SILENT_UI,
          signal,
          "Zusammenfassung",
        );
        this.addUsage(res);
        summary = res.content
          .filter((b) => b.type === "text")
          .map((b) => (b as { text: string }).text)
          .join("\n")
          .trim();
        break;
      } catch (err) {
        if (!this.provider.isContextOverflow(err)) throw err;
        history = dropOldestHalf(history);
        if (!history.length) throw err;
      }
    }
    if (!summary) throw new Error("Das Modell hat keine Zusammenfassung geliefert.");

    const before = this.contextTokens;
    this.session.messages.length = 0;
    this.session.messages.push({
      role: "user",
      content: [{ type: "text", text: `${SUMMARY_HEADER}\n\n${summary}` }],
    });
    this.modeSent = null;
    this.sentCount = 0;
    this.contextTokens = Math.round((system.length + summary.length) / 3.5);
    this.contextEstimated = true;
    return { before, after: this.contextTokens };
  }

  private addUsage(m: Completion) {
    this.usage.input += m.usage.input;
    this.usage.output += m.usage.output;
    this.usage.cacheRead += m.usage.cacheRead;
    this.usage.cacheWrite += m.usage.cacheWrite;
  }

  /** Files kodo changed in this session: "+" created, "~" modified (latest state wins). */
  changedFiles(): { path: string; created: boolean }[] {
    const seen = new Map<string, boolean>();
    for (const turn of [...this.undoStack, this.turnChanges]) {
      for (const ch of turn) if (!seen.has(ch.path)) seen.set(ch.path, ch.before === null);
    }
    return [...seen].map(([path, created]) => ({ path, created }));
  }

  /** Estimated cost in USD, or null when the model's prices are unknown. */
  costUsd(): number | null {
    const p = PRICES[this.opts.model];
    if (!p) return null;
    const u = this.usage;
    return (u.input * p[0] + u.cacheWrite * p[0] * 1.25 + u.cacheRead * p[2] + u.output * p[1]) / 1e6;
  }

  costString(): string {
    const u = this.usage;
    const tok = `${u.input + u.cacheRead + u.cacheWrite} in (${u.cacheRead} aus Cache) · ${u.output} out`;
    const p = PRICES[this.opts.model];
    if (!p) return tok;
    const usd = (u.input * p[0] + u.cacheWrite * p[0] * 1.25 + u.cacheRead * p[2] + u.output * p[1]) / 1e6;
    return `${tok} · ≈ $${usd.toFixed(4)}`;
  }

  private async buildSystemPrompt(): Promise<string> {
    if (this.systemPrompt) return this.systemPrompt;
    let projectRules = "";
    for (const name of ["AGENTS.md", "CLAUDE.md", "KODO.md"]) {
      try {
        const text = await fs.readFile(nodePath.join(this.root, name), "utf8");
        projectRules += `\n\n<project_instructions file="${name}">\n${text.trim()}\n</project_instructions>`;
        this.ruleFiles.push(name);
      } catch {
        /* file not present */
      }
    }
    const isGit = await fs
      .stat(nodePath.join(this.root, ".git"))
      .then(() => true)
      .catch(() => false);
    // Kept stable for the whole session so the prompt cache stays warm.
    this.systemPrompt = `You are kodo, a coding agent running in the user's terminal. You help with software engineering tasks in the project at the working directory below: reading and explaining code, fixing bugs, implementing features, running commands and tests.

How to work:
- Explore before you change: use glob, grep, list_dir and read_file to understand the relevant code. Read a file before editing it.
- Make focused changes with edit_file; use write_file for new files. Match the project's existing style.
- Verify your work when practical (run the build, tests or the program with bash) and report honestly what you checked.
- Tool calls that do not depend on each other can be made in parallel in one turn.
- The user can reject a tool call. If that happens, adjust your approach instead of retrying the same call.
- Keep replies short and in the language the user writes in. Use Markdown sparingly; it is shown raw in a terminal. Reference code as path:line.
- Never invent file contents or command output; use the tools.
- Do not commit, push or do anything destructive unless the user asks.

The session runs in one of two modes, announced by system messages: in "plan" mode you may only use read-only tools (read_file, glob, grep, list_dir) and should research and propose a plan; in "build" mode you may change files and run commands.

<env>
Working directory: ${this.root}
Git repository: ${isGit ? "yes" : "no"}
Platform: ${os.platform()} ${os.release()}
Date: ${new Date().toISOString().slice(0, 10)}
</env>${projectRules}`;
    return this.systemPrompt;
  }

  /** Add a user message; merges into a dangling user turn (e.g. after an abort). */
  private pushUser(content: MessageParam["content"]) {
    // A mode system message must be followed by an assistant turn. If the
    // request after it failed, drop it; it is sent again with this turn.
    if ((this.messages.at(-1)?.role as string) === "system") {
      this.messages.pop();
      this.modeSent = null;
    }
    appendUser(this.messages, content);
  }

  /** If the last assistant turn has tool calls without results (abort), answer them. */
  private closeDanglingToolUses(note: string) {
    closeDangling(this.messages, note);
  }

  /** Extra context (e.g. output of a "!" shell command) sent with the next message. */
  private pending: string[] = [];
  /** File snapshots per turn, newest last, for /undo. */
  private undoStack: { path: string; before: string | null }[][] = [];
  private turnChanges: { path: string; before: string | null }[] = [];

  addContext(text: string) {
    this.pending.push(text);
  }

  get undoAvailable() {
    return this.undoStack.length;
  }

  /** Restore the files changed in the most recent turn. Returns the restored paths. */
  async undo(): Promise<string[]> {
    const changes = this.undoStack.pop();
    if (!changes) return [];
    const restored: string[] = [];
    for (const ch of [...changes].reverse()) {
      const abs = safePath(this.root, ch.path);
      if (ch.before === null) await fs.rm(abs, { force: true });
      else await fs.writeFile(abs, ch.before, "utf8");
      restored.push(ch.path);
    }
    const unique = [...new Set(restored)];
    this.addContext(
      `[Hinweis von kodo: Der Benutzer hat mit /undo die Dateiänderungen deiner letzten Antwort rückgängig gemacht: ${unique.join(", ")}. Diese Dateien sind wieder im vorherigen Zustand.]`,
    );
    return unique;
  }

  /** Text of the last assistant answer (for /copy). */
  lastAnswer(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!;
      if (m.role !== "assistant" || typeof m.content === "string") continue;
      const text = m.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("\n")
        .trim();
      if (text) return text;
    }
    return "";
  }

  async run(userText: string, signal: AbortSignal): Promise<void> {
    this.turnChanges = [];
    if (this.needsCompaction()) await this.autoCompact(signal, "Kontext fast voll");
    try {
      await this.runTurn(userText, signal);
    } finally {
      if (this.turnChanges.length) this.undoStack.push(this.turnChanges);
      this.turnChanges = [];
      section("plain");
      activity("");
    }
  }

  private async autoCompact(signal: AbortSignal, reason: string) {
    out(c.yellow(`\n⟲ ${reason} – komprimiere den bisherigen Verlauf …\n`));
    const r = await this.compact(signal);
    if (r) out(c.gray(`✓ Verlauf zusammengefasst (${fmtTokens(r.before)} → ≈${fmtTokens(r.after)} Tokens)\n`));
  }

  private announceMode() {
    if (this.modeSent === this.mode) return;
    const text =
      this.mode === "plan"
        ? "Mode: plan. Only read-only tools are allowed. Research and propose a concrete plan; do not modify files or run commands."
        : "Mode: build. You may edit files and run commands.";
    this.messages.push({ role: "system", content: text } as unknown as MessageParam);
    this.modeSent = this.mode;
  }

  private async runTurn(userText: string, signal: AbortSignal): Promise<void> {
    this.closeDanglingToolUses("Vom Benutzer abgebrochen");
    if (this.pending.length) {
      userText = [...this.pending, userText].join("\n\n");
      this.pending = [];
    }
    this.pushUser(userText);
    if (!this.session.title) this.session.title = userText.slice(0, 60).replace(/\s+/g, " ");

    // Announce mode changes with a mid-conversation system message: it keeps
    // the cached prefix intact (unlike editing the top-level system prompt).
    this.announceMode();

    const system = await this.buildSystemPrompt();
    const tools = ALL_TOOLS.map((t) => t.spec);
    let retries = 0;
    let compacted = false;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let message: Completion;
      let midLine = false;
      let inThinking = false;
      const md = new MarkdownStream(out);
      const ui: StreamUI = {
        thinkingStart: () => {
          md.flush();
          inThinking = true;
          out("\n");
          section("thinking");
          activity("denkt nach");
          out(c.gray("✻ "));
        },
        thinking: (d) => {
          out(c.italic(c.gray(d)));
          midLine = true;
        },
        textStart: () => {
          md.flush();
          if (inThinking) out("\n");
          inThinking = false;
          section("assistant");
          activity("schreibt");
          out("\n");
        },
        text: (d) => {
          md.push(d);
          midLine = true;
        },
        toolStart: (name) => {
          md.flush();
          inThinking = false;
          activity(`bereitet ${toolLabel(name)} vor`);
          // without a status bar, show progress in the output
          if (!hasActivityBar()) out(c.gray(`\n… ${name}`));
        },
        notice: (msg) => {
          md.flush();
          section("plain");
          out(c.yellow(`\n${msg}\n`));
        },
      };
      activity("wartet auf Antwort");
      try {
        message = await this.request(
          { model: this.opts.model, effort: this.opts.effort, effortExplicit: !!this.opts.effortExplicit, system, tools, messages: this.messages },
          ui,
          signal,
          "Antwort",
        );
        retries = 0;
      } catch (err) {
        md.flush();
        if (this.provider.isAbort(err) || signal.aborted) {
          out(c.yellow("\n⏹ abgebrochen\n"));
          return;
        }
        // blocked by policy or model unreachable: stop clearly, never retry elsewhere
        if (err instanceof PolicyError || err instanceof UnavailableError) throw err;
        // Conversation no longer fits: summarize it once and carry on.
        if (this.provider.isContextOverflow(err) && !compacted) {
          compacted = true;
          await this.autoCompact(signal, "Kontext voll");
          appendUser(this.messages, "Fahre jetzt mit der aktuellen Aufgabe aus der Zusammenfassung fort.");
          this.announceMode();
          continue;
        }
        // Unparseable streamed tool input or a dropped connection: re-issue the turn.
        if (this.provider.isRetryable(err) && retries++ < 2) {
          out(c.yellow(`\n↻ Verbindung/Tool-Eingabe fehlerhaft, neuer Versuch …\n`));
          continue;
        }
        throw err;
      }
      md.flush();
      if (midLine) out("\n");
      section("plain");

      this.addUsage(message);
      const u = message.usage;
      this.contextTokens = u.input + u.cacheRead + u.cacheWrite + u.output;
      this.contextEstimated = false;

      if (message.stopReason === "refusal") {
        out(c.red("\n✖ Das Modell hat diese Anfrage abgelehnt.\n"));
        // The refused turn is not added to history, so the user can rephrase.
        return;
      }
      if (message.stopReason === "pause_turn") {
        this.messages.push({ role: "assistant", content: message.content });
        continue;
      }

      const toolUses = message.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
      if (toolUses.length && message.stopReason === "max_tokens") {
        out(c.red("\n✖ Antwort am Token-Limit abgeschnitten – Tool-Aufruf wird nicht ausgeführt.\n"));
        return;
      }

      // Pass content back unchanged (thinking + fallback blocks included).
      this.messages.push({ role: "assistant", content: message.content });
      if (!toolUses.length) return;

      const results: ToolResult[] = [];
      for (const use of toolUses) {
        if (signal.aborted) {
          results.push({ type: "tool_result", tool_use_id: use.id, content: "Vom Benutzer abgebrochen", is_error: true });
          continue;
        }
        results.push(await this.execTool(use, signal));
      }
      this.messages.push({ role: "user", content: results });
      if (signal.aborted) {
        out(c.yellow("\n⏹ abgebrochen\n"));
        return;
      }
    }
    out(c.yellow(`\n⚠ Maximal ${MAX_TOOL_ROUNDS} Tool-Runden erreicht.\n`));
  }

  private async snapshot(path: string) {
    // Keep only the first snapshot of a file per turn: that is the state to go back to.
    if (this.turnChanges.some((c) => c.path === path)) return;
    let before: string | null = null;
    try {
      before = await fs.readFile(safePath(this.root, path), "utf8");
    } catch {
      before = null; // file did not exist yet
    }
    this.turnChanges.push({ path, before });
  }

  private async execTool(use: ToolUseBlock, signal: AbortSignal): Promise<ToolResult> {
    const err = (content: string): ToolResult => {
      toolResultLine(content, true);
      return { type: "tool_result", tool_use_id: use.id, content, is_error: true };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const def: ToolDef<any> | undefined = ALL_TOOLS.find((t) => t.name === use.name);
    if (!def) {
      toolLine(use.name, "");
      return err(`Unbekanntes Tool: ${use.name}`);
    }
    // Streamed tool input is not validated server-side: validate before running.
    const parsed = def.schema.safeParse(use.input);
    if (!parsed.success) {
      toolLine(use.name, "(ungültige Eingabe)");
      return err(JSON.stringify({ INVALID_INPUT: parsed.error.issues.map((i: { message: string }) => i.message), input: use.input }));
    }
    const input = parsed.data;
    toolLine(def.name, def.describe(input));

    if (def.mutating) {
      if (this.mode === "plan") return err("Im Plan-Modus nicht erlaubt (nur lesende Tools). Schlage die Änderung stattdessen vor.");
      if (def.name === "edit_file") diffPreview(input.old_string, input.new_string);
      const verdict = await this.permit(def.name);
      if (verdict !== true) return err(verdict);
    }

    try {
      if (def.name === "write_file" || def.name === "edit_file") await this.snapshot(input.path);
      activity(`${toolLabel(def.name)} ${def.describe(input).split("\n")[0]!.slice(0, 60)}`);
      const result = await def.run(input, { root: this.root, signal });
      toolResultLine(result, false);
      return { type: "tool_result", tool_use_id: use.id, content: result };
    } catch (e) {
      return err(`Fehler: ${(e as Error).message}`);
    }
  }

  /** true = allowed, otherwise the reason it was denied. */
  private async permit(toolName: string): Promise<true | string> {
    if (this.opts.autoApprove || this.alwaysAllow.has(toolName)) return true;
    if (!this.opts.ask) return "Nicht erlaubt: kodo läuft nicht-interaktiv ohne --yolo.";
    const answer = (await this.opts.ask(c.yellow(`  Erlauben? [j]a / [i]mmer für ${toolName} / [n]ein (oder Feedback): `))).trim();
    const a = answer.toLowerCase();
    if (a === "" || a === "j" || a === "y" || a === "ja" || a === "yes") return true;
    if (a === "i" || a === "a" || a === "immer" || a === "always") {
      this.alwaysAllow.add(toolName);
      return true;
    }
    if (a === "n" || a === "nein" || a === "no") return "Der Benutzer hat diesen Tool-Aufruf abgelehnt.";
    return `Der Benutzer hat abgelehnt und schreibt: ${answer}`;
  }
}
