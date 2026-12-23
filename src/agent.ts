/**
 * The agent: one conversation with a model and the loop that works on it.
 * Send the conversation, show the answer, carry out the tool calls in it, send
 * the results back – until the model answers without calling a tool.
 *
 * What happens in detail is in src/agent/:
 *
 *   requests.ts       every request to a model: policy check, data-flow log
 *   instructions.ts   the system prompt: rules of the project, skills
 *   stream.ts         showing an answer while it arrives
 *   run-tools.ts      carrying out tool calls and checks
 *   approvals.ts      asking the user first
 *   changes.ts        changed files, /undo and /redo
 *   formatting.ts     formatters after file changes
 *   dialog.ts         plans, questions
 *   tasks.ts          the task list the model keeps for the user
 *   progress.ts       what has been done, counted by kodo itself
 *   subagents.ts      sub-agents (subagent-loop.ts, subagent-files.ts)
 *   messages.ts       helpers for the list of messages
 *   usage.ts          tokens and cost
 *   types.ts          types used by others as well
 */
import { tr } from "./i18n.ts";
import { ticketRequest, type FlowRecord } from "./dataflow.ts";
import { PolicyError } from "./policy.ts";
import type { CompleteArgs, Completion, Provider, ToolSpec } from "./providers/types.ts";
import type { MessageParam, Session } from "./session.ts";
import { loadPrefs } from "./prefs.ts";
import { activity, c, flowLine, out, section } from "./ui.ts";
import { YouTrack } from "./youtrack.ts";
import { Approvals } from "./agent/approvals.ts";
import { ChangeLog, type UndoResult } from "./agent/changes.ts";
import { Instructions } from "./agent/instructions.ts";
import { appendUser, closeDangling, copyMessages, dropOldestHalf, isSystem, removeImages, textOf, toolCallsIn, userContent } from "./agent/messages.ts";
import { Requests, SILENT, UnavailableError } from "./agent/requests.ts";
import { ToolRunner } from "./agent/run-tools.ts";
import { AnswerView } from "./agent/stream.ts";
import type { AgentOptions, ImageInput, Mode, Prepared, Task, Turn } from "./agent/types.ts";
import { Progress } from "./agent/progress.ts";
import { checkOff } from "./agent/tasks.ts";
import { UsageMeter, fmtTokens } from "./agent/usage.ts";

export * from "./agent/types.ts";
export { YES, askUser, isYes } from "./agent/approvals.ts";
export { UnavailableError } from "./agent/requests.ts";
export { fmtTokens } from "./agent/usage.ts";

const MAX_TOOL_ROUNDS = 100;
/** how often failed checks are handed back to the model per message */
const MAX_CHECK_ROUNDS = 3;
/** how often a dropped connection is tried again */
const MAX_RETRIES = 2;
/** compact automatically once the conversation uses this share of the context window */
const AUTO_COMPACT_AT = 0.85;
/** HTTP codes with which servers refuse pictures */
const REFUSED_CONTENT = [400, 415, 422];

/** What stays the same, and what is counted, while one message is worked on. */
interface Work {
  signal: AbortSignal;
  system: string;
  tools: ToolSpec[];
  /** the conversation got new pictures; if the server refuses them, they are removed */
  pictures: boolean;
  retries: number;
  compacted: boolean;
  checkRounds: number;
}

export class Agent {
  session: Session;
  opts: AgentOptions;
  provider: Provider;
  mode: Mode = "build";

  /** the user's messages in this conversation, for /rewind */
  turns: Turn[] = [];
  /** task list of the model for the current job */
  tasks: Task[] = [];
  /** the model has sent the list since the latest message, so it is about the current job */
  tasksUpdated = false;
  /** what kodo itself has counted for the current message */
  readonly progress = new Progress();
  /** set by the full-screen view before a message: its position in the transcript */
  nextMark: number | undefined;
  /** next message the user wrote while the model was working, or null */
  waiting: (() => Promise<Prepared | null>) | null = null;

  /** size of the conversation as of the last request, in tokens (0 = not measured yet) */
  contextTokens = 0;
  /** contextTokens is an estimate (after /compact, before the next request) */
  private contextEstimated = false;
  /** the mode the model was last told about */
  private modeSent: Mode | null = null;
  /** extra context sent with the next message, e.g. the output of a "!" command */
  private pending: string[] = [];

