/** Which files kodo changed, with their content before and after, for /undo, /redo and the sidebar. */
import { tr } from "../i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";
import type { FileChange } from "../git.ts";
import { resolveInside } from "../safety.ts";

export interface UndoResult {
  restored: string[];
  /** left alone because someone changed them since */
  conflicts: string[];
}

/** Tells the model about changes it did not make itself. */
export interface Notes {
  add(text: string): void;
  /** Take a note back that was not sent yet. false = it was sent already. */
  withdraw(text: string): boolean;
}

export class ChangeLog {
  /** changes per message of the user, newest last */
  private turns: FileChange[][] = [];
  /** changes since the current message */
  private current: FileChange[] = [];
  /** what /undo took back, newest last; gone once files change again */
  private undone: { changes: FileChange[]; note: string }[] = [];
  /** files changed since the checks last passed */
  unchecked = false;
  /** a function, because /load can switch to a session of another folder */
  private root: () => string;
  private notes: Notes;

  constructor(root: () => string, notes: Notes) {
    this.root = root;
    this.notes = notes;
  }

  /** how many messages with file changes there are */
  get depth() {
    return this.turns.length;
  }

  get redoDepth() {
    return this.undone.length;
  }

  record(change: FileChange) {
    const known = this.current.find((x) => x.path === change.path);
    if (known) known.after = change.after;
    else this.current.push(change);
    // back to where it was: nothing to undo
    this.current = this.current.filter((x) => (x.before === null ? x.after !== null : !x.after?.equals(x.before)));
    this.unchecked = true;
    this.undone = [];
  }

  /** The changes so far belong to one message; the next ones to another. */
  closeTurn() {
    if (this.current.length) this.turns.push(this.current);
    this.current = [];
  }

  forgetRedo() {
    this.undone = [];
  }

  /** Files changed in this session: created or modified (the first state counts). */
  files(): { path: string; created: boolean }[] {
    const seen = new Map<string, boolean>();
    for (const change of [...this.turns, this.current].flat()) if (!seen.has(change.path)) seen.set(change.path, change.before === null);
    return [...seen].map(([path, created]) => ({ path, created }));
  }

  /**
   * Take back the changes of the latest message. Files that were edited since
   * then are left alone (and stay on the list) unless `force` is set.
   */
  async undo(force: boolean): Promise<UndoResult> {
    const { done, kept } = await this.write(this.turns.pop() ?? [], "before", force);
    if (kept.length) this.turns.push(kept);
    const result = { restored: paths(done), conflicts: paths(kept) };
    if (done.length) {
      const note = tr`[Hinweis von kodo: Der Benutzer hat mit /undo Dateiänderungen deiner letzten Antwort rückgängig gemacht: ${result.restored.join(", ")}. Diese Dateien sind wieder im vorherigen Zustand.]`;
      this.notes.add(note);
      this.undone.push({ changes: done, note });
    }
    return result;
  }

  /** Bring back what the latest /undo took away, except files edited since. */
  async redo(): Promise<UndoResult> {
    const step = this.undone.pop();
    if (!step) return { restored: [], conflicts: [] };
    const { done, kept } = await this.write(step.changes, "after", false);
    if (kept.length) this.undone.push({ changes: kept, note: step.note });
    const result = { restored: paths(done), conflicts: paths(kept) };
    if (done.length) {
      this.turns.push(done);
      // if the model has not heard of the undo yet, there is nothing to tell it
      const secret = !kept.length && this.notes.withdraw(step.note);
      if (!secret) this.notes.add(tr`[Hinweis von kodo: Der Benutzer hat mit /redo diese Dateiänderungen wiederhergestellt: ${result.restored.join(", ")}.]`);
    }
    return result;
  }

  /** Put files into their earlier or later state; those changed by someone else are kept as they are. */
  private async write(changes: FileChange[], to: "before" | "after", force: boolean): Promise<{ done: FileChange[]; kept: FileChange[] }> {
    const from = to === "before" ? "after" : "before";
    const done: FileChange[] = [];
    const kept: FileChange[] = [];
    for (const change of changes) {
      try {
        const file = await resolveInside(this.root(), change.path);
        const now = await fs.readFile(file).catch(() => null);
        const untouched = now === null ? change[from] === null : !!change[from]?.equals(now);
        if (!untouched && !force) {
          kept.push(change);
          continue;
        }
        await put(file, change[to]);
        // with force: remember what was really there
        done.push({ ...change, [from]: now });
      } catch {
        kept.push(change);
      }
    }
    return { done, kept };
  }
}

const paths = (changes: FileChange[]) => changes.map((c) => c.path);

/** Write a file, or remove it when it did not exist. */
async function put(file: string, content: Buffer | null) {
  if (content === null) return fs.rm(file, { force: true });
  await fs.mkdir(nodePath.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}
