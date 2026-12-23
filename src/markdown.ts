/**
 * Renders streamed Markdown in the terminal.
 *
 * Text arrives in small pieces. The unfinished line is printed raw so the user
 * sees it streaming; once the line is complete it is erased and printed again
 * formatted (headings, lists, **bold**, `code`, code blocks, quotes, links).
 * Table rows are collected and re-drawn aligned once the table ends.
 * Without a TTY (pipes, NO_COLOR) the text is not formatted.
 */

import { displayWidth } from "./text.ts";
import { Highlighter } from "./highlight.ts";
import { renderTable } from "./blocks.ts";
import { clean } from "./safety.ts";
import { getSink, outRaw, type Sink } from "./ui.ts";

const ESC = "\x1b[";
const MAX_INLINE = 4000;
const style = {
  bold: (s: string) => `${ESC}1m${s}${ESC}22m`,
  italic: (s: string) => `${ESC}3m${s}${ESC}23m`,
  strike: (s: string) => `${ESC}9m${s}${ESC}29m`,
  underline: (s: string) => `${ESC}4m${s}${ESC}24m`,
  gray: (s: string) => `${ESC}38;5;240m${s}${ESC}39m`, // frames and lines
  muted: (s: string) => `${ESC}38;5;246m${s}${ESC}39m`,
  cyan: (s: string) => `${ESC}38;5;80m${s}${ESC}39m`, // inline code, bullets
  magenta: (s: string) => `${ESC}38;5;214m${s}${ESC}39m`, // headings (kodo amber)
};

/** Inline Markdown: `code`, **bold**, *italic*, ~~strike~~, [links](url). */
export function renderInline(text: string): string {
  // no sentence is that long; looking for pairs of * in it would take ages
  if (text.length > MAX_INLINE) return text;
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
          label === url ? style.underline(url) : `${style.underline(label)} ${style.muted(`(${url})`)}`,
        );
    })
    .join("");
}

const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l);

export class MarkdownStream {
  /** set when output goes to the full-screen UI: lines are replaced there, not erased with escape codes */
  private logical: Sink | null = null;
  private partial = "";
  private partialWidth = 0;
  private inCode = false;
  private code = new Highlighter("");
  private table: string[] = [];
  private tableScreenRows = 0;
  readonly enabled: boolean;
  private write: (s: string) => void;

  constructor(write: (s: string) => void = outRaw, enabled?: boolean, sinkNow: Sink = getSink()) {
    this.write = write;
    this.logical = sinkNow.replaceTail ? sinkNow : null;
    this.enabled = enabled ?? (!!this.logical || (!!process.stdout.isTTY && !process.env.NO_COLOR));
  }

  private get cols() {
    return process.stdout.columns || 80;
  }

  /** Add text as it arrives. Control characters in it are made visible. */
  push(delta: string) {
    delta = clean(delta.replace(/\r/g, ""));
    if (!this.enabled) return this.write(delta);
    const pieces = delta.replace(/\t/g, "    ").split("\n");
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

  /** A line is complete: replace the raw text on screen with the formatted one. */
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
      this.flushTable();
      this.write(rendered);
    } else {
      this.logical!.replaceTail!(1, rendered);
    }
  }

  /** The table is complete: replace its raw rows with the aligned table. */
  private flushTable() {
    if (this.logical) {
      // kept as a block, so it is laid out again when the window changes
      this.logical.replaceTail!(this.tableScreenRows + 1, "");
      this.logical.block!({ type: "table", lines: this.table });
      this.table = [];
      this.tableScreenRows = 0;
      return;
    }
    // Move up over the raw table rows and draw the aligned table instead.
    this.write(`${ESC}${this.tableScreenRows}A\r${ESC}J`);
    this.write(renderTable(this.table, this.cols).join("\n") + "\n");
    this.table = [];
    this.tableScreenRows = 0;
  }

  /** Format one line: heading, list, quote, code or plain text. */
  private renderLine(line: string): string {
    const fence = line.match(/^\s*(```|~~~)\s*([\w+#.-]*)/);
    if (fence) {
      this.inCode = !this.inCode;
      if (this.inCode) this.code = new Highlighter(fence[2] ?? "");
      return this.inCode ? style.gray(`┌─${fence[2] ? " " + fence[2] + " " : ""}`) : style.gray("└─");
    }
    if (this.inCode) return style.gray("│ ") + this.code.line(line);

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
