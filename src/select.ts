/** Selecting text with the mouse: columns on screen <-> characters, and marking them. */
import { displayWidth, stripAnsi } from "./text.ts";

/** A place in the conversation: line, row of that line as wrapped, column on screen. */
export interface Spot {
  line: number;
  row: number;
  col: number;
}

export const order = (a: Spot, b: Spot) => a.line - b.line || a.row - b.row || a.col - b.col;

const CELLS = /[\s\S]\ufe0f?/gu;

/** Index of the character at a column (the text's length when the column is behind it). */
export function indexAt(plain: string, col: number): number {
  let w = 0;
  for (const m of plain.matchAll(CELLS)) {
    w += displayWidth(m[0]);
    if (w > col) return m.index;
  }
  return plain.length;
}

/** Characters shown in the columns from..to (both included). */
export function cut(plain: string, from: number, to: number): string {
  return plain.slice(indexAt(plain, from), to === Infinity ? undefined : indexAt(plain, to + 1));
}

/** Mark the columns from..to (both included); colors stay as they are. */
export function invert(row: string, from: number, to: number): string {
  if (to < from) return row;
  let out = "";
  let col = 0;
  let on = false;
  for (const [tok] of row.matchAll(/\x1b\[[0-9;]*m|[\s\S]\ufe0f?/gu)) {
    if (tok.startsWith("\x1b[")) {
      out += tok + (on && /^\x1b\[0?m$/.test(tok) ? "\x1b[7m" : "");
      continue;
    }
    const w = displayWidth(tok);
    const want = col + w > from && col <= to;
    if (want !== on && w) out += (on = want) ? "\x1b[7m" : "\x1b[27m";
    out += tok;
    col += w;
  }
  return on ? out + "\x1b[27m" : out;
}

/** Columns of the word, path or address at a column; null on a space. */
export function wordAt(row: string, col: number): [number, number] | null {
  const plain = stripAnsi(row);
  const at = indexAt(plain, col);
  const isWord = (i: number) => /[\p{L}\p{M}\p{N}_$@~./\\:#%&=?+-]/u.test(plain[i] ?? "") || /[\ud800-\udfff]/.test(plain[i] ?? "");
  if (at >= plain.length || !isWord(at)) return null;
  let from = at;
  let to = at;
  while (from > 0 && isWord(from - 1)) from--;
  while (to + 1 < plain.length && isWord(to + 1)) to++;
  // the full stop of a sentence is not part of the word
  while (to > at && /[.:?]/.test(plain[to]!)) to--;
  return [displayWidth(plain.slice(0, from)), displayWidth(plain.slice(0, to + 1)) - 1];
}

/** Rows cut out of the screen: without the empty margin they share. */
export function tidy(rows: string[]): string {
  if (!rows.length) return ""; // the window became smaller since the mouse was pressed
  const lines = rows.map((r) => r.trimEnd());
  // the first row starts where the mouse was pressed
  const margin = Math.min(...lines.slice(1).filter(Boolean).map((l) => l.search(/\S/)), 200);
  return trimBlank([lines[0]!.trimStart(), ...lines.slice(1).map((l) => l.slice(margin))].join("\n"));
}

/** Drop empty lines at both ends, keep the indentation of the first line. */
export const trimBlank = (s: string) => s.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
