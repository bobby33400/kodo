/**
 * Renders streamed Markdown in the terminal.
 *
 * Text arrives in small pieces. The unfinished line is printed raw so the user
 * sees it streaming; once the line is complete it is erased and printed again
 * formatted (headings, lists, **bold**, `code`, code blocks, quotes, links).
 * Table rows are collected and re-drawn aligned once the table ends.
 * Without a TTY (pipes, NO_COLOR) text passes through unchanged.
 */

const ESC = "\x1b[";
const RESET = `${ESC}0m`;
const style = {
  bold: (s: string) => `${ESC}1m${s}${ESC}22m`,
  italic: (s: string) => `${ESC}3m${s}${ESC}23m`,
  strike: (s: string) => `${ESC}9m${s}${ESC}29m`,
  underline: (s: string) => `${ESC}4m${s}${ESC}24m`,
  gray: (s: string) => `${ESC}38;5;240m${s}${ESC}39m`,
  cyan: (s: string) => `${ESC}38;5;80m${s}${ESC}39m`, // inline code, bullets
  magenta: (s: string) => `${ESC}38;5;214m${s}${ESC}39m`, // headings (kodo amber)
  yellow: (s: string) => `${ESC}38;5;180m${s}${ESC}39m`, // code block text
};

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const WIDE_EMOJI = /\p{Emoji_Presentation}/u;

/** Display width of a string (wide CJK and emoji count as 2 columns). */
export function displayWidth(s: string): number {
  let w = 0;
  let prevWasEmojiBase = false;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0)!;
    // variation selector 16 turns the previous symbol into a 2-column emoji ("⚠️")
    if (cp === 0xfe0f) {
      if (prevWasEmojiBase) w += 1;
      prevWasEmojiBase = false;
      continue;
    }
    if (cp < 32 || (cp >= 0x300 && cp <= 0x36f) || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0e)) continue;
    const wide =
      WIDE_EMOJI.test(ch) ||
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff);
    prevWasEmojiBase = !wide && /\p{Emoji}/u.test(ch) && cp > 0xff;
    w += wide ? 2 : 1;
  }
  return w;
}

