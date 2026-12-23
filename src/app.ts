/**
 * One interactive session, independent of how it is shown: sending messages,
 * "/" commands, "!" shell commands, aborting, attachments. Both the full-screen
 * and the line-by-line interface drive this class.
 */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { Agent, YES, askUser, fmtTokens, isYes, type Prepared } from "./agent.ts";
import type { KodoConfig } from "./config.ts";
import { saveSession, listSessions, storage, type Session } from "./session.ts";
import { UnavailableError } from "./agent.ts";
import { PolicyError } from "./policy.ts";
import { runCommand, headTail } from "./exec.ts";
import { commandSuggestions, findCommand, loadCustomCommands, type CommandContext } from "./commands.ts";
import { FileIndex, expandMentions, loadImage } from "./files.ts";
import { cleanLine, isPersonalFolder } from "./safety.ts";
import { fmtBytes, type FlowRecord } from "./dataflow.ts";
import { loadSkills, originText, skillText, type Skill } from "./skills.ts";
import type { SuggestionResult } from "./menu.ts";
import { MarkdownStream } from "./markdown.ts";
import { shortDir } from "./tui/style.ts";
import { c, out, section, hasActivityBar, toolLabel, flowLine } from "./ui.ts";

const KODO_HOME = process.env.KODO_HOME ?? nodePath.join(os.homedir(), ".kodo");
const HISTORY_FILE = nodePath.join(KODO_HOME, "history");

/**
 * Everything an interactive session does, independent of how it is shown:
 * sending messages, "/" commands, "!" shell commands, aborting, compacting.
 * Both the classic line UI and the full-screen UI drive this.
 */
export class App {
  agent: Agent;
  root: string;
  ctx: CommandContext;
  files: FileIndex;
  private current: AbortController | null = null;
  /** called whenever busy state or status values change */
  onChange: () => void = () => {};
  /** called by /exit */
  onExit: () => void = () => {};
  /** kodo may work here: it is a project, or the user has said so */
  private folderConfirmed: boolean;
  /** print cost/context after each answer (the full-screen UI shows it in its status bar instead) */
  printStatus = true;

  constructor(agent: Agent, root: string, config: KodoConfig) {
    this.agent = agent;
    this.root = root;
    this.files = new FileIndex(root);
    this.folderConfirmed = agent.opts.anyFolder === true || !isPersonalFolder(root);
    // not before the user has agreed: even listing the names would make macOS ask for access
    if (this.folderConfirmed) void this.files.refresh();
    const ctx: CommandContext = {
      agent,
      root,
      config,
      sessions: [],
      refreshSessions: async () => {
        ctx.sessions = await listSessions(root);
      },
      custom: [],
      runPrompt: (text, typed) => this.send(text, typed),
      skills: [],
      editInput: (text) => this.onEditInput(text),
      sidebarChanged: () => {
        this.onSidebar?.();
        return !!this.onSidebar;
      },
      runSkill: (skill, arg) => this.send(arg, true, skill),
      refreshCommands: () => this.refreshCommands(),
      busy: async (work) => {
        const signal = this.begin();
        try {
          await work(signal);
        } catch (e) {
          if (!signal.aborted) throw e;
          out(c.yellow(tr`⏹ abgebrochen\n`));
        } finally {
          this.end();
        }
      },
      compact: () => this.compact(),
      aside: (question) => this.asideInline(question),
      exit: () => this.onExit(),
    };
    this.ctx = ctx;
    agent.waiting = () => this.nextWaiting();
    void ctx.refreshSessions();
    void this.refreshCommands();
  }

  /** Pick up new or changed .kodo/commands/*.md files. */
  async refreshCommands() {
    this.ctx.skills = await loadSkills(this.root).catch(() => []);
    this.ctx.custom = await loadCustomCommands(this.root, this.ctx.skills).catch(() => []);
  }

  get busy() {
    return this.current !== null;
  }

  /** Ctrl+C / Esc while working */
  abort() {
    this.current?.abort();
  }

  suggestions(line: string): SuggestionResult | null {
    return (this.busy ? null : commandSuggestions(this.ctx, line)) ?? (this.folderConfirmed ? this.files.suggest(line) : null);
  }

  /** In the user's own folder kodo could read everything private, so it asks before the first message. */
  private async confirmFolder(): Promise<boolean> {
    if (this.folderConfirmed) return true;
    out(c.yellow(tr`\n⚠ ${shortDir(this.root)} ist kein Projekt, sondern dein persönlicher Ordner. kodo könnte hier alles lesen: Dokumente, Bilder, Nachrichten.\n`));
    const options = [{ key: "n", text: tr`Nein, ich starte kodo in meinem Projektordner` }, { key: YES, text: tr`Ja, hier arbeiten` }];
    const answer = await askUser(this.agent.opts.ask!, { label: tr`Hier arbeiten?`, options, other: tr`y oder n`, kind: "input" }).catch(() => "");
    this.folderConfirmed = isYes(answer.trim().toLowerCase());
    if (!this.folderConfirmed) out(c.gray(tr`Nichts gesendet. Beenden mit /exit, dann: cd <projektordner> und kodo\n`));
    return this.folderConfirmed;
  }

