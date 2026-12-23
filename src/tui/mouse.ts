/**
 * Marking text with the mouse. Letting go copies it. A selection stays in the
 * area where it began: conversation, input box, or anything else on screen.
 */
import { tr } from "../i18n.ts";
import { askedTerminal, toClipboard } from "../external.ts";
import { cut, indexAt, invert, order, tidy, wordAt, type Spot } from "../select.ts";
import { displayWidth, padTo, stripAnsi } from "../text.ts";
import type { Tui } from "../tui.ts";
import { theme } from "../ui.ts";
import type { InputLayout } from "./input.ts";
import { bold, fg } from "./style.ts";
import type { Point } from "./terminal.ts";

/** b is where the mouse is, so it can lie before a. */
export type Selection = TextSelection | InputSelection | ScreenSelection;
interface TextSelection {
  area: "text";
  a: Spot;
  b: Spot;
}
/** Positions in the input text, both characters included. */
interface InputSelection {
  area: "input";
  a: number;
  b: number;
}
/** Panels, sidebar, start screen: taken from the screen, between two columns. */
interface ScreenSelection {
  area: "screen";
  a: Point;
  b: Point;
  left: number;
  right: number;
}

/** Where things are on screen, from the last drawing. */
export interface ScreenMap {
  /** rows of the conversation, from the top */
  height: number;
  /** width of the main column */
  width: number;
  spots: (Spot | undefined)[];
  /** first screen row of the input text, which of its rows that is, and how many are visible */
  inputY: number;
  inputTop: number;
  inputRows: number;
}

/** columns before the text in the input box: "│ › " */
const INPUT_MARGIN = 4;
const MULTI_CLICK_MS = 400;
/** how long "✓ Kopiert" stays */
const NOTE_MS = 2000;

const ordered = (s: TextSelection): [Spot, Spot] => (order(s.a, s.b) <= 0 ? [s.a, s.b] : [s.b, s.a]);
const orderedPoints = ({ a, b }: ScreenSelection): [Point, Point] => (a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a]);
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

export class Mouse {
  selection: Selection | null = null;
  map: ScreenMap = { height: 0, width: 0, spots: [], inputY: 0, inputTop: 0, inputRows: 0 };
  /** the left button is down: where, and what it hit */
  private press: { at: Point; start: Selection | null } | null = null;
  /** clicks in the same place, one after the other; `cursor` = input cursor before the first one */
  clicks = { x: -1, y: -1, time: 0, n: 0, cursor: 0 };
  /** keeps scrolling while the mouse is held at the edge */
  edgeTimer: NodeJS.Timeout | null = null;
  /** copies run one after the other: a triple click copies twice, and the last one has to win */
  copying: Promise<void> = Promise.resolve();
  private copiedAt = 0;
  private ui: Tui;

  constructor(ui: Tui) {
    this.ui = ui;
  }

  /** A report of the terminal. The button number also says whether it is a move (32) or the wheel (64). */
  handle(button: number, at: Point, down: boolean) {
    const which = button & 3;
    if (button & 64) {
      if (which === 0) this.ui.scrollBy(3);
      if (which === 1) this.ui.scrollBy(-3);
      return;
    }
    if (which !== 0) return; // only the left button
    if (button & 32) this.drag(at);
    else if (down) this.pressDown(at);
    else this.release();
  }

  /** Forget the selection, e.g. because a key was pressed or the window changed. */
  clear() {
    this.selection = this.press = null;
    this.stopEdge();
  }

  stopEdge() {
    if (this.edgeTimer) clearInterval(this.edgeTimer);
    this.edgeTimer = null;
  }

  /** Ctrl+C right after marking is a habit from other programs. true = ignore it (once). */
  justCopied(): boolean {
    if (Date.now() - this.copiedAt >= NOTE_MS) return false;
    this.copiedAt = 0;
    return true;
  }

  // ---------------------------------------------------------------- press, drag, release