  readonly approvals: Approvals;
  readonly changes: ChangeLog;
  readonly instructions: Instructions;
  readonly requests = new Requests();
  readonly meter = new UsageMeter();
  private tools: ToolRunner;

  constructor(session: Session, opts: AgentOptions) {
    this.session = session;
    this.opts = opts;
    this.provider = opts.provider;
    this.approvals = new Approvals(opts, () => this.root);
    this.instructions = new Instructions(() => this.root, () => this.canReadTickets);
    this.changes = new ChangeLog(() => this.root, {
      add: (note) => this.addContext(note),
      withdraw: (note) => {
        const at = this.pending.indexOf(note);
        if (at >= 0) this.pending.splice(at, 1);
        return at >= 0;
      },
    });
    this.tools = new ToolRunner(this);
    // resumed sessions already told the model which mode it was in
    if (session.messages.length) this.modeSent = "build";
  }

  get root() {
    return this.session.root;
  }

  get messages(): MessageParam[] {
    return this.session.messages;
  }

  get canReadTickets(): boolean {
    return !!this.opts.youtrack && loadPrefs().youtrack !== false;
  }

  /** For reading tickets, or null. Every request goes into the data-flow log and is shown with `show`. */
  youtrack(show: (r: FlowRecord) => void = flowLine): YouTrack | null {
    const access = this.opts.youtrack;
    if (!access || !this.canReadTickets) return null;
    return new YouTrack(access, (what, bytes, short) => {
      const record = ticketRequest(access.url, what, bytes, short);
      this.flows.push(record);
      show(record);
      return () => (record.delivered = true);
    });
  }

  /** Every request of this run, for /datenfluss. */
  get flows(): FlowRecord[] {
    return this.requests.log;
  }

  /** Start over with an empty conversation. Changed files stay on the list for /undo. */
  reset() {
    this.messages.length = 0;
    this.modeSent = null;
    this.contextTokens = 0;
    this.pending = [];
    this.turns = [];
    this.tasks = [];
    this.progress.reset();
    this.meter.reset();
    this.approvals.forget();
    this.changes.forgetRedo();
    this.refreshInstructions();
  }

  /** Read project rules and skills again before the next message. */
  refreshInstructions() {
    this.instructions.refresh();
  }

  /** Extra context (e.g. output of a "!" shell command) sent with the next message. */
  addContext(text: string) {
    this.pending.push(text);
  }

  /** Text of the last assistant answer (for /copy). */
  lastAnswer(): string {
    for (const m of [...this.messages].reverse()) {
      if (m.role !== "assistant" || typeof m.content === "string") continue;
      const text = textOf(m.content as Completion["content"]).trim();
      if (text) return text;
    }
    return "";
  }

  // ---------------------------------------------------------------- size and cost

  get usage() {
    return this.meter.total;
  }

  costUsd(): number | null {
    return this.meter.costUsd(this.opts.model);
  }

  costString(): string {
    return this.meter.text(this.opts.model);
  }

  get contextLimit(): number | null {
    return this.provider.contextLimit(this.opts.model);
  }

  /** e.g. "Kontext 62k / 1M (6 %)" */
  contextString(): string {
    if (!this.contextTokens) return "";
    const approx = this.contextEstimated ? "≈" : "";
    const used = fmtTokens(this.contextTokens);
    const limit = this.contextLimit;
    if (!limit) return tr`Kontext ${approx}${used}`;
    const percent = Math.round((this.contextTokens / limit) * 100);
    const text = tr`Kontext ${approx}${used} / ${fmtTokens(limit)} (${percent} %)`;
    return percent >= AUTO_COMPACT_AT * 100 - 10 ? c.yellow(text) : text;
  }

  // ---------------------------------------------------------------- going back

