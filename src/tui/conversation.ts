/** The scrollable view of the conversation: which rows of the transcript are visible. */
import { Transcript } from "../transcript.ts";
import type { Spot } from "../select.ts";

export interface VisibleRows {
  rows: string[];
  /** where each row comes from; undefined = empty row above a short conversation */
  spots: (Spot | undefined)[];
}

export class ConversationView {
  transcript = new Transcript();
  /** rows scrolled up from the bottom, 0 = the newest text is visible */
  scroll = 0;
  /** height of the whole conversation when it was last measured */
  total = 0;
  /** bottom line of the view and the width it was wrapped for, to stay there when the width changes */
  anchor = { line: 0, width: 0 };

  /** Rows of one line, wrapped and colored. */
  private rowsOf(line: number, width: number, accent: number) {
    return this.transcript.rows(line, width, accent);
  }

  /** Height of the lines from..to (to not included). */
  private heightOf(from: number, to: number, width: number, accent: number): number {
    let rows = 0;
    for (let i = from; i < to; i++) rows += this.rowsOf(i, width, accent).length;
    return rows;
  }

  /** The part to show in a window of this size. */
  visible(width: number, height: number, accent: number): VisibleRows {
    const lines = this.transcript.lines.length;
    this.keepPlace(width, height, accent);

    // collect from the bottom up, only as much as is needed
    const rows: string[] = [];
    const spots: (Spot | undefined)[] = [];
    for (let i = lines - 1; i >= 0 && rows.length < height + this.scroll; i--) {
      const own = this.rowsOf(i, width, accent);
      rows.unshift(...own);
      spots.unshift(...own.map((_, row) => ({ line: i, row, col: 0 })));
    }
    const end = rows.length - this.scroll;
    const start = Math.max(0, end - height);
    const missing = height - (end - start);
    return {
      rows: [...Array<string>(missing).fill(""), ...rows.slice(start, end)],
      spots: [...Array<undefined>(missing).fill(undefined), ...spots.slice(start, end)],
    };
  }

  /** When the user has scrolled up, the same text stays in view while new text arrives or the width changes. */
  private keepPlace(width: number, height: number, accent: number) {
    const lines = this.transcript.lines.length;
    const total = this.heightOf(0, lines, width, accent);
    if (this.scroll > 0) {
      if (width !== this.anchor.width) this.scroll = this.heightOf(this.anchor.line + 1, lines, width, accent);
      else if (total > this.total) this.scroll += total - this.total;
    }
    this.total = total;
    this.scroll = Math.min(this.scroll, Math.max(0, total - height));

    let bottom = lines - 1;
    for (let below = 0; bottom > 0; bottom--) {
      below += this.rowsOf(bottom, width, accent).length;
      if (below > this.scroll) break;
    }
    this.anchor = { line: bottom, width };
  }

  /** Scroll up (positive) or down. */
  scrollBy(rows: number, height: number) {
    this.scroll = Math.max(0, Math.min(this.scroll + rows, Math.max(0, this.total - height)));
  }

  /** Scroll so that a line appears `offset` rows below the top. */
  scrollTo(line: number, offset: number, width: number, height: number, accent: number) {
    const row = this.heightOf(0, line, width, accent);
    this.total = row + this.heightOf(line, this.transcript.lines.length, width, accent);
    this.scroll = Math.max(0, this.total - height - Math.max(0, row - offset));
  }

  /** Line of the previous or next message the user wrote, seen from the top of the view. */
  neighborMessage(dir: -1 | 1, width: number, height: number, accent: number): number | null {
    const starts = this.transcript.messageStarts();
    const top = this.total - height - this.scroll;
    const rows = starts.map((i) => this.heightOf(0, i, width, accent));
    const target = dir < 0 ? rows.findLastIndex((r) => r < top) : rows.findIndex((r) => r > top);
    return starts[target] ?? null;
  }
}
