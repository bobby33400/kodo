/** Carries out the tool calls of the main agent: check the input, ask the user, do it, show the result. */
import { tr } from "../i18n.ts";
import type { Agent } from "../agent.ts";
import type { FlowRecord } from "../dataflow.ts";
import { diffLines, renderDiff } from "../diff.ts";
import { execText, runCommand, type ExecResult } from "../exec.ts";
import { Checkpoint } from "../git.ts";
import { childEnv, clean, isSensitiveFile, resolveInside } from "../safety.ts";
import { namesTicket, parseId } from "../ticket-id.ts";
import { ALL_TOOLS, applyChange, planChange, type PlannedChange, type ToolDef } from "../tools.ts";
import { activity, c, liveOutput, out, section, toolLabel, toolLine, toolResultLine } from "../ui.ts";
import { ALL_FILES } from "./approvals.ts";
import { askQuestion, presentPlan } from "./dialog.ts";
import { AutoFormat } from "./formatting.ts";
import { toolResult, type ToolResult, type ToolUse } from "./messages.ts";
import { SubAgents, invalidInput } from "./subagents.ts";
import { showTasks } from "./tasks.ts";

/** sub-agents working at the same time */
const MAX_PARALLEL_AGENTS = 4;
/** preview length before asking; "v" shows the rest */
const PREVIEW_LINES = 200;
/** tools that only read, so several can run at the same time */
const READERS = ["read_file", "grep", "glob", "list_dir"];
const MAX_PARALLEL_READS = 10;
const TICKET_READERS = ["youtrack_read", "youtrack_search"];
/** "always" for tickets is remembered under this key */
const ALL_TICKETS = "read:YouTrack";
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
/** length of a command or file name in the status bar */
const STATUS_CHARS = 60;

/** Something that ends the tool call with a message for the model: denied, or not possible now. */
class Refused extends Error {}

export class ToolRunner {
  private agent: Agent;
  private formatter: AutoFormat;
  private subAgents: SubAgents;

  constructor(agent: Agent) {
    this.agent = agent;
    this.formatter = new AutoFormat(agent);
    this.subAgents = new SubAgents(agent);
  }

  /** reads that were started ahead of their turn */
  private started = new Map<ToolUse, Promise<string>>();