  /**
   * Go back to before a message, as if it had never been sent. With `files`,
   * file changes made since then are undone too (except files edited later).
   */
  async rewind(turn: Turn, files: boolean): Promise<UndoResult> {
    const restored = new Set<string>();
    let conflicts: string[] = [];
    while (files && this.changedSince(turn) && !conflicts.length) {
      const r = await this.undo();
      r.restored.forEach((path) => restored.add(path));
      conflicts = r.conflicts;
    }
    const { before } = turn;
    this.messages.splice(0, Infinity, ...before.messages);
    this.session.title = before.title;
    this.modeSent = before.modeSent;
    this.contextTokens = before.contextTokens;
    this.contextEstimated = before.contextEstimated;
    this.pending = [...before.pending];
    this.turns.length = Math.max(0, this.turns.indexOf(turn));
    this.tasks = [];
    this.progress.reset();
    this.changes.forgetRedo();
    return { restored: [...restored], conflicts };
  }

  /** Were files changed since this message? */
  changedSince(turn: Turn): boolean {
    return this.changes.depth > turn.undoDepth;
  }

  undo(force = false): Promise<UndoResult> {
    this.progress.reset(); // what it counted is no longer there
    return this.changes.undo(force);
  }

  redo(): Promise<UndoResult> {
    return this.changes.redo();
  }

  get undoAvailable() {
    return this.changes.depth;
  }

  get redoAvailable() {
    return this.changes.redoDepth;
  }

  changedFiles() {
    return this.changes.files();
  }

  // ---------------------------------------------------------------- requests besides the conversation

  /** Model and effort for a request; the effort is only sent to some servers when the user chose it. */
  private get settings() {
    return { model: this.opts.model, effort: this.opts.effort, effortExplicit: !!this.opts.effortExplicit };
  }

  private get prompt() {
    return { id: this.instructions.id, contents: this.instructions.contents };
  }

  /** One-off request without tools and without touching the conversation. */
  async draft(text: string, purpose: "Commit-Nachricht", signal: AbortSignal): Promise<string> {
    const args: CompleteArgs = {
      model: this.opts.model,
      effort: "low",
      effortExplicit: false,
      system: "You write Git commit messages. Reply with the message only.",
      tools: [],
      messages: [{ role: "user", content: [{ type: "text", text }] }],
    };
    const answer = await this.requests.send(this.provider, args, SILENT, signal, { purpose });
    this.meter.add(answer.usage, this.opts.model);
    return textOf(answer.content).trim();
  }

  /** The conversation so far plus one more text of the user, as a copy. */
  private async withQuestion(messages: MessageParam[], text: string, openCalls: string): Promise<Pick<CompleteArgs, "system" | "tools" | "messages">> {
    const system = await this.instructions.systemPrompt();
    const copy = copyMessages(messages);
    if (isSystem(copy.at(-1))) copy.pop();
    closeDangling(copy, openCalls);
    appendUser(copy, text);
    // the tools stay in the request: servers reject a history with tool calls otherwise
    return { system, tools: this.instructions.toolSpecs(), messages: copy };
  }

  /**
   * Side question (/btw): answered from what the conversation already holds,
   * also while the model is working. Neither question nor answer is kept.
   */
  async aside(question: string, signal: AbortSignal, view: { flow(r: FlowRecord): void; text(delta: string): void }): Promise<void> {
    const rule = tr`[Zwischenfrage: Antworte kurz und direkt mit dem, was du schon weißt. Rufe keine Tools auf und arbeite nicht an der Aufgabe weiter.]`;
    const args = { ...this.settings, ...(await this.withQuestion(this.messages, `${rule}\n\n${question}`, tr`Läuft noch`)) };
    let shown = false;
    const show = (delta: string) => {
      shown ||= !!delta.trim();
      view.text(delta);
    };
    const answer = await this.requests.send(this.provider, args, { ...SILENT, text: show }, signal, { purpose: "Zwischenfrage", prompt: this.prompt, show: view.flow });
    this.meter.add(answer.usage, this.opts.model);
    if (shown || signal.aborted) return;
    const text = textOf(answer.content);
    if (!text.trim()) throw new Error(tr`Das Modell wollte dafür erst Dateien lesen. Stell die Frage als normale Nachricht.`);
    view.text(text);
  }

  // ---------------------------------------------------------------- summarizing

