/** Asking the user before something happens: file changes, commands, secret files. */
import { tr } from "../i18n.ts";
import { allowForever } from "../config.ts";
import { DEFAULT_DENY, judge, suggestRule } from "../permissions.ts";
import { clean, cleanLine, isSensitiveFile, resolveInside } from "../safety.ts";
import { c, out } from "../ui.ts";
import type { AgentOptions, AskInfo } from "./types.ts";

/** The same keys in every language; German words and letters are understood as well. */
export const YES = "y";
export const ALWAYS = "a";
export const isYes = (a: string) => [YES, "j", "ja", "yes"].includes(a);
export const isAlways = (a: string) => [ALWAYS, "i", "immer", "always"].includes(a);
/** Offered for commands with a rule: also after a restart. */
const FOREVER = "d";
export const isNo = (a: string) => ["n", "nein", "no"].includes(a);

/** Remembered under this key: all file changes. */
export const ALL_FILES = "files";

/** Ask with the choices spelled out for the line-by-line interface. Paths and commands in the question come from the model. */
export function askUser(ask: NonNullable<AgentOptions["ask"]>, question: AskInfo): Promise<string> {
  const info = {
    ...question,
    label: cleanLine(question.label),
    options: question.options.map((o) => ({ ...o, text: cleanLine(o.text) })),
    other: cleanLine(question.other),
  };
  const hint = [...info.options.map((o) => `${o.key} ${o.text}`), info.other].join(" · ");
  return ask(c.yellow(`  ${info.label} [${hint}]: `), info);
}

/** What "always" covers: the key it is remembered under and how it is described. */
export interface Remember {
  key: string;
  text: string;
}

export interface ApprovalRequest {
  /** e.g. "Bash ausführen?" */
  label: string;
  /** without it "always" is not offered */
  remember?: Remember;
  /** for commands: "always" covers everything this rule matches, e.g. "npm test *" */
  rule?: string | null;
  /** print what is about to happen; returns true if something was cut */
  preview: (all: boolean) => boolean | void;
  /** ask even with --yolo or a remembered answer */
  secret?: boolean;
  signal: AbortSignal;
}

/** true = allowed, otherwise the reason it was denied, in words for the model. */
export type Verdict = true | string;

export class Approvals {
  /** what the user has allowed for the rest of the session */
  private remembered = new Set<string>();
  /** kinds of commands allowed for the rest of the session */
  rules: string[] = [];
  private opts: AgentOptions;

  /** a function, because /load can switch to a session of another folder */
  private root: () => string;

  constructor(opts: AgentOptions, root: () => string) {
    this.opts = opts;
    this.root = root;
  }

  remember(key: string) {
    this.remembered.add(key);
  }

  /** Does this run without asking, because of "always" or /yolo? */
  allows(key: string): boolean {
    return this.opts.autoApprove || this.remembered.has(key);
  }

  /** What runs without asking for the rest of the session, for the user to see. */
  get granted(): string[] {
    const named = [...this.remembered].map((key) => (key === ALL_FILES ? tr`Dateien` : key.slice(key.indexOf(":") + 1)));
    return [...named, ...new Set(this.rules)].map(cleanLine);
  }

  /** Ask about everything again. */
  forget() {
    this.remembered.clear();
    this.rules = [];
  }

  /** Commands: deny rules first (also with --yolo), then allow rules, then the user. */
  async command(command: string, label: string, signal: AbortSignal, remember?: Remember): Promise<Verdict> {
    const { allow, deny } = this.opts.rules ?? { allow: [], deny: DEFAULT_DENY };
    const verdict = judge(command, { allow: [...allow, ...this.rules], deny });
    if (verdict.kind === "deny") return tr`Durch eine Regel gesperrt ("${verdict.rule}"). Der Befehl wurde nicht ausgeführt.`;
    const allowed = verdict.kind === "allow";
    if (allowed && (await this.insideProject(verdict.paths))) return true;
    const preview = () => out(clean(command).split("\n").map((l) => `    ${c.faint("$")} ${l}`).join("\n") + "\n");
    // a caller with its own idea of "always" (formatters) gets no rule on top
    const rule = remember || allowed ? null : suggestRule(command);
    return this.request({ label, remember: remember ?? { key: `cmd:${command}`, text: tr`genau dieser Befehl` }, rule, preview, signal });
  }