  /** Run calls in order. Sub-agents asked for together work at the same time, and so do calls that only read. */
  async runAll(uses: ToolUse[], signal: AbortSignal): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    this.started.clear();
    while (results.length < uses.length) {
      const rest = uses.slice(results.length);
      if (!this.started.has(rest[0]!) && !signal.aborted) await this.startReads(rest, signal);
      const others = rest.findIndex((use) => use.name !== "agent");
      const agents = others < 0 ? rest.length : others;
      const group = rest.slice(0, Math.max(1, Math.min(agents, MAX_PARALLEL_AGENTS)));
      if (signal.aborted) results.push(...group.map((use) => toolResult(use, tr`Vom Benutzer abgebrochen`, true)));
      else results.push(...(await Promise.all(group.map((use) => this.run(use, signal)))));
    }
    return results;
  }

  /**
   * Start the reads at the beginning of the list. They are still shown and
   * answered one after the other. Stops at the first call that is not a plain
   * read: a secret file needs a question first, a change must not be overtaken.
   */
  private async startReads(uses: ToolUse[], signal: AbortSignal) {
    const { root } = this.agent;
    for (const use of uses.slice(0, MAX_PARALLEL_READS)) {
      const tool = READERS.includes(use.name) ? ALL_TOOLS.find((t) => t.name === use.name) : undefined;
      const input = tool?.schema.safeParse(use.input).data;
      if (!tool || !input) return;
      const secret = await resolveInside(root, input.path ?? ".").then((path) => isSensitiveFile(root, path), () => true);
      if (secret) return;
      const result = tool.run(input, { root, signal });
      result.catch(() => {}); // reported when its turn comes
      this.started.set(use, result);
    }
  }

  /** One call from start to finish. Never throws: whatever goes wrong becomes a result the model can react to. */
  private async run(use: ToolUse, signal: AbortSignal): Promise<ToolResult> {
    const failed = (text: string) => {
      toolResultLine(text, true);
      return toolResult(use, text, true);
    };
    const tool = ALL_TOOLS.find((t) => t.name === use.name);
    if (!tool) {
      toolLine(use.name, "");
      return failed(tr`Unbekanntes Tool: ${use.name}`);
    }
    // the servers do not check the input of a streamed tool call
    const parsed = tool.schema.safeParse(use.input);
    if (!parsed.success) {
      toolLine(use.name, tr`(ungültige Eingabe)`);
      return failed(invalidInput(parsed.error.issues, use.input));
    }
    const input = parsed.data;
    if (tool.name === "read_file") this.agent.progress.exploring(input.path);
    else if (READERS.includes(tool.name) || TICKET_READERS.includes(tool.name) || tool.name === "agent") this.agent.progress.exploring();
    try {
      // these show themselves in their own way
      if (tool.name === "agent") return await this.subAgents.run(use, input, signal);
      if (tool.name === "tasks") return toolResult(use, showTasks(this.agent, input.tasks));
      if (tool.name === "ask_user") return toolResult(use, await askQuestion(this.agent, input.question, input.options ?? [], signal));
      if (tool.name === "present_plan") return toolResult(use, await presentPlan(this.agent, input.plan, input.steps ?? [], signal));

      const line = toolLine(tool.name, tool.describe(input));
      const result = TICKET_READERS.includes(tool.name) ? await this.readTickets(tool, input, line.flow, signal) : await this.perform(tool, input, signal, this.started.get(use));
      toolResultLine(result, false, tool.name);
      return toolResult(use, result);
    } catch (e) {
      return failed(e instanceof Refused ? e.message : tr`Fehler: ${(e as Error).message}`);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async perform(tool: ToolDef, input: any, signal: AbortSignal, started?: Promise<string>): Promise<string> {
    if (tool.mutating && this.agent.mode === "plan") {
      throw new Refused(tr`Im Plan-Modus nicht erlaubt (nur lesende Tools). Schlage die Änderung stattdessen vor.`);
    }
    if (tool.name === "write_file" || tool.name === "edit_file") return this.changeFile(tool.name, input, signal);
    if (tool.name === "bash") return this.bash(input.command, input.timeout_ms, signal);
    if (tool.name === "read_file" || tool.name === "grep") await this.guardSecrets(input.path ?? ".", signal);
    activity(`${toolLabel(tool.name)} ${tool.describe(input).split("\n")[0]!.slice(0, STATUS_CHARS)}`);
    return started ?? tool.run(input, { root: this.agent.root, signal, skills: this.agent.instructions.skills });
  }

  // ---------------------------------------------------------------- files

  /** Work out the change, show it, ask, write it, format it, and remember it for /undo. */
  private async changeFile(name: "write_file" | "edit_file", input: Parameters<typeof planChange>[1], signal: AbortSignal): Promise<string> {
    const { agent } = this;
    const change = await planChange(name, input, agent.root);
    const secret = await isSensitiveFile(agent.root, change.abs);
    const title = `${toolLabel(name)} ${change.path}`;
    const verdict = await agent.approvals.request({
      label: `${title}?`,
      remember: secret ? undefined : { key: ALL_FILES, text: tr`alle Dateien` },
      preview: (all) => previewChange(change, all),
      secret,
      signal,
    });
    if (verdict !== true) throw new Refused(verdict);

    const format = await this.formatter.prepare(change, signal);
    activity(title);
    const written = await applyChange(change);
    const formatted = await format?.();
    agent.changes.record({ path: change.path, before: change.before, after: formatted?.after ?? change.after });
    agent.progress.fileChanged(change.path);
    return written + (formatted?.note ?? "");
  }

  /** Reading a file with passwords or keys sends them to the provider, so the user decides – even with --yolo. */
  private async guardSecrets(path: string, signal: AbortSignal) {
    const { root, provider, approvals } = this.agent;
    if (!(await isSensitiveFile(root, await resolveInside(root, path)))) return;
    const verdict = await approvals.request({
      label: tr`Geheime Datei ${path} an ${provider.label} senden?`,
      preview: () => out(c.yellow(tr`    ⚠ ${clean(path)} enthält vermutlich Zugangsdaten. Der Inhalt ginge an ${provider.label}.\n`)),
      secret: true,
      signal,
    });
    if (verdict !== true) throw new Refused(verdict);
  }

  /**
   * Tickets can hold personal or confidential things, and what is read goes to
   * the model. Those the user has named are read right away, others (also the
   * hits of a search) only after a question.
   */
  private async readTickets(tool: ToolDef, input: { id?: string; query?: string }, show: (r: FlowRecord) => void, signal: AbortSignal): Promise<string> {
    const { root, provider, approvals, turns } = this.agent;
    const youtrack = this.agent.youtrack(show);
    const id = youtrack && input.id ? parseId(input.id, youtrack.access.url).id : null;
    const named = !!id && turns.some((t) => namesTicket(t.text, id));
    if (youtrack && !named && !approvals.allows(ALL_TICKETS)) {
      const verdict = await approvals.request({
        label: id ? tr`YouTrack: ${id} lesen?` : tr`YouTrack durchsuchen?`,
        remember: { key: ALL_TICKETS, text: tr`alle Tickets` },
        preview: () => out(c.gray(tr`    Der Inhalt geht an ${provider.label}.\n`)),
        signal,
      });
      if (verdict !== true) throw new Refused(verdict);
    }
    activity(`${toolLabel(tool.name)} ${tool.describe(input).slice(0, STATUS_CHARS)}`);
    return tool.run(input, { root, signal, youtrack });
  }

  // ---------------------------------------------------------------- commands

  private async bash(command: string, timeoutMs: number | undefined, signal: AbortSignal): Promise<string> {
    const verdict = await this.agent.approvals.command(command, tr`Bash ausführen?`, signal);
    if (verdict !== true) throw new Refused(verdict);
    activity(`Bash ${clean(command).split("\n")[0]!.slice(0, STATUS_CHARS)}`);
    return execText(await this.exec(command, signal, Math.min(timeoutMs ?? COMMAND_TIMEOUT_MS, MAX_TIMEOUT_MS)));
  }

  /** Run a command and record the files it changed (in Git projects), so /undo covers them. */
  private async exec(command: string, signal: AbortSignal, timeoutMs: number): Promise<ExecResult> {
    const { root, opts, changes, progress } = this.agent;
    const checkpoint = await Checkpoint.create(root);
    const finished = progress.commandStarted(command);
    const result = await runCommand(command, { cwd: root, env: childEnv(opts.hiddenEnv, opts.passEnv), signal, timeoutMs, onData: liveOutput() });
    const seen = await checkpoint?.finish();
    seen?.changes.forEach((change) => {
      changes.record(change);
      progress.fileChanged(change.path, true);
    });
    if (!result.aborted) finished(result.code === 0 && !result.timedOut);
    if (seen && !seen.complete) out(c.yellow(tr`    ⚠ Nicht alle Änderungen dieses Befehls konnten für /undo gesichert werden.\n`));
    return result;
  }

  /**
   * Run the configured checks (/check) if files changed. Returns a report for
   * the model when one fails, null when there is nothing for it to do.
   */
  async runChecks(signal: AbortSignal): Promise<string | null> {
    const { opts, changes, mode, approvals } = this.agent;
    const checks = opts.checks ?? [];
    if (!checks.length || !changes.unchecked || mode === "plan") return null;
    const failed: string[] = [];
    for (const command of checks) {
      toolLine(tr`Prüfung`, command);
      const verdict = await approvals.command(command, tr`Prüfung ausführen?`, signal);
      if (verdict !== true) {
        toolResultLine(verdict, true);
        continue;
      }
      activity(tr`Prüfung ${clean(command).slice(0, STATUS_CHARS)}`);
      const r = await this.exec(command, signal, MAX_TIMEOUT_MS);
      if (r.aborted) return null;
      const ok = r.code === 0 && !r.timedOut;
      toolResultLine(ok ? tr`✓ bestanden` : execText(r), false, ok ? "" : "bash");
      if (!ok) failed.push(`$ ${command}\n${execText(r)}`);
    }
    changes.unchecked = false;
    section("plain");
    if (!failed.length) return null;
    return tr`[Automatische Prüfung nach deinen Änderungen ist fehlgeschlagen. Behebe die Ursache; ändere nicht die Prüfung selbst. Wenn der Fehler nichts mit deiner Änderung zu tun hat, sag das.]\n\n${failed.join("\n\n")}`;
  }
}

/** Print the change as a diff. Returns true if it was too long to show completely. */
function previewChange(change: PlannedChange, all: boolean): boolean {
  const isText = (b: Buffer | null) => !b || !b.subarray(0, 8000).includes(0);
  if (!isText(change.before) || !isText(change.after)) {
    out(c.gray(tr`    Binärdatei: ${change.before?.length ?? 0} → ${change.after.length} Bytes\n`));
    return false;
  }
  const lines = diffLines(change.before?.toString("utf8") ?? "", change.after.toString("utf8"));
  const { text, hidden } = renderDiff(lines, all ? Infinity : PREVIEW_LINES, change.path);
  const added = lines.filter((l) => l.kind === "+").length;
  const removed = lines.filter((l) => l.kind === "-").length;
  const size = [added ? `+${added}` : "", removed ? `−${removed}` : ""].filter(Boolean).join(" ") || "0";
  out(c.gray(`    ${change.before ? tr`Änderung` : tr`Neue Datei`}: ${size} ${added + removed === 1 ? tr`Zeile` : tr`Zeilen`}\n`) + (text ? text + "\n" : ""));
  if (hidden) out(c.yellow(tr`    … ${hidden} weitere Zeilen nicht gezeigt – mit v vollständig anzeigen\n`));
  return hidden > 0;
}