  /**
   * Replace the conversation with a summary written by the model.
   * Returns the token count before and (estimated) after, or null if there is nothing to compact.
   */
  async compact(signal: AbortSignal): Promise<{ before: number; after: number } | null> {
    if (this.messages.length < 2) return null;
    const { summary, system } = await this.summarize(signal);
    const before = this.contextTokens;
    this.messages.splice(0, Infinity, { role: "user", content: [{ type: "text", text: `${summaryHeader()}\n\n${summary}` }] });
    this.modeSent = null;
    this.contextTokens = Math.round((system.length + summary.length) / 3.5);
    this.contextEstimated = true;
    return { before, after: this.contextTokens };
  }

  /** Let the model write the summary; leaves out old parts if even that request is too long. */
  private async summarize(signal: AbortSignal): Promise<{ summary: string; system: string }> {
    let history = copyMessages(this.messages);
    for (let attempt = 1; ; attempt++) {
      const args: CompleteArgs = { model: this.opts.model, effort: "low", effortExplicit: false, ...(await this.withQuestion(history, compactPrompt(), tr`Abgebrochen`)) };
      try {
        const answer = await this.requests.send(this.provider, args, SILENT, signal, { purpose: "Zusammenfassung", prompt: this.prompt });
        this.meter.add(answer.usage, this.opts.model);
        const summary = textOf(answer.content).trim();
        if (summary) return { summary, system: args.system };
      } catch (err) {
        if (!this.provider.isContextOverflow(err)) throw err;
        // even this request does not fit: leave out the oldest part
        history = dropOldestHalf(history);
        if (!history.length) throw err;
        if (attempt < 4) continue;
      }
      throw new Error(tr`Das Modell hat keine Zusammenfassung geliefert.`);
    }
  }

  private async autoCompact(signal: AbortSignal, reason: string) {
    out(c.yellow(tr`\n⟲ ${reason} – komprimiere den bisherigen Verlauf …\n`));
    const r = await this.compact(signal);
    if (r) out(c.gray(tr`✓ Verlauf zusammengefasst (${fmtTokens(r.before)} → ≈${fmtTokens(r.after)} Tokens)\n`));
  }

  private get almostFull(): boolean {
    const limit = this.contextLimit;
    return !!limit && this.contextTokens > limit * AUTO_COMPACT_AT && this.messages.length > 2;
  }

  // ---------------------------------------------------------------- working on a message

  /** Handle one message of the user. Returns when the model is done or was stopped. */
  async run(text: string, signal: AbortSignal, extra: { typed?: string; images?: ImageInput[] } = {}): Promise<void> {
    this.beginTurn(extra.typed ?? text);
    if (this.tasks.every((t) => t.status === "done")) this.tasks = [];
    this.tasksUpdated = false;
    this.progress.reset();
    if (this.almostFull) await this.autoCompact(signal, tr`Kontext fast voll`);
    try {
      await this.work(text, extra.images ?? [], signal);
    } finally {
      this.changes.closeTurn();
      section("plain");
      activity("");
    }
  }

  /** Remember the state before a message, for /rewind. */
  private beginTurn(typed: string) {
    this.changes.closeTurn();
    this.turns.push({
      text: typed,
      mark: this.nextMark,
      undoDepth: this.changes.depth,
      // messages are replaced, never changed in place, so a shallow copy is enough
      before: {
        messages: [...this.messages],
        modeSent: this.modeSent,
        contextTokens: this.contextTokens,
        contextEstimated: this.contextEstimated,
        pending: [...this.pending],
        title: this.session.title,
      },
    });
    this.nextMark = undefined;
  }

