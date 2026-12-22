/** The conversation as shown on screen: styled lines and blocks, laid out when drawn. */
import type { Section, Sink } from "./ui.ts";
import { blockText, renderBlock, type Block, type ResultView } from "./blocks.ts";
import { expandTabs, padTo, stripAnsi, updateSgr, wrapAnsi } from "./text.ts";
import { theme } from "./ui.ts";

const MARK = "\u0001";
const fg = (n: number) => `\x1b[38;5;${n}m`;
const bg = (n: number) => `\x1b[48;5;${n}m`;

export interface Hit {
  line: number;
  nth: number;
}

export class Transcript implements Sink {
  lines: string[] = [""];
  kinds: Section[] = ["plain"];
  private blocks: Block[] = [];
  private kind: Section = "plain";
  private sgr = ""; // active color codes at the end of the text, carried to the next line
  private cache = new Map<string, string[]>();
  private cacheWidth = 0;
  /** show all tool output and data-flow details */
  expanded = false;
  onChange: () => void = () => {};
  onActivity: (text: string) => void = () => {};

  get empty() {
    return this.lines.length === 1 && this.lines[0] === "";
  }

  write(s: string) {
    // only colors are meaningful here; drop titles, links, cursor movement and other control characters
    s = expandTabs(
      s
        .replace(/\r\n/g, "\n")
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
        .replace(/\x1b\[[0-9;?]*[A-Za-ln-z]/g, "")
        .replace(/\x1b(?!\[[0-9;]*m)/g, "")
        .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g, ""),
    );
    s.split("\n").forEach((part, i) => {
      if (i > 0) this.push(this.sgr);
      this.lines[this.lines.length - 1] += part;
      this.sgr = updateSgr(this.sgr, part);
    });
    this.onChange();
  }

  private push(line: string) {
    this.lines.push(line);
    this.kinds.push(this.kind);
  }

  private get currentEmpty() {
    return stripAnsi(this.lines.at(-1)!) === "";
  }

  replaceTail(n: number, text: string) {
    const keep = Math.max(0, this.lines.length - n);
    this.lines.splice(keep);
    this.kinds.splice(keep);
    this.sgr = "";
    this.push("");
    this.write(text);
  }

  section(kind: Section) {
    this.kind = kind;
    // an empty current line already belongs to the new block
    if (this.currentEmpty) this.kinds[this.kinds.length - 1] = kind;
  }

  activity(text: string) {
    this.onActivity(text);
  }

  private blockAt(i: number): Block | undefined {
    const line = this.lines[i];
    return line?.startsWith(MARK) ? this.blocks[Number(line.slice(1))] : undefined;
  }

  /** index of the last line that is not empty (the padding of a user message counts as content) */
  private lastUsed(): number {
    let i = this.lines.length - 1;
    while (i >= 0 && this.kinds[i] !== "user" && !this.lines[i]!.startsWith(MARK) && stripAnsi(this.lines[i]!) === "") i--;
    return i;
  }

  block(b: Block) {
    if (!this.currentEmpty) this.write("\n");
    this.sgr = "";
    const last = this.lastUsed();
    if (b.type === "tool" || b.type === "flow") {
      // consecutive tool calls stay together, everything else gets one empty line
      const together = b.type === "tool" && ["tool", "output"].includes(this.blockAt(last)?.type ?? "");
      const gap = last < 0 || together ? 0 : 1;
      this.lines.splice(last + 1);
      this.kinds.splice(last + 1);
      for (let i = 0; i < gap; i++) this.push("");
      this.push("");
    }
    this.blocks.push(b);
    this.lines[this.lines.length - 1] = MARK + (this.blocks.length - 1);
    this.kinds[this.kinds.length - 1] = this.kind;
    this.push("");
    this.onChange();
  }

  /** Result of the latest tool call: shown on its line, or below a preview printed in between. */
  result(r: ResultView) {
    const last = this.lastUsed();
    const b = this.blockAt(last);
    if (b?.type === "tool" && !b.result) {
      b.result = r;
      this.forget(last);
      this.onChange();
    } else this.block({ type: "output", result: r });
  }

  update(b: Block) {
    const i = this.lines.lastIndexOf(MARK + this.blocks.indexOf(b));
    if (i < 0) return; // removed by /clear or /rewind
    this.forget(i);
    this.onChange();
  }

  private forget(i: number) {
    for (const e of ["0", "1"]) this.cache.delete(`${this.kinds[i]}\u0000${e}${this.lines[i]}`);
  }

  /** Rows of one line at the given width, decorated by kind. */
  rows(i: number, width: number, accent: number): string[] {
    if (width !== this.cacheWidth || this.cache.size > 20_000) {
      this.cache.clear();
      this.cacheWidth = width;
    }
    const kind = this.kinds[i]!;
    const line = this.lines[i]!;
    const key = kind === "user" ? `user\u0000${accent}${line}` : `${kind}\u0000${this.expanded ? 1 : 0}${line}`;
    let rows = this.cache.get(key);
    if (!rows) {
      const b = this.blockAt(i);
      rows = b ? renderBlock(b, b.type === "flow" ? width : width - 2, this.expanded).map((r) => (b.type === "flow" ? r : `  ${r}`)) : decorate(line, kind, width, accent);
      this.cache.set(key, rows);
    }
    return rows;
  }

  /** first lines of the user's own messages */
  messageStarts(): number[] {
    return this.kinds.flatMap((k, i) => (k === "user" && this.kinds[i - 1] !== "user" ? [i] : []));
  }

  /** Every place a text occurs: the line, and which of its matching rows (blocks have many). */
  find(query: string): Hit[] {
    const q = query.toLowerCase();
    if (!q) return [];
    return this.lines.flatMap((l, line) => {
      const b = this.blockAt(line);
      const found = (b ? blockText(b) : stripAnsi(l)).toLowerCase().split("\n").filter((x) => x.includes(q)).length;
      return Array.from({ length: found }, (_, nth) => ({ line, nth }));
    });
  }

  /** Row of a hit within its line; opens a collapsed block if the text is hidden there. */
  reveal(hit: Hit, query: string, width: number, accent: number): number {
    const q = query.toLowerCase();
    const matching = () => this.rows(hit.line, width, accent).flatMap((r, i) => (stripAnsi(r).toLowerCase().includes(q) ? [i] : []));
    let rows = matching();
    const b = this.blockAt(hit.line);
    if (rows.length <= hit.nth && b && b.type !== "table" && !b.open && !this.expanded) {
      b.open = true;
      this.forget(hit.line);
      rows = matching();
    }
    return rows[Math.min(hit.nth, rows.length - 1)] ?? 0;
  }

  /** Remove everything from line `n` on. */
  cut(n: number) {
    this.lines.splice(n);
    this.kinds.splice(n);
    this.kind = "plain";
    this.sgr = "";
    this.push("");
    this.onChange();
  }

  /** Line where the next output starts. */
  get end() {
    return this.lines.length - (this.currentEmpty ? 1 : 0);
  }

  clear() {
    this.lines = [""];
    this.kinds = ["plain"];
    this.blocks = [];
    this.kind = "plain";
    this.sgr = "";
    this.cache.clear();
    this.onChange();
  }

  clearCache() {
    this.cache.clear();
  }
}

/** Indent, bar or background for each kind of transcript block. */
function decorate(line: string, kind: Section, width: number, accent: number): string[] {
  switch (kind) {
    case "user": {
      const inner = width - 4;
      return wrapAnsi(line, inner).map((r) => `${bg(theme.panel)}${fg(accent)}▌\x1b[39m  ${padTo(r, inner)} \x1b[49m`);
    }
    case "thinking":
      return wrapAnsi(line, width - 4).map((r) => `  ${fg(theme.faint)}┊\x1b[39m ${r}`);
    case "assistant":
    case "tool":
      return wrapAnsi(line, width - 2).map((r) => `  ${r}`);
    default:
      return wrapAnsi(line, width);
  }
}

/** Highlight a search text inside a row that may contain color codes. */
export function markMatches(row: string, query: string): string {
  const plain = stripAnsi(row);
  const low = plain.toLowerCase();
  const q = query.toLowerCase();
  if (!q || low.length !== plain.length || !low.includes(q)) return row;
  const on = new Uint8Array(plain.length);
  for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + q.length)) on.fill(1, i, i + q.length);
  let out = "";
  let at = 0;
  let active = false;
  for (const m of row.matchAll(/\x1b\[[0-9;]*m|[\s\S]/g)) {
    if (m[0].length > 1) {
      out += m[0];
      continue;
    }
    if (!!on[at] !== active) out += (active = !active) ? "\x1b[7m" : "\x1b[27m";
    out += m[0];
    at++;
  }
  return out + (active ? "\x1b[27m" : "");
}