  private pressDown(at: Point) {
    const { input } = this.ui;
    const c = this.clicks;
    const again = c.x === at.x && c.y === at.y && Date.now() - c.time < MULTI_CLICK_MS;
    this.clicks = { ...at, time: Date.now(), n: again ? (c.n % 3) + 1 : 1, cursor: again ? c.cursor : input.cursor };
    this.ui.hint = "";
    const start = this.hit(at);
    this.press = { at, start };
    this.selection = null;
    if (start && this.clicks.n > 1) {
      if (start.area === "input") {
        input.cursor = this.clicks.cursor; // the first of these clicks was not meant for the cursor
        this.selection = this.inputWord(start.a, this.clicks.n === 3);
      } else if (start.area === "text") this.selection = this.textWord(start.a, this.clicks.n === 3);
    }
    this.ui.scheduleRender();
  }

  /** The mouse moves with the button down: stretch the selection, and scroll at the edges. */
  private drag(at: Point) {
    const p = this.press;
    if (!p?.start) return;
    if (!this.selection && at.x === p.at.x && at.y === p.at.y) return;
    const start = p.start;
    this.extend(start, at);
    this.stopEdge();
    // held at the upper or lower edge of the conversation: scroll on
    const by = start.area !== "text" ? 0 : at.y <= 0 ? 2 : at.y >= this.map.height && this.ui.conversation.scroll ? -2 : 0;
    if (!by) return;
    this.edgeTimer = setInterval(() => {
      this.ui.scrollBy(by);
      this.ui.render();
      this.extend(start, at);
    }, 60);
  }

  private release() {
    this.stopEdge();
    if (this.press && this.selection) this.copy();
    else if (this.press?.start?.area === "input") {
      // a plain click sets the cursor; marking text leaves it where it is
      this.ui.input.cursor = this.press.start.a;
      this.ui.scheduleRender();
    }
    this.press = null;
  }

  /** What is under the mouse, as an empty selection. null = nothing that may be copied. */
  private hit(at: Point): Selection | null {
    const m = this.map;
    if (at.y < m.height && at.x < m.width && !this.ui.menu && !this.ui.transcript.empty) {
      const spot = m.spots[at.y];
      const a = spot ? { ...spot, col: at.x } : { line: 0, row: 0, col: 0 };
      return { area: "text", a, b: a };
    }
    if (at.y >= m.inputY && at.y < m.inputY + m.inputRows && at.x < m.width) {
      if (this.ui.question?.secret) return null;
      const a = this.inputPosition(at);
      return { area: "input", a, b: a };
    }
    const inSidebar = at.x >= m.width;
    return { area: "screen", a: at, b: at, left: inSidebar ? m.width + 1 : 0, right: (inSidebar ? this.ui.cols : m.width) - 1 };
  }

  /** Stretch the selection from where it began to the mouse. */
  private extend(start: Selection, at: Point) {
    const m = this.map;
    switch (start.area) {
      case "text": {
        const own = m.spots[clamp(at.y, 0, m.height - 1)];
        const spot = own ?? m.spots.find(Boolean);
        // below the conversation: to the end of the row; above a short one: from its beginning
        const col = at.y >= m.height ? m.width : own ? Math.min(at.x, m.width - 1) : 0;
        if (spot) this.selection = { ...start, b: { ...spot, col } };
        break;
      }
      case "input":
        this.selection = { ...start, b: this.inputPosition(at) };
        break;
      case "screen":
        this.selection = { ...start, b: { x: clamp(at.x, start.left, start.right), y: clamp(at.y, 0, this.ui.rows - 1) } };
    }
    this.ui.scheduleRender();
  }

  /** Double click: the word at a place. Triple click: the whole line, however often it is wrapped. */
  private textWord({ line, row, col }: Spot, wholeLine: boolean): Selection | null {
    const rows = this.ui.transcript.rows(line, this.map.width, this.ui.accent);
    if (wholeLine) return { area: "text", a: { line, row: 0, col: 0 }, b: { line, row: rows.length - 1, col: this.map.width } };
    const word = wordAt(rows[row] ?? "", col);
    return word && { area: "text", a: { line, row, col: word[0] }, b: { line, row, col: word[1] } };
  }

  private inputWord(at: number, everything: boolean): Selection | null {
    const { text } = this.ui.input;
    if (everything) return text ? { area: "input", a: 0, b: text.length - 1 } : null;
    const inWord = (i: number) => /\S/.test(text[i] ?? " ");
    if (!inWord(at)) return null;
    let [a, b] = [at, at];
    while (inWord(a - 1)) a--;
    while (inWord(b + 1)) b++;
    return { area: "input", a, b };
  }

