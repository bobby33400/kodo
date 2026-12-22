/** Asking the user before something happens: file changes, commands, secret files. */
import { tr } from "../i18n.ts";
import { DEFAULT_DENY, judge } from "../permissions.ts";
import { clean } from "../safety.ts";
import { c, out } from "../ui.ts";
import type { AgentOptions, AskInfo } from "./types.ts";

/** The same keys in every language; German words and letters are understood as well. */
export const YES = "y";
export const ALWAYS = "a";
export const isYes = (a: string) => [YES, "j", "ja", "yes"].includes(a);
export const isAlways = (a: string) => [ALWAYS, "i", "immer", "always"].includes(a);
export const isNo = (a: string) => ["n", "nein", "no"].includes(a);

/** Remembered under this key: all file changes. */
export const ALL_FILES = "files";

/** Ask with the choices spelled out for the line-by-line interface. */
export function askUser(ask: NonNullable<AgentOptions["ask"]>, info: AskInfo): Promise<string> {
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
  private opts: AgentOptions;

  constructor(opts: AgentOptions) {
    this.opts = opts;
  }

  remember(key: string) {
    this.remembered.add(key);
  }

  forget() {
    this.remembered.clear();
  }

  /** Commands: deny rules first (also with --yolo), then allow rules, then the user. */
  async command(command: string, label: string, signal: AbortSignal, remember: Remember = { key: `cmd:${command}`, text: tr`genau dieser Befehl` }): Promise<Verdict> {
    const verdict = judge(command, this.opts.rules ?? { allow: [], deny: DEFAULT_DENY });
    if (verdict.kind === "deny") return tr`Durch eine Regel gesperrt ("${verdict.rule}"). Der Befehl wurde nicht ausgeführt.`;
    if (verdict.kind === "allow") return true;
    const preview = () => out(clean(command).split("\n").map((l) => `    ${c.faint("$")} ${l}`).join("\n") + "\n");
    return this.request({ label, remember, preview, signal });
  }

  async request(q: ApprovalRequest): Promise<Verdict> {
    const free = !q.secret && (this.opts.autoApprove || (!!q.remember && this.remembered.has(q.remember.key)));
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
      ...(q.remember ? [{ key: ALWAYS, text: tr`Immer (${q.remember.text})` }] : []),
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
      else if (isAlways(a)) {
        if (!q.remember) continue; // not offered here
        this.remember(q.remember.key);
        return true;
      } else if (isNo(a)) return tr`Der Benutzer hat diesen Tool-Aufruf abgelehnt.`;
      else return tr`Der Benutzer hat abgelehnt und schreibt: ${answer.trim()}`;
    }
  }
}
