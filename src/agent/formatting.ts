/** Runs the project's formatter after a file change (which one: src/format.ts). */
import { tr } from "../i18n.ts";
import fs from "node:fs/promises";
import type { Agent } from "../agent.ts";
import { runCommand } from "../exec.ts";
import { findFormatter, formatNote, type Formatter } from "../format.ts";
import { loadPrefs } from "../prefs.ts";
import { childEnv, clean } from "../safety.ts";
import type { PlannedChange } from "../tools.ts";
import { activity, c, out } from "../ui.ts";

const TIMEOUT_MS = 20_000;
/** lines of a formatter's error message the model gets to see */
const ERROR_LINES = 15;

/** Content of the file afterwards, and what the model is told about it. */
export interface Formatted {
  after: Buffer;
  note: string;
}

export class AutoFormat {
  /** formatters the user declined for this session */
  private declined = new Set<string>();
  /** did the file follow the formatter before kodo's first change? */
  private followed = new Map<string, boolean>();
  private agent: Agent;

  constructor(agent: Agent) {
    this.agent = agent;
  }

  /**
   * To be called before the change is written. Returns what to run after it,
   * or null. Files that did not follow the formatter before are left alone:
   * otherwise a small change would come with a rewrite of the whole file.
   */
  async prepare(change: PlannedChange, signal: AbortSignal): Promise<(() => Promise<Formatted>) | null> {
    const setting = loadPrefs().format;
    if (setting === false) return null;
    const formatter = await findFormatter(this.agent.root, change.abs, this.agent.opts.formatters ?? {}, setting === true);
    if (!formatter || !(await this.allowed(formatter, signal))) return null;
    if (!(await this.follows(formatter, change, signal))) return null;
    return () => this.format(formatter, change, signal);
  }

  private run(command: string, signal: AbortSignal) {
    const { root, opts } = this.agent;
    return runCommand(command, { cwd: root, env: childEnv(opts.hiddenEnv, opts.passEnv), signal, timeoutMs: TIMEOUT_MS });
  }

  /** Formatters run programs of the project, so they need approval like any command. */
  private async allowed(f: Formatter, signal: AbortSignal): Promise<boolean> {
    if (this.declined.has(f.name)) return false;
    const remember = { key: `format:${f.name}`, text: tr`${f.name} für alle Dateien` };
    const verdict = await this.agent.approvals.command(f.write, tr`Formatierer ${f.name} ausführen?`, signal, remember);
    if (verdict === true) return true;
    this.declined.add(f.name);
    out(c.gray(tr`    ${f.name} bleibt für diese Sitzung aus.\n`));
    return false;
  }

  private async follows(f: Formatter, change: PlannedChange, signal: AbortSignal): Promise<boolean> {
    const key = `${f.name} ${change.path}`;
    if (!change.before) this.followed.set(key, true);
    else if (f.check && !this.followed.has(key)) {
      activity(`${f.name} ${change.path}`);
      const ok = (await this.run(f.check, signal)).code === 0;
      this.followed.set(key, ok);
      if (!ok) out(c.gray(tr`    ${change.path} folgt bisher nicht ${f.name} und wird deshalb nicht umformatiert.\n`));
    }
    // own formatters have no check: they always run
    return this.followed.get(key) !== false;
  }

  private async format(f: Formatter, change: PlannedChange, signal: AbortSignal): Promise<Formatted> {
    const r = await this.run(f.write, signal);
    const after = await fs.readFile(change.abs).catch(() => change.after);
    if (r.code !== 0) {
      const why = clean(r.output).trim().split("\n").slice(0, ERROR_LINES).join("\n");
      return { note: tr`\n${f.name} konnte die Datei nicht formatieren:\n${why || `exit ${r.code}`}`, after };
    }
    const { note, changed } = formatNote(f.name, change.after.toString("utf8"), after.toString("utf8"));
    if (changed) out(c.gray(tr`    ✧ mit ${f.name} formatiert\n`));
    return { note, after };
  }
}