  /** Rules only see names. A link can lead out of the project or to a secret file. */
  private async insideProject(paths: string[]): Promise<boolean> {
    const root = this.root();
    try {
      for (const p of paths) if (await isSensitiveFile(root, await resolveInside(root, p))) return false;
      return true;
    } catch {
      return false;
    }
  }

  async request(q: ApprovalRequest): Promise<Verdict> {
    const free = !q.secret && (this.opts.autoApprove || (!!q.remember && this.allows(q.remember.key)));
    if (!free && !this.opts.ask) {
      return q.secret
        ? tr`Nicht erlaubt: Diese Datei enthält vermutlich Zugangsdaten und braucht eine ausdrückliche Freigabe des Benutzers.`
        : tr`Nicht erlaubt: kodo läuft nicht-interaktiv ohne --yolo.`;
    }
    // shown in any case, so the user can follow what happens
    const cut = q.preview(false) === true;
    return free || this.ask(q, cut);
  }

  /** `cut`: the preview was shortened, so seeing all of it is offered. */
  private async ask(q: ApprovalRequest, cut: boolean): Promise<Verdict> {
    const options = [
      { key: YES, text: tr`Ja` },
      ...(q.rule
        ? [
            { key: ALWAYS, text: tr`Immer: ${q.rule}` },
            { key: FOREVER, text: tr`Dauerhaft: ${q.rule} (auch nach einem Neustart)` },
          ]
        : q.remember
          ? [{ key: ALWAYS, text: tr`Immer (${q.remember.text})` }]
          : []),
      { key: "n", text: tr`Nein` },
      ...(cut ? [{ key: "v", text: tr`Alles zeigen` }] : []),
    ];
    for (;;) {
      const answer = await askUser(this.opts.ask!, { label: q.label, options, other: tr`oder Feedback tippen`, signal: q.signal }).catch(() => null);
      if (answer === null) return tr`Vom Benutzer abgebrochen`;
      const a = answer.trim().toLowerCase();
      if (a === "") {
        if (q.signal.aborted) return tr`Vom Benutzer abgebrochen`;
        // an empty answer decides nothing: Enter alone must never approve
      } else if (a === "v" && cut) q.preview(true);
      else if (isYes(a)) return true;
      else if (q.rule && (isAlways(a) || a === FOREVER)) {
        if (a !== FOREVER || !(await this.saveRule(q.rule))) this.rules.push(q.rule);
        return true;
      } else if (isAlways(a)) {
        if (!q.remember) continue; // not offered here
        this.remember(q.remember.key);
        return true;
      } else if (isNo(a)) return tr`Der Benutzer hat diesen Tool-Aufruf abgelehnt.`;
      else return tr`Der Benutzer hat abgelehnt und schreibt: ${answer.trim()}`;
    }
  }
  /** Allow it from now on, also after a restart. Returns false if that could not be saved. */
  private async saveRule(rule: string): Promise<boolean> {
    try {
      await allowForever(rule);
      const { allow, deny } = this.opts.rules ?? { allow: [], deny: DEFAULT_DENY };
      this.opts.rules = { allow: [...allow, rule], deny };
      out(c.gray(tr`    ✓ Gemerkt in ~/.kodo/config.json: ${rule}\n`));
      return true;
    } catch (e) {
      out(c.yellow(tr`    ⚠ Gilt nur für diese Sitzung, Speichern ging nicht: ${(e as Error).message}\n`));
      return false;
    }
  }
}
