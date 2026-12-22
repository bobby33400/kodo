/**
 * The terminal itself: switching it to full screen and back, sorting what it
 * sends (keys, mouse, focus, colors) and drawing only the rows that changed.
 */
import { StringDecoder } from "node:string_decoder";
import { baseCodes, paint, themeName } from "../theme.ts";
import { onlyColors } from "../safety.ts";
import { displayWidth, truncate } from "../text.ts";
import { ESC } from "./style.ts";

/** A place on screen, counted from 0. */
export interface Point {
  x: number;
  y: number;
}

/** One picture of the whole screen. */
export interface Frame {
  main: string[];
  /** sidebar rows, null = no sidebar */
  side: string[] | null;
  rows: number;
  cols: number;
  /** width of the main column */
  mainWidth: number;
  cursor: Point;
  /** last touch before drawing: marks what is selected with the mouse */
  mark(row: number, line: string, side: string): [string, string];
}

export class Terminal {
  /** KODO_MOUSE=0 leaves the mouse to the terminal */
  private mouse = process.env.KODO_MOUSE !== "0";
  /** what is on screen now, one entry per row: main column, "\0", sidebar */
  shown: string[] = [];
  private shownTheme = "";
  /** the screen may hold anything (after a resize): empty it before drawing */
  private dirty = false;

  /** Switch to full screen. */
  open() {
    process.stdout.write(
      // no automatic line breaks (?7l): a row drawn for the old width must not push the others down
      `${ESC}?1049h${ESC}?7l${ESC}2J${ESC}?2004h` +
        (this.mouse ? `${ESC}?1002h${ESC}?1006h` : "") +
        // report focus (for notifications) and the background color (for the auto theme)
        `${ESC}?1004h\x1b]11;?\x1b\\`,
    );
  }

  /** Give the terminal back as it was. Also used when the process ends unexpectedly. */
  static close() {
    process.stdout.write(`${ESC}?1004l${ESC}?1002l${ESC}?1006l${ESC}?2004l${ESC}0m${ESC}?25h${ESC}?7h${ESC}?1049l`);
  }

  /** Draw every row again next time. */
  forget() {
    this.shown = [];
  }

  /** Empty the screen and draw everything again next time. */
  wipe() {
    this.dirty = true;
  }

  /** Bring the screen up to date in a single write. */
  draw(f: Frame) {
    if (this.shownTheme !== themeName()) {
      this.shownTheme = themeName();
      this.forget();
    }
    const base = baseCodes();
    // ?2026: drawn in one go where the terminal supports it, so nothing flickers
    let buf = `${ESC}?2026h${ESC}?25l`;
    if (this.dirty) {
      this.dirty = false;
      this.forget();
      buf += `${ESC}0m${base}${ESC}2J`;
    }
    const next: string[] = [];
    for (let r = 0; r < f.rows; r++) {
      const [line, side] = f.mark(r, truncate(onlyColors(f.main[r] ?? ""), f.mainWidth), onlyColors(f.side?.[r] ?? ""));
      next.push(`${line}\0${side}`);
      if (this.shown[r] !== next[r]) buf += this.row(r, line, side, f, base);
    }
    this.shown = next;
    process.stdout.write(`${buf}${ESC}${f.cursor.y + 1};${f.cursor.x + 1}H${ESC}?25h${ESC}?2026l`);
  }

  private row(r: number, line: string, side: string, f: Frame, base: string): string {
    const at = (col: number) => `${ESC}${r + 1};${col}H`;
    const clear = `${ESC}0m${base}${ESC}K`;
    // in a full row, erasing afterwards would take the last character with it
    const full = displayWidth(line) >= f.cols;
    let buf = (full ? at(Math.max(1, f.cols - 8)) + clear : "") + `${at(1)}${base}${paint(line)}${full ? `${ESC}0m` : clear}`;
    // placed by column: characters the terminal draws wider or narrower cannot shift it
    if (side) buf += `${at(f.mainWidth + 1)}${base}${paint(side)}${ESC}0m`;
    return buf;
  }
}

/** Receives what is not a key press. */
export interface TerminalEvents {
  /** answer to the question for the background color */
  background(reply: string): void;
  focus(on: boolean): void;
  mouse(button: number, at: Point, down: boolean): void;
}

/** Takes mouse, focus and color reports out of the terminal's input; what is left are key presses. */
export class InputSorter {
  private decoder = new StringDecoder("utf8");
  /** beginning of a report whose rest has not arrived yet */
  private partial = "";
  private on: TerminalEvents;

  constructor(on: TerminalEvents) {
    this.on = on;
  }

  /** Pass reports on and return the rest. Reports cut in two are completed with the next data. */
  keys(data: Buffer): string {
    let s = this.partial + this.decoder.write(data);
    const unfinished = s.match(/\x1b\](?:(?!\x07|\x1b\\)[\s\S]){0,60}$|\x1b\[<[\d;]*$/)?.[0] ?? "";
    this.partial = unfinished;
    s = s.slice(0, s.length - unfinished.length);
    return s
      .replace(/\x1b\]11;([^\x07\x1b]*)(?:\x07|\x1b\\)/g, (_m, reply: string) => (this.on.background(reply), ""))
      .replace(/\x1b\[([IO])/g, (_m, f: string) => (this.on.focus(f === "I"), ""))
      .replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_m, button, x, y, end: string) => {
        this.on.mouse(Number(button), { x: Number(x) - 1, y: Number(y) - 1 }, end === "M");
        return "";
      });
  }
}