  toggleMode() {
    this.agent.mode = this.agent.mode === "plan" ? "build" : "plan";
    this.onChange();
  }

  /** pasted or dropped pictures: placeholder in the message -> file */
  pictures = new Map<string, string>();
  /** what the user typed for the message being sent */
  private raw: string | null = null;
  /** the setting of the sidebar has changed (/sidebar); only the full-screen view has one */
  onSidebar: (() => void) | null = null;
  /** put text into the input box (after /rewind) */
  onEditInput: (text: string) => void = (text) => out(`${text}\n`);

  /** Handle one line of user input: "/command", "!shell" or a message. */
  async handleInput(raw: string) {
    const input = raw.trim();
    if (!input) return;
    void appendHistory(input);
    this.raw = input;
    if (input.startsWith("/")) return this.command(input);
    if (input.startsWith("!")) return this.shell(input.slice(1).trim());
    return this.send(input);
  }

  /** Run a "/" command. Command files may have been added since the start, so unknown names are looked up again. */
  async command(input: string) {
    const [name, ...rest] = input.slice(1).split(/\s+/);
    let cmd = findCommand(name!, this.ctx.custom);
    if (!cmd) {
      await this.refreshCommands();
      cmd = findCommand(name!, this.ctx.custom);
    }
    if (!cmd) {
      out(c.red(tr`Unbekannter Befehl /${cleanLine(name)} – tippe / für das Menü oder /help.\n`));
      return;
    }
    try {
      await cmd.run(this.ctx, rest.join(" ").trim());
    } catch (e) {
      out(errorText(e, this.agent.provider.describeError(e)));
    }
    this.onChange();
  }

  private begin(): AbortSignal {
    this.current = new AbortController();
    this.onChange();
    return this.current.signal;
  }

  private end() {
    this.current = null;
    this.onChange();
  }

  /** Load what a message mentions, and tell the user what goes along. */
  private async prepare(text: string, typed: boolean, skill?: Skill): Promise<Prepared> {
    const expanded = await expandMentions(this.root, text, typed);
    let message = expanded.text;
    const images = [...expanded.images];
    for (const [token, file] of this.pictures) if (text.includes(token)) images.push(await loadImage(file));
    if (images.length) out(c.gray(tr`🖼 ${images.map((i) => i.name).join(", ")}\n`));
    if (skill) {
      const instructions = await skillText(skill, text);
      message = `${instructions}\n\n${expanded.text || tr`Führe diesen Skill jetzt aus.`}`;
      out(c.gray(`◇ Skill ${skill.name} (${originText(skill)}) · ${fmtBytes(Buffer.byteLength(instructions))}\n`));
    }
    if (expanded.attached.length) out(c.gray(`📎 ${cleanLine(expanded.attached.join(", "))}\n`));
    if (expanded.missing.length) out(c.yellow(tr`Nicht gefunden, nicht angehängt: ${cleanLine(expanded.missing.join(", "))}\n`));
    if (expanded.secret.length) {
      const names = cleanLine(expanded.secret.join(", "));
      out(c.yellow(typed ? tr`⚠ ${names}: enthält vermutlich Zugangsdaten und geht jetzt an ${this.agent.provider.label}.\n` : tr`⚠ ${names}: nicht angehängt (mögliche Zugangsdaten). Zum Senden selbst mit @ eintippen.\n`));
    }
    return { typed: text, text: message, images };
  }

  /** first message waiting while the model works; the full-screen view fills this in */
  takeWaiting: () => string | undefined = () => undefined;

  private async nextWaiting(): Promise<Prepared | null> {
    for (let raw; (raw = this.takeWaiting()?.trim()) !== undefined; ) {
      if (!raw) continue;
      void appendHistory(raw);
      try {
        return await this.prepare(raw, true);
      } catch (e) {
        out(errorText(e));
      }
    }
    return null;
  }

  /** /btw: a side question; `view` gets the answer as it arrives. */
  async aside(question: string, signal: AbortSignal, view: { flow(r: FlowRecord): void; text(delta: string): void }) {
    const { text } = await expandMentions(this.root, question);
    await this.agent.aside(text, signal, view);
  }

  /** The same in the line-by-line view, where nothing else can run meanwhile. */
  private async asideInline(question: string) {
    const signal = this.begin();
    const md = new MarkdownStream();
    try {
      await this.aside(question, signal, { flow: flowLine, text: (d) => md.push(d) });
    } catch (e) {
      if (!signal.aborted) throw e;
    } finally {
      md.flush();
      out("\n");
      this.end();
    }
  }

