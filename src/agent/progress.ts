/**
 * How far the work on the current message is, counted from what kodo has really
 * done. Shown when the model keeps no task list, so there is always something
 * to follow. It never guesses: a check only counts if it ran after the latest
 * change.
 */
import { count, tr } from "../i18n.ts";
import { cleanLine } from "../safety.ts";

/** Commands that check the work: tests, linters, type checkers, builds. */
const CHECK = /(?:^|[\s/:._-])(?:tests?|specs?|lint|check|typecheck|tsc|eslint|vitest|jest|mocha|pytest|unittest|mypy|ruff|clippy|vet|rspec|phpunit|verify|build)(?:$|[\s:._-])/i;

type Step = "explore" | "change" | "check";

export interface Phase {
  name: string;
  /** "open" = still missing, e.g. no test since the latest change */
  state: "running" | "done" | "failed" | "open";
  /** e.g. "3 Dateien" and "1 Suche", the most important first */
  details: string[];
}

export class Progress {
  private read = new Set<string>();
  private searches = 0;
  private changed = new Set<string>();
  /** grows with every change, so a check can tell whether it is still up to date */
  private version = 0;
  private lastCheck: { command: string; result: "running" | "ok" | "failed"; version: number } | null = null;
  private current: Step | null = null;

  /** A new message, or going back: what was counted belongs to something else. */
  reset() {
    this.read.clear();
    this.searches = 0;
    this.changed.clear();
    this.version = 0;
    this.lastCheck = null;
    this.current = null;
  }

  /** Were files changed for the current message? */
  get hasChanges() {
    return this.changed.size > 0;
  }

  /** The latest check failed, or it was made before the latest change and nobody knows. */
  get checkFailed() {
    return this.lastCheck?.result === "failed";
  }

  /** A file is read (`path`), or something is searched. */
  exploring(path?: string) {
    this.current = "explore";
    if (path) this.read.add(path);
    else this.searches++;
  }

  fileChanged(path: string, byCommand = false) {
    this.changed.add(path);
    this.version++;
    if (!byCommand) this.current = "change";
  }

  /** A command starts. Call the result when it is done; only checks are of interest here. */
  commandStarted(command: string): (ok: boolean) => void {
    if (!CHECK.test(command)) return () => {};
    this.current = "check";
    const check = { command: cleanLine(command).trim(), result: "running" as "running" | "ok" | "failed", version: this.version };
    this.lastCheck = check;
    return (ok) => {
      check.result = ok ? "ok" : "failed";
      check.version = this.version; // files the check itself has written do not make it outdated
    };
  }

  /** `busy`: kodo is still working, so the current phase is not finished. */
  phases(busy: boolean): Phase[] {
    const list: Phase[] = [];
    const state = (step: Step) => (busy && this.current === step ? "running" : "done");
    const { read, searches, changed, lastCheck: check } = this;
    if (read.size || searches) {
      const details = [read.size ? count(read.size, tr`Datei`, tr`Dateien`) : "", searches ? count(searches, tr`Suche`, tr`Suchen`) : ""];
      list.push({ name: tr`Analyse`, state: state("explore"), details: details.filter(Boolean) });
    }
    if (changed.size) list.push({ name: tr`Umsetzung`, state: state("change"), details: [count(changed.size, tr`Datei`, tr`Dateien`)] });
    if (check?.version === this.version && check.result !== "running") {
      list.push({ name: tr`Prüfung`, state: check.result === "ok" ? "done" : "failed", details: [check.command] });
    } else if (check?.result === "running" && busy) {
      list.push({ name: tr`Prüfung`, state: "running", details: [check.command] });
    } else if (changed.size) {
      list.push({ name: tr`Prüfung`, state: "open", details: [check ? tr`nicht aktuell` : tr`noch keine`] });
    }
    return list;
  }
}