  /** Position in the input text under the mouse. */
  private inputPosition(at: Point): number {
    const m = this.map;
    const { rows, starts } = this.ui.inputLayout();
    const n = clamp(m.inputTop + at.y - m.inputY, 0, rows.length - 1);
    if (at.y < m.inputY && n === 0) return 0;
    if (at.y >= m.inputY + m.inputRows) return this.ui.input.text.length;
    return starts[n]! + indexAt(rows[n]!, Math.max(0, at.x - INPUT_MARGIN));
  }

  // ---------------------------------------------------------------- copying

  private copy() {
    const text = this.selectedText();
    const marked = this.selection;
    this.copying = this.copying.then(async () => {
      if (text.trim()) await this.toClipboard(text);
      // done: the mark goes, unless the user is marking something else already
      if (this.selection === marked) this.selection = null;
      this.ui.scheduleRender();
    });
  }

  private async toClipboard(text: string) {
    const lines = text.split("\n").length;
    const how = await toClipboard(text);
    this.copiedAt = Date.now();
    if (how === "failed") return this.ui.note(tr`Zwischenablage nicht verfügbar`, NOTE_MS);
    const done = `${fg(theme.green)}${bold(`✓ ${lines > 1 ? tr`${lines} Zeilen kopiert` : tr`Kopiert`}`)}`;
    // there is more to read, so this one stays longer
    if (how === "asked") return this.ui.note(`${done}${fg(theme.faint)} ${askedTerminal()}`, 2 * NOTE_MS);
    this.ui.note(done, NOTE_MS);
  }

  private selectedText(): string {
    const s = this.selection;
    if (!s) return "";
    if (s.area === "input") return this.ui.input.expand(this.ui.input.text.slice(...this.inputRange(s)));
    if (s.area === "text") return this.ui.transcript.selected(...ordered(s), this.map.width, this.ui.accent);
    const [a, b] = orderedPoints(s);
    const rows = this.ui.terminal.shown.slice(a.y, b.y + 1).map((r) => {
      const [main, side] = r.split("\0").map(stripAnsi) as [string, string];
      return padTo(main, this.map.width) + side;
    });
    return tidy(rows.map((r, i) => cut(r, i ? s.left : a.x, i === rows.length - 1 ? b.x : s.right)));
  }

  /** From..to in the input text, `to` behind the last character. */
  private inputRange(s: InputSelection): [number, number] {
    const last = Math.max(s.a, s.b);
    const length = this.ui.input.text.slice(last).match(/^[\s\S]\ufe0f?/u)?.[0].length ?? 0;
    return [Math.min(s.a, s.b), last + length];
  }

  // ---------------------------------------------------------------- showing what is marked

  /** A row of the conversation. */
  markText(row: string, spot: Spot | undefined): string {
    const s = this.selection;
    if (s?.area !== "text" || !spot) return row;
    const [a, b] = ordered(s);
    const compare = (p: Spot) => spot.line - p.line || spot.row - p.row;
    if (compare(a) < 0 || compare(b) > 0) return row;
    const from = Math.max(this.ui.transcript.margin(spot.line), compare(a) === 0 ? a.col : 0);
    return invert(row, from, Math.min(lastColumn(row), compare(b) === 0 ? b.col : Infinity));
  }

  /** A row of the input text. */
  markInput(shown: string, layout: InputLayout, row: number): string {
    const s = this.selection;
    if (s?.area !== "input" || !this.ui.input.text) return shown;
    const column = (position: number) => displayWidth((layout.rows[row] ?? "").slice(0, Math.max(0, position - layout.starts[row]!)));
    const [from, to] = this.inputRange(s);
    return invert(shown, column(from), column(to) - 1);
  }

  /** A finished screen row, main column and sidebar. */
  markScreen(row: number, line: string, side: string): [string, string] {
    const s = this.selection;
    if (s?.area !== "screen") return [line, side];
    const [a, b] = orderedPoints(s);
    if (row < a.y || row > b.y) return [line, side];
    const from = row === a.y ? a.x : s.left;
    const to = row === b.y ? b.x : s.right;
    const { width } = this.map;
    return s.left ? [line, invert(side, from - width, to - width)] : [invert(line, from, Math.min(to, lastColumn(line))), side];
  }
}

/** Last column with something in it. */
const lastColumn = (row: string) => displayWidth(stripAnsi(row).trimEnd()) - 1;