/** Inline Markdown: `code`, **bold**, *italic*, ~~strike~~, [links](url). */
export function renderInline(text: string): string {
  const parts = text.split(/(`+[^`]+?`+)/);
  return parts
    .map((part) => {
      const code = part.match(/^(`+)([^`]+?)\1$/);
      if (code) return style.cyan(code[2]!);
      return part
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, (_, t) => style.bold(t))
        .replace(/__(?=\S)(.+?)(?<=\S)__/g, (_, t) => style.bold(t))
        .replace(/(^|[^*\w])\*(?=\S)([^*]+?)(?<=\S)\*(?!\*)/g, (_, pre, t) => pre + style.italic(t))
        .replace(/(^|[^_\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, (_, pre, t) => pre + style.italic(t))
        .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, (_, t) => style.strike(t))
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) =>
          label === url ? style.underline(url) : `${style.underline(label)} ${style.gray(`(${url})`)}`,
        );
    })
    .join("");
}

const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isTableSeparator = (l: string) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("-");

import { getSink, type Sink } from "./ui.ts";

export class MarkdownStream {
  /** set when output goes to the full-screen UI: lines are replaced there, not erased with escape codes */
  private logical: Sink | null = null;
  private partial = "";
  private partialWidth = 0;
  private inCode = false;
  private table: string[] = [];
  private tableScreenRows = 0;
  readonly enabled: boolean;
  private write: (s: string) => void;

  constructor(write: (s: string) => void = (s) => process.stdout.write(s), enabled?: boolean) {
    this.write = write;
    const sinkNow = getSink();
    this.logical = sinkNow.replaceTail ? sinkNow : null;
    this.enabled = enabled ?? (!!this.logical || (!!process.stdout.isTTY && !process.env.NO_COLOR));
  }

  private get cols() {
    return process.stdout.columns || 80;
  }

  push(delta: string) {
    if (!this.enabled) return this.write(delta);
    const pieces = delta.replace(/\r/g, "").replace(/\t/g, "  ").split("\n");
    pieces.forEach((piece, i) => {
      if (piece) {
        this.partial += piece;
        this.partialWidth += displayWidth(piece);
        this.write(piece);
      }
      if (i < pieces.length - 1) this.endLine(true);
    });
  }

  /** Render whatever is pending (call before other output and at the end). */
  flush() {
    if (!this.enabled) return;
    if (this.partial) this.endLine(false);
    else if (this.table.length) this.flushTable();
  }

  private erasePartial() {
    if (!this.partialWidth) {
      this.write("\r");
      return;
    }
    const rows = Math.max(1, Math.ceil(this.partialWidth / this.cols));
    this.write((rows > 1 ? `${ESC}${rows - 1}A` : "") + `\r${ESC}J`);
  }

  private endLine(newline: boolean) {
    if (this.logical) return this.endLineLogical(newline);
    const line = this.partial;
    const rawRows = Math.max(1, Math.ceil(this.partialWidth / this.cols));
    this.partial = "";

    // Table rows stay raw on screen until the table is complete.
    if (!this.inCode && isTableLine(line) && newline) {
      this.partialWidth = 0;
      this.table.push(line);
      this.tableScreenRows += rawRows;
      this.write("\n");
      return;
    }

    this.erasePartial();
    this.partialWidth = 0;
    if (this.table.length) this.flushTable();
    this.write(this.renderLine(line) + (newline ? "\n" : ""));
  }

  /** Full-screen UI: the transcript keeps logical lines, so just replace them. */
  private endLineLogical(newline: boolean) {
    const line = this.partial;
    this.partial = "";
    this.partialWidth = 0;
    if (!this.inCode && isTableLine(line) && newline) {
      this.table.push(line);
      this.tableScreenRows += 1;
      this.write("\n");
      return;
    }
    const rendered = this.renderLine(line) + (newline ? "\n" : "");
    if (this.table.length) {
      const table = renderTable(this.table, this.cols);
      this.logical!.replaceTail!(this.tableScreenRows + 1, table + rendered);
      this.table = [];
      this.tableScreenRows = 0;
    } else {
      this.logical!.replaceTail!(1, rendered);
    }
  }

  private flushTable() {
    if (this.logical) {
      this.logical.replaceTail!(this.tableScreenRows + 1, renderTable(this.table, this.cols));
      this.table = [];
      this.tableScreenRows = 0;
      return;
    }
    // Move up over the raw table rows and draw the aligned table instead.
    this.write(`${ESC}${this.tableScreenRows}A\r${ESC}J`);
    this.write(renderTable(this.table, this.cols));
    this.table = [];
    this.tableScreenRows = 0;
  }

  private renderLine(line: string): string {
    const fence = line.match(/^\s*(```|~~~)\s*([\w+#.-]*)/);
    if (fence) {
      this.inCode = !this.inCode;
      return this.inCode ? style.gray(`┌─${fence[2] ? " " + fence[2] + " " : ""}`) : style.gray("└─");
    }
    if (this.inCode) return style.gray("│ ") + style.yellow(line);

    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      const level = m[1]!.length;
      const text = renderInline(m[2]!);
      if (level === 1) return style.bold(style.underline(style.magenta(text)));
      if (level === 2) return style.bold(style.magenta(text));
      return style.bold(text);
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return style.gray("─".repeat(Math.min(this.cols, 48)));
    if ((m = line.match(/^(\s*)>\s?(.*)$/))) return m[1] + style.gray("│ ") + style.italic(renderInline(m[2]!));
    if ((m = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/))) {
      return `${m[1]}${m[2] === " " ? "☐" : style.cyan("☑")} ${renderInline(m[3]!)}`;
    }
    if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/))) return `${m[1]}${style.cyan("•")} ${renderInline(m[2]!)}`;
    if ((m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) return `${m[1]}${style.cyan(m[2] + ".")} ${renderInline(m[3]!)}`;
    return renderInline(line);
  }
}

function renderTable(lines: string[], cols: number): string {
  const rows = lines
    .filter((l) => !isTableSeparator(l))
    .map((l) =>
      l
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split(/(?<!\\)\|/)
        .map((cell) => renderInline(cell.trim().replace(/\\\|/g, "|"))),
    );
  const hasHeader = lines.length > 1 && isTableSeparator(lines[1]!);
  const n = Math.max(...rows.map((r) => r.length));
  const widths = Array.from({ length: n }, (_, i) => Math.max(...rows.map((r) => displayWidth(r[i] ?? ""))));
  const total = widths.reduce((a, b) => a + b, 0) + (n - 1) * 3 + 2;
  // Too wide for the terminal: show the rows as simple lines instead.
  if (total > cols) return rows.map((r) => r.join(style.gray(" │ "))).join("\n") + "\n";

  const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - displayWidth(s)));
  let outText = "";
  rows.forEach((r, idx) => {
    const cells = widths.map((w, i) => pad(r[i] ?? "", w));
    const line = " " + cells.map((cell) => (idx === 0 && hasHeader ? style.bold(cell) : cell)).join(style.gray(" │ "));
    outText += line + "\n";
    if (idx === 0 && hasHeader) outText += style.gray("─" + widths.map((w) => "─".repeat(w)).join("─┼─") + "─") + "\n";
  });
  return outText;
}

export { RESET };