  /** `skill` goes in front of the message as it is; "@" in it is not a file. */
  async send(text: string, typed = true, skill?: Skill) {
    if (!(await this.confirmFolder())) {
      this.raw = null;
      return;
    }
    const signal = this.begin();
    const agent = this.agent;
    try {
      const { text: message, images } = await this.prepare(text, typed, skill);
      if (!agent.session.title) agent.session.title = (skill ? `/${skill.name} ${text}` : text).trim().slice(0, 60).replace(/\s+/g, " ");
      await agent.run(message, signal, { typed: this.raw ?? text, images });
    } catch (e) {
      out(errorText(e, agent.provider.describeError(e)));
    } finally {
      this.raw = null;
      this.end();
      await saveSession(agent.session).catch(() => {});
      void this.ctx.refreshSessions();
      void this.refreshCommands();
    }
    out(this.printStatus ? c.gray(`\n${this.statusLine()}\n\n`) : "\n");
  }

  async shell(command: string) {
    if (!command) return;
    const signal = this.begin();
    const r = await runCommand(command, { cwd: this.root, signal, onData: out });
    this.end();
    const status = r.aborted ? tr`abgebrochen` : `exit ${r.code}`;
    this.agent.addContext(
      tr`[Der Benutzer hat im Projektordner \`${command}\` ausgeführt (${status}). Ausgabe:]\n\`\`\`\n${headTail(r.output, 20_000).trimEnd()}\n\`\`\``,
    );
    if (r.output && !r.output.endsWith("\n")) out("\n");
    out(c.gray(tr`[${status}]${r.background ? tr` · Hintergrundprozess läuft, bis kodo endet` : ""} · Ausgabe geht mit deiner nächsten Nachricht an das Modell\n\n`));
  }

  /** /compact, with messages for the user. */
  async compact() {
    const signal = this.begin();
    try {
      out(c.gray(tr`⟲ Fasse den bisherigen Verlauf zusammen …\n`));
      const r = await this.agent.compact(signal);
      if (!r) out(c.gray(tr`Noch nichts zum Zusammenfassen.\n`));
      else out(c.green(tr`✓ Verlauf zusammengefasst${r.before ? ` (${fmtTokens(r.before)} → ≈${fmtTokens(r.after)} Tokens)` : ""}\n`));
    } catch (e) {
      if (signal.aborted) out(c.yellow(tr`⏹ abgebrochen\n`));
      else out(errorText(e, this.agent.provider.describeError(e)));
    } finally {
      this.end();
      await saveSession(this.agent.session).catch(() => {});
    }
  }

  statusLine() {
    return [this.agent.costString(), this.agent.contextString()].filter(Boolean).join(" · ");
  }

  async save() {
    await saveSession(this.agent.session).catch(() => {});
  }

  /** Show the readable part of a resumed session (last messages). */
  replay(session: Session, maxMessages = 30) {
    const msgs = session.messages.slice(-maxMessages) as Array<{ role: string; content: unknown }>;
    for (const m of msgs) {
      const blocks: Array<Record<string, unknown>> =
        typeof m.content === "string" ? [{ type: "text", text: m.content }] : ((m.content as Array<Record<string, unknown>>) ?? []);
      if (m.role === "user") {
        const text = blocks
          .filter((b) => b.type === "text")
          .map((b) => String(b.text))
          .join("\n")
          .replace(/^<skill name="([\w-]+)">\n[\s\S]*\n<\/skill>\n\n/, "/$1 ")
          .replace(/\n\n<(file|directory) path=[\s\S]*$/, "")
          .trim();
        if (!text) continue;
        if (hasActivityBar()) {
          section("user");
          out(`\n${text}\n\n`);
          section("plain");
        } else out(c.magenta("› ") + text.split("\n").join("\n  ") + "\n");
      } else if (m.role === "assistant") {
        for (const b of blocks) {
          if (b.type === "tool_use" && b.name !== "tasks") {
            section("tool");
            out(`${c.cyan("▸")} ${c.bold(c.cyan(toolLabel(String(b.name))))}\n`);
          }
          if (b.type === "text" && b.text) {
            section("assistant");
            out("\n");
            const md = new MarkdownStream();
            md.push(String(b.text));
            md.flush();
            out("\n\n");
          }
        }
        section("plain");
      }
    }
  }
}

/** Error output: unreachable model and policy blocks get their own clear wording. */
export function errorText(e: unknown, providerText?: string | null): string {
  if (e instanceof UnavailableError) return c.red(`\n✖ ${e.message}\n`) + c.gray(tr`  Grund: ${e.detail}\n`);
  if (e instanceof PolicyError) return c.red(`\n⛔ ${e.message}\n`);
  return c.red(`\n✖ ${providerText ?? describeError(e)}\n`);
}

export function describeError(e: unknown): string {
  return (e as Error)?.message ?? String(e);
}

export async function loadHistory(): Promise<string[]> {
  if (!storage.history) return [];
  try {
    const lines = (await fs.readFile(HISTORY_FILE, "utf8")).split("\n").filter(Boolean);
    return lines.slice(-500).reverse(); // newest first
  } catch {
    return [];
  }
}

async function appendHistory(line: string) {
  if (!storage.history || line.includes("\n")) return;
  await fs.mkdir(KODO_HOME, { recursive: true });
  await fs.appendFile(HISTORY_FILE, line + "\n", "utf8");
}