  /** The loop: ask, carry out tool calls, ask again. */
  private async work(text: string, images: ImageInput[], signal: AbortSignal): Promise<void> {
    this.addMessage(text, images);
    const system = await this.instructions.systemPrompt();
    const tools = this.instructions.toolSpecs();
    const work: Work = { signal, system, tools, pictures: images.length > 0, retries: 0, compacted: false, checkRounds: 0 };

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const answer = await this.ask(work);
      if (answer === "again") continue;
      if (answer === "stop" || !(await this.handle(answer, work))) return;
    }
    out(c.yellow(tr`\n⚠ Maximal ${MAX_TOOL_ROUNDS} Tool-Runden erreicht.\n`));
  }

  /** Put the user's message, and what was waiting for it, into the conversation. */
  private addMessage(text: string, images: ImageInput[]) {
    closeDangling(this.messages, tr`Vom Benutzer abgebrochen`);
    const full = [...this.pending, text].join("\n\n");
    this.pending = [];
    this.pushUser(userContent(full, images));
    if (!this.session.title) this.session.title = full.slice(0, 60).replace(/\s+/g, " ");
    this.announceMode();
  }

  /** Add a user message; merges into a dangling user turn (e.g. after an abort). */
  private pushUser(content: MessageParam["content"]) {
    // A mode message must be followed by an answer. If the request after it
    // failed, drop it; it is sent again with this message.
    if (isSystem(this.messages.at(-1))) {
      this.messages.pop();
      this.modeSent = null;
    }
    appendUser(this.messages, content);
  }

  /**
   * Tell the model which mode it is in, if that changed. As a message in the
   * conversation it keeps the cached beginning intact, unlike a change of the
   * system prompt.
   */
  private announceMode() {
    if (this.modeSent === this.mode) return;
    const text =
      this.mode === "plan"
        ? "Mode: plan. Only read-only tools are allowed. Research, then show a concrete plan with present_plan; do not modify files or run commands. Questions that need no plan are answered normally."
        : "Mode: build. You may edit files and run commands.";
    this.messages.push({ role: "system", content: text } as unknown as MessageParam);
    this.modeSent = this.mode;
  }

  /** Send the conversation and show the answer. */
  private async ask(work: Work): Promise<Completion | "again" | "stop"> {
    const view = new AnswerView();
    activity(tr`wartet auf Antwort`);
    let answer: Completion;
    try {
      const args = { ...this.settings, system: work.system, tools: work.tools, messages: this.messages };
      answer = await this.requests.send(this.provider, args, view, work.signal, { purpose: "Antwort", prompt: this.prompt });
    } catch (err) {
      view.failed();
      return this.recover(err, work);
    }
    view.end();
    work.retries = 0;
    this.meter.add(answer.usage, this.opts.model);
    const { input, cacheRead, cacheWrite, output } = answer.usage;
    this.contextTokens = input + cacheRead + cacheWrite + output;
    this.contextEstimated = false;
    return answer;
  }

  /** A request failed: try again if that makes sense, otherwise throw what the user should see. */
  private async recover(err: unknown, work: Work): Promise<"again" | "stop"> {
    if (this.provider.isAbort(err) || work.signal.aborted) return this.aborted();
    // the picture would make every following request fail as well: take it out again
    if (work.pictures && REFUSED_CONTENT.includes((err as { status?: number }).status ?? 0) && removeImages(this.messages)) {
      throw new Error(tr`${this.provider.label} hat die Anfrage mit Bild abgelehnt. Vermutlich versteht ${this.opts.model} keine Bilder. Das Bild wurde aus der Unterhaltung entfernt. (${(err as Error).message})`);
    }
    // blocked by policy or model unreachable: stop clearly, never retry elsewhere
    if (err instanceof PolicyError || err instanceof UnavailableError) throw err;
    // the conversation no longer fits: summarize it once and carry on
    if (this.provider.isContextOverflow(err) && !work.compacted) {
      work.compacted = true;
      await this.autoCompact(work.signal, tr`Kontext voll`);
      appendUser(this.messages, tr`Fahre jetzt mit der aktuellen Aufgabe aus der Zusammenfassung fort.`);
      this.announceMode();
      return "again";
    }
    // unreadable tool input or a dropped connection
    if (this.provider.isRetryable(err) && work.retries++ < MAX_RETRIES) {
      out(c.yellow(tr`\n↻ Verbindung/Tool-Eingabe fehlerhaft, neuer Versuch …\n`));
      return "again";
    }
    if (this.provider.isRetryable(err)) throw new Error(tr`Die Verbindung zu ${this.provider.label} bricht immer wieder ab (${(err as Error).message}). Die Unterhaltung ist noch da: „weiter“ versucht es noch einmal.`);
    throw err;
  }

  private aborted(): "stop" {
    out(c.yellow(tr`\n⏹ abgebrochen\n`));
    return "stop";
  }

  /** Keep the answer and do what it asks for. Returns true if the model should go on. */
  private async handle(answer: Completion, work: Work): Promise<boolean> {
    const { content, stopReason } = answer;
    if (work.signal.aborted) {
      // some providers end the stream quietly when aborted: keep the text, drop unfinished tool calls
      const text = content.filter((b) => b.type === "text");
      if (text.length) this.messages.push({ role: "assistant", content: text });
      out(c.yellow(tr`\n⏹ abgebrochen – die Antwort ist unvollständig\n`));
      return false;
    }
    if (stopReason === "refusal") {
      // not added to the conversation, so the user can rephrase
      out(c.red(tr`\n✖ Das Modell hat diese Anfrage abgelehnt.\n`));
      return false;
    }
    const calls = toolCallsIn(content);
    const paused = stopReason === "pause_turn";
    if (calls.length && stopReason === "max_tokens") {
      out(c.red(tr`\n✖ Antwort am Token-Limit abgeschnitten – Tool-Aufruf wird nicht ausgeführt.\n`));
      return false;
    }
    // the content goes back unchanged, including thinking
    this.messages.push({ role: "assistant", content });
    if (paused) return true;
    if (stopReason === "max_tokens") out(c.yellow(tr`\n⚠ Die Antwort ist am Limit des Servers abgeschnitten. Mit „weiter“ geht sie weiter.\n`));
    else if (!calls.length && !content.some((b) => b.type === "text" && b.text.trim())) out(c.yellow(tr`\n⚠ ${this.provider.label} hat nichts geantwortet. Frag noch einmal oder formuliere es anders.\n`));
    return calls.length ? this.runCalls(calls, work) : this.check(work);
  }

  private async runCalls(calls: ReturnType<typeof toolCallsIn>, work: Work): Promise<boolean> {
    const results = await this.tools.runAll(calls, work.signal);
    this.messages.push({ role: "user", content: results });
    if (!work.signal.aborted) {
      if (await this.takeWaiting()) work.pictures = true;
      // an approved plan switches to build mode in the middle of the work
      this.announceMode();
    }
    if (!work.signal.aborted) return true;
    this.aborted();
    return false;
  }

  /** Hand over what the user wrote while the tools ran. Returns true if pictures came along. */
  private async takeWaiting(): Promise<boolean> {
    let pictures = false;
    for (let m: Prepared | null | undefined; (m = await this.waiting?.()); ) {
      this.beginTurn(m.typed);
      appendUser(this.messages, userContent(m.text, m.images));
      pictures ||= m.images.length > 0;
    }
    return pictures;
  }

  /** The model is done: run the checks. A failed one goes back to it, a few times at most. */
  private async check(work: Work): Promise<boolean> {
    const report = await this.tools.runChecks(work.signal);
    if (work.signal.aborted) return false;
    if (!report) {
      if (!this.progress.checkFailed) this.tasks = checkOff(this.tasks);
      return false;
    }
    if (++work.checkRounds > MAX_CHECK_ROUNDS) {
      out(c.yellow(tr`\n⚠ Prüfung schlägt nach ${MAX_CHECK_ROUNDS} Korrekturversuchen weiter fehl.\n`));
      return false;
    }
    this.pushUser(report);
    return true;
  }
}

/** Beginning of the message that replaces a summarized conversation. */
const summaryHeader = () => tr`[Zusammenfassung der bisherigen Unterhaltung – der ältere Verlauf wurde komprimiert, um Platz zu sparen]`;

const compactPrompt = () => tr`Fasse die bisherige Unterhaltung so zusammen, dass die Arbeit in einem neuen Kontext nahtlos weitergehen kann. Rufe dafür keine Tools auf. Schreibe in der Sprache des Benutzers und sei konkret (Dateipfade, Funktionsnamen, Fehlermeldungen, Befehle).

Gliederung:
1. Ziel und Anfragen des Benutzers (inkl. der aktuellen, noch offenen Anfrage)
2. Wichtige Erkenntnisse über das Projekt
3. Geänderte und angelegte Dateien mit ihrem jetzigen Stand
4. Ausgeführte Befehle und Ergebnisse (Tests, Builds, Fehler)
5. Getroffene Entscheidungen und Wünsche des Benutzers
6. Offene Punkte und nächste Schritte`;
