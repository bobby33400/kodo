/**
 * The text in the input box: editing, cursor, history and long pastes.
 * Knows nothing about the screen except how its text wraps at a given width.
 */
import { tr } from "../i18n.ts";
import { displayWidth } from "../text.ts";

/** The text wrapped for the screen. */
export interface InputLayout {
  rows: string[];
  /** position in the text where each row starts */
  starts: number[];
  cursorRow: number;
  cursorCol: number;
  /** columns available for text */
  width: number;
}

/** Pastes longer than this are shown as a placeholder. */
const LONG_PASTE = { lines: 8, chars: 1500 };

export class InputBox {
  text = "";
  /** position in the text, 0 = before the first character */
  cursor = 0;
  /** earlier inputs, newest first */
  history: string[];
  /** which history entry is shown; -1 = the user's own text */
  private historyIndex = -1;
  /** the user's own text while history entries are shown */
  private draft = "";
  /** long pastes: placeholder shown in the box -> full text */
  private pastes = new Map<string, string>();

  constructor(history: string[]) {
    this.history = history;
  }

  /** Replace everything; the cursor goes to the end. */
  set(text: string) {
    this.text = text;
    this.cursor = text.length;
  }

  /** To be called after every change of the text: typing leaves the history. */
  edited() {
    this.historyIndex = -1;
  }

  insert(text: string) {
    this.text = this.text.slice(0, this.cursor) + text + this.text.slice(this.cursor);
    this.cursor += text.length;
  }

  // ---------------------------------------------------------------- deleting

  /** Delete before the cursor. A placeholder (paste, picture) goes as a whole. */
  backspace(placeholders: Iterable<string>) {
    if (this.cursor === 0) return;
    const before = this.text.slice(0, this.cursor);
    const token = [...this.pastes.keys(), ...placeholders].find((k) => before.endsWith(k));
    this.deleteBack(token?.length ?? previousLength(this.text, this.cursor));
  }

  deleteWordBack() {
    this.deleteBack(this.cursor - wordLeft(this.text, this.cursor));
  }

  deleteToStart() {
    this.deleteBack(this.cursor);
  }

  private deleteBack(count: number) {
    this.text = this.text.slice(0, this.cursor - count) + this.text.slice(this.cursor);
    this.cursor -= count;
  }

  deleteForward() {
    if (this.cursor >= this.text.length) return;
    this.text = this.text.slice(0, this.cursor) + this.text.slice(this.cursor + nextLength(this.text, this.cursor));
  }

  deleteToLineEnd() {
    this.text = this.text.slice(0, this.cursor) + this.text.slice(this.lineEnd());
  }

  // ---------------------------------------------------------------- moving

  left() {
    if (this.cursor > 0) this.cursor -= previousLength(this.text, this.cursor);
  }

  right() {
    if (this.cursor < this.text.length) this.cursor += nextLength(this.text, this.cursor);
  }

  wordLeft() {
    this.cursor = wordLeft(this.text, this.cursor);
  }

  wordRight() {
    this.cursor = wordRight(this.text, this.cursor);
  }

  toLineStart() {
    this.cursor = this.lineStart();
  }

  toLineEnd() {
    this.cursor = this.lineEnd();
  }

  private lineStart(at = this.cursor) {
    return this.text.lastIndexOf("\n", at - 1) + 1;
  }

  private lineEnd(at = this.cursor) {
    const n = this.text.indexOf("\n", at);
    return n === -1 ? this.text.length : n;
  }

  /** Move between the lines of a longer text. false = there is no line in that direction. */
  moveLine(dir: -1 | 1): boolean {
    const start = this.lineStart();
    const col = this.cursor - start;
    if (dir === -1) {
      if (start === 0) return false;
      this.cursor = Math.min(this.lineStart(start - 1) + col, start - 1);
      return true;
    }
    const end = this.lineEnd();
    if (end === this.text.length) return false;
    this.cursor = Math.min(end + 1 + col, this.lineEnd(end + 1));
    return true;
  }

  /** Show an older (-1) or newer (1) input. false = there is none. */
  recall(dir: -1 | 1): boolean {
    const next = this.historyIndex - dir; // older = higher index
    if (next < -1 || next >= this.history.length) return false;
    if (this.historyIndex === -1) this.draft = this.text;
    this.historyIndex = next;
    this.set(next === -1 ? this.draft : this.history[next]!);
    return true;
  }

  // ---------------------------------------------------------------- long pastes

  /** Long pasted text is shown as "[Einfügung 1: 300 Zeilen]" and sent in full. */
  collapse(text: string): string {
    const lines = text.replace(/\n$/, "").split("\n").length;
    if (lines <= LONG_PASTE.lines && text.length <= LONG_PASTE.chars) return text;
    const known = [...this.pastes].find(([, full]) => full === text);
    if (known) return known[0];
    const n = this.pastes.size + 1;
    const token = lines > 1 ? tr`[Einfügung ${n}: ${lines} Zeilen]` : tr`[Einfügung ${n}: ${text.length} Zeichen]`;
    this.pastes.set(token, text);
    return token;
  }

  /** Put the full text back in place of the placeholders. */
  expand(text: string): string {
    return text.replace(/\[[^\[\]\n]{1,60}\]/g, (token) => this.pastes.get(token) ?? token);
  }

  // ---------------------------------------------------------------- layout

  /** Wrap the text at `width` columns; `hidden` shows dots instead (API keys). */
  layout(width: number, hidden: boolean): InputLayout {
    const rows: string[] = [""];
    const starts = [0];
    let used = 0;
    let cursorRow = 0;
    let cursorCol = 0;
    let i = 0;
    const newRow = (start: number) => {
      rows.push("");
      starts.push(start);
      used = 0;
    };
    for (const ch of hidden ? "•".repeat(this.text.length) : this.text) {
      if (i === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, used];
      i += ch.length;
      if (ch === "\n") {
        newRow(i);
        continue;
      }
      const w = displayWidth(ch);
      if (used + w > width) {
        newRow(i - ch.length);
        if (i - ch.length === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, 0];
      }
      rows[rows.length - 1] += ch;
      used += w;
    }
    if (this.cursor >= this.text.length) [cursorRow, cursorCol] = [rows.length - 1, used];
    // no room for the cursor behind the last character: it gets a row of its own
    if (cursorCol >= width) {
      newRow(this.text.length);
      [cursorRow, cursorCol] = [rows.length - 1, 0];
    }
    return { rows, starts, cursorRow, cursorCol, width };
  }
}

// ------------------------------------------------------------------ helpers

/** Length of the character before `i`: emoji and other rare characters take two places in a string. */
function previousLength(s: string, i: number) {
  const code = s.charCodeAt(i - 1);
  return code >= 0xdc00 && code <= 0xdfff && i >= 2 ? 2 : 1;
}

function nextLength(s: string, i: number) {
  const code = s.charCodeAt(i);
  return code >= 0xd800 && code <= 0xdbff ? 2 : 1;
}

function wordLeft(s: string, i: number) {
  while (i > 0 && /\s/.test(s[i - 1]!)) i--;
  while (i > 0 && !/\s/.test(s[i - 1]!)) i--;
  return i;
}

function wordRight(s: string, i: number) {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  while (i < s.length && !/\s/.test(s[i]!)) i++;
  return i;
}
