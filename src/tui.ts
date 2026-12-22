/**
 * Full-screen terminal UI (like opencode): header, scrollable transcript,
 * input box with "/" and "@" menu, and a status bar. No dependencies: it uses
 * the terminal's alternate screen and redraws only rows that changed.
 */
import { tr } from "./i18n.ts";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import os from "node:os";
import type { App } from "./app.ts";
import { setSink, terminalSink, logoLines, accent, theme, c } from "./ui.ts";
import { displayWidth, padTo, stripAnsi, truncate, truncatePath, wrapAnsi } from "./text.ts";
import { Transcript, markMatches, type Hit } from "./transcript.ts";
import { baseCodes, paint, setTerminalBackground, themeName } from "./theme.ts";
import { loadPrefs } from "./prefs.ts";
import type { Suggestion } from "./menu.ts";
import { TASK_MARK, fmtTokens, type AskInfo, type Task } from "./agent.ts";
import { clipboardImage, droppedImage, editText, editorCommand, toClipboard } from "./external.ts";
import { cut, indexAt, invert, order, tidy, wordAt, type Spot } from "./select.ts";
import { fmtBytes, shortEndpoint } from "./dataflow.ts";
import { errorText } from "./app.ts";
import { MarkdownStream } from "./markdown.ts";
import { clean } from "./safety.ts";
import { activePolicy } from "./policy.ts";
import { storage } from "./session.ts";

type Key = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string };

interface Aside {
  question: string;
  view: Transcript;
  /** where the question went */
  flow: string;
  done: boolean;
  scroll: number;
  ac: AbortController;
}

/** Text marked with the mouse; b is where the mouse is, so it can lie before a. */
type Selection =
  | { area: "text"; a: Spot; b: Spot }
  /** positions in the input text, both characters included */
  | { area: "input"; a: number; b: number }
  /** anything else on screen, within the main column or the sidebar */
  | { area: "screen"; a: Point; b: Point; left: number; right: number };
type Point = { x: number; y: number };

const ESC = "\x1b[";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_INPUT_ROWS = 6;
const MAX_MENU_ROWS = 8;
const MAX_CHOICES = 8;
const MAX_TASK_ROWS = 6;
const SIDEBAR_MIN_COLS = 120;
const SIDEBAR_WIDTH = 34;
const fg = (n: number) => `${ESC}38;5;${n}m`;
const bg = (n: number) => `${ESC}48;5;${n}m`;
const FG0 = `${ESC}39m`;
const BG0 = `${ESC}49m`;

// ------------------------------------------------------------------ the UI

export class Tui {
  private app: App;
  private transcript = new Transcript();

  private input = "";
  private cursor = 0;
  private history: string[];
  private histIdx = -1;
  private draft = "";

  private scroll = 0; // rows scrolled up from the bottom
  private lastTotalRows = 0;

  private menu: { items: Suggestion[]; from: number; selected: number } | null = null;
  private menuDismissedFor: string | null = null;

  private pendingAsk: (AskInfo & { selected: number; resolve: (answer: string) => void }) | null = null;
  /** Ctrl+F: the input box holds the search text */
  private search: { hits: Hit[]; at: number } | null = null;
  /** null = the terminal does not tell */
  private focused: boolean | null = null;
  private busySince = 0;
  private wasBusy = false;
  private lastTook = 0;
  private drawnTheme = "";
  private decoder = new StringDecoder("utf8");
  private partial = "";
  /** input set aside while a question is open */
  private saved = "";
  /** the user was in the middle of typing when the question appeared */
  private typingOn = false;
  private lastKeyAt = 0;
  private queue: string[] = [];
  private processing = false;

  /** side question (/btw) and its answer, shown above the input box until Esc */
  private aside: Aside | null = null;

  private activityText = "";
  private pasting = false;
  private pasted = "";
  /** long pastes: placeholder shown in the input box -> full text */
  private pastes = new Map<string, string>();
  private selection: Selection | null = null;
  /** left button is down: where, and what it hit */
  private press: { at: Point; start: Selection | null } | null = null;
  private clicks = { x: -1, y: -1, time: 0, n: 0, cursor: 0 };
  /** keeps scrolling while the mouse is held at the edge */
  private edgeTimer: NodeJS.Timeout | null = null;
  /** what is where on screen, from the last drawing */
  private map = { height: 0, width: 0, rows: [] as (Spot | undefined)[], inputY: 0, inputTop: 0, inputRows: 0 };
  private lastEsc = 0;
  /** short note in the status bar until the next key */
  private hint = "";
  /** while the user's own editor has the terminal */
  private away = false;
  /** first Ctrl+C of two that quit kodo */
  private quitArmed = 0;
  private spinner = 0;
  private spinnerTimer: NodeJS.Timeout | null = null;
  private prevFrame: string[] = [];
  private renderTimer: NodeJS.Timeout | null = null;
  private mouse = process.env.KODO_MOUSE !== "0";
  private done!: () => void;
  private stopped = false;
  private keyStream = new PassThrough();
  private onData = (d: Buffer) => this.handleData(d);
  /** the screen may hold anything (after a resize): empty it before drawing */
  private wipe = false;
  private resizeTimer: NodeJS.Timeout | null = null;
  /** bottom line of the view and the width it was laid out for, to stay there when the width changes */
  private anchor = { line: 0, width: 0 };
  private onResize = () => {
    this.selection = this.press = null;
    this.wipe = true;
    this.scheduleRender();
    // terminals move or re-wrap old rows while the window is dragged, some of them late: draw once more when it is quiet
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.wipe = true;
      this.scheduleRender();
    }, 120);
  };

  constructor(app: App, history: string[]) {
    this.app = app;
    this.history = history;
  }

  /** Run until the user exits. */
  start(): Promise<void> {
    setSink(this.transcript);
    this.transcript.onChange = () => this.scheduleRender();
    this.transcript.onActivity = (text) => {
      this.activityText = text;
      this.scheduleRender();
    };
    this.app.onChange = () => {
      this.updateSpinner();
      this.scheduleRender();
    };
    this.app.onExit = () => this.stop();
    this.app.agent.opts.ask = (_q, info) => this.ask(info);
    this.app.printStatus = false;
    this.app.takeWaiting = () => this.takeWaiting();
    this.app.onEditInput = (text) => this.setInput(this.collapse(text));

    this.openScreen();
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", this.onData);
    emitKeypressEvents(this.keyStream);
    this.keyStream.on("keypress", (str: string | undefined, key: Key) => this.onKey(str, key ?? {}));
    process.stdout.on("resize", this.onResize);
    process.on("exit", restoreTerminal);

    this.render();
    return new Promise((resolve) => (this.done = resolve));
  }

  /** Start something as if the user had typed it (first start: /setup). */
  begin(command: string) {
    void this.process(command);
  }

  private openScreen() {
    // no automatic line breaks: a row drawn for the old width must not push the others down
    process.stdout.write(`${ESC}?1049h${ESC}?7l${ESC}2J${ESC}?2004h` + (this.mouse ? `${ESC}?1002h${ESC}?1006h` : "") +
        // report focus (for notifications) and the background color (for the auto theme)
        `${ESC}?1004h\x1b]11;?\x1b\\`);
  }

  /** Ctrl+G: write the message in the user's own editor. */
  private async openEditor() {
    if (this.pendingAsk?.secret || this.search) return;
    this.away = true;
    process.stdin.off("data", this.onData);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    restoreTerminal();
    const text = await editText(this.expand(this.input)).catch(() => null);
    this.away = false;
    this.openScreen();
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", this.onData);
    this.prevFrame = [];
    if (text === null) {
      this.transcript.write(c.red(tr`\n✖ Der Editor "${editorCommand()}" ließ sich nicht starten oder wurde mit Fehler beendet. Festlegen mit: export EDITOR=…\n`));
      return this.scheduleRender();
    }
    this.setInput(this.collapse(text));
  }

  /** Ctrl+V: attach the picture in the clipboard (text is pasted by the terminal itself). */
  private async pasteImage() {
    const file = await clipboardImage();
    if (file) this.insert(this.pictureToken(file));
    else {
      this.hint = tr`In der Zwischenablage ist kein Bild`;
      this.scheduleRender();
    }
  }

  private pictureToken(file: string): string {
    const token = tr`[Bild ${this.app.pictures.size + 1}: ${file.split("/").at(-1)!}]`;
    this.app.pictures.set(token, file);
    return token;
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    if (this.renderTimer) clearTimeout(this.renderTimer);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.stopEdge();
    process.stdin.off("data", this.onData);
    process.stdout.off("resize", this.onResize);
    process.off("exit", restoreTerminal);
    restoreTerminal();
    process.stdin.setRawMode(false);
    process.stdin.pause();
    setSink(terminalSink);
    this.done();
  }

  /**
   * Permission question from the agent, answered in the input box. Whatever the
   * user was typing is set aside and comes back afterwards; keys from a sentence
   * still being typed go there too, so they can never answer the question.
   */
  private ask(info: AskInfo): Promise<string> {
    return new Promise((resolve) => {
      this.endSearch(false);
      this.pendingAsk = { ...info, selected: -1, resolve };
      this.saved = this.input;
      if (info.kind !== "input") this.notify(`kodo: ${info.label}`, 0);
      // kodo's own questions follow a key press of the user: what comes next is the answer
      this.typingOn = info.kind !== "input" && Date.now() - this.lastKeyAt < 1200;
      this.setInput(info.initial ?? "");
      this.scheduleRender();
    });
  }

  private endAsk(answer: string) {
    const a = this.pendingAsk!;
    this.pendingAsk = null;
    this.setInput(this.saved);
    this.saved = "";
    a.resolve(answer);
  }

  // ---------------------------------------------------------------- input

  /** Mouse wheel, focus changes and the terminal's color answer are handled here; the rest goes to the key parser. */
  private handleData(d: Buffer) {
    let s = this.partial + this.decoder.write(d);
    this.partial = "";
    // an answer cut in two: wait for the rest
    const open = s.match(/\x1b\](?:(?!\x07|\x1b\\)[\s\S]){0,60}$|\x1b\[<[\d;]*$/);
    if (open) {
      this.partial = open[0];
      s = s.slice(0, -open[0].length);
    }
    const rest = s
      .replace(/\x1b\]11;([^\x07\x1b]*)(?:\x07|\x1b\\)/g, (_m, reply: string) => {
        if (setTerminalBackground(reply)) this.redraw();
        return "";
      })
      .replace(/\x1b\[([IO])/g, (_m, f: string) => {
        this.focused = f === "I";
        return "";
      })
      .replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_m, b, x, y, end: string) => {
        this.onMouse(Number(b), { x: Number(x) - 1, y: Number(y) - 1 }, end === "M");
        return "";
      });
    if (rest) this.keyStream.write(rest);
  }

  // ---------------------------------------------------------------- mouse

  private onMouse(button: number, at: Point, down: boolean) {
    if (button & 64) {
      if ((button & 3) === 0) this.scrollBy(3);
      if ((button & 3) === 1) this.scrollBy(-3);
      return;
    }
    if (button & 3) return; // only the left button
    if (button & 32) return this.dragTo(at);
    if (down) return this.pressAt(at);
    this.stopEdge();
    if (this.press && this.selection) this.copySelection();
    else if (this.press?.start?.area === "input") {
      // a plain click sets the cursor; marking text leaves it where it is
      this.cursor = this.press.start.a;
      this.scheduleRender();
    }
    this.press = null;
  }

  private pressAt(at: Point) {
    const c = this.clicks;
    const again = c.x === at.x && c.y === at.y && Date.now() - c.time < 400;
    this.clicks = { ...at, time: Date.now(), n: again ? (c.n % 3) + 1 : 1, cursor: again ? c.cursor : this.cursor };
    this.selection = null;
    this.hint = "";
    const start = this.hit(at);
    this.press = { at, start };
    if (start?.area === "input") {
      if (this.clicks.n > 1) {
        this.cursor = this.clicks.cursor; // the first of these clicks was not meant for the cursor
        this.selection = this.inputWord(start.a, this.clicks.n === 3);
      }
    } else if (start?.area === "text" && this.clicks.n > 1) {
      const { line, row, col } = start.a;
      const rows = this.transcript.rows(line, this.map.width, this.accent);
      const word = this.clicks.n === 2 ? wordAt(rows[row] ?? "", col) : null;
      if (this.clicks.n === 3) this.selection = { area: "text", a: { line, row: 0, col: 0 }, b: { line, row: rows.length - 1, col: this.map.width } };
      else if (word) this.selection = { area: "text", a: { line, row, col: word[0] }, b: { line, row, col: word[1] } };
    }
    this.scheduleRender();
  }

  private dragTo(at: Point) {
    const p = this.press;
    if (!p?.start) return;
    if (!this.selection && at.x === p.at.x && at.y === p.at.y) return;
    this.extend(p.start, at);
    this.stopEdge();
    // at the upper or lower edge of the conversation: scroll on
    const by = p.start.area !== "text" ? 0 : at.y <= 0 ? 2 : at.y >= this.map.height && this.scroll ? -2 : 0;
    if (by) {
      this.edgeTimer = setInterval(() => {
        this.scrollBy(by);
        this.render();
        this.extend(p.start!, at);
      }, 60);
    }
  }

  private stopEdge() {
    if (this.edgeTimer) clearInterval(this.edgeTimer);
    this.edgeTimer = null;
  }

  /** Stretch the selection from where it began to the mouse; it stays in the area it began in. */
  private extend(start: Selection, at: Point) {
    if (start.area === "text") {
      const rows = this.map.rows;
      const y = Math.max(0, Math.min(at.y, this.map.height - 1));
      const spot = rows[y] ?? rows.find(Boolean);
      if (spot) this.selection = { ...start, b: { ...spot, col: at.y >= this.map.height ? this.map.width : rows[y] ? Math.min(at.x, this.map.width - 1) : 0 } };
    } else if (start.area === "input") this.selection = { ...start, b: this.inputOffset(at) };
    else this.selection = { ...start, b: { x: Math.max(start.left, Math.min(at.x, start.right)), y: Math.max(0, Math.min(at.y, this.rows - 1)) } };
    this.scheduleRender();
  }

  /** What is under the mouse, as an empty selection. */
  private hit(at: Point): Selection | null {
    const m = this.map;
    if (at.y < m.height && at.x < m.width && !this.menu && !this.transcript.empty) {
      const spot = m.rows[at.y];
      const a = { ...(spot ?? { line: 0, row: 0 }), col: spot ? at.x : 0 };
      return { area: "text", a, b: a };
    }
    if (at.y >= m.inputY && at.y < m.inputY + m.inputRows && at.x < m.width) {
      if (this.pendingAsk?.secret) return null;
      const a = this.inputOffset(at);
      return { area: "input", a, b: a };
    }
    const side = at.x >= m.width;
    return { area: "screen", a: at, b: at, left: side ? m.width + 1 : 0, right: (side ? this.cols : m.width) - 1 };
  }

  /** Position in the input text under the mouse. */
  private inputOffset(at: Point): number {
    const m = this.map;
    const { rows, starts } = this.inputLayout();
    const n = Math.max(0, Math.min(rows.length - 1, m.inputTop + at.y - m.inputY));
    if (at.y < m.inputY && n === 0) return 0;
    if (at.y >= m.inputY + m.inputRows) return this.input.length;
    return starts[n]! + indexAt(rows[n]!, Math.max(0, at.x - 4));
  }

  private inputWord(at: number, all: boolean): Selection | null {
    if (all) return this.input ? { area: "input", a: 0, b: this.input.length - 1 } : null;
    const isWord = (i: number) => /[^\s]/.test(this.input[i] ?? " ");
    if (!isWord(at)) return null;
    let [a, b] = [at, at];
    while (isWord(a - 1)) a--;
    while (isWord(b + 1)) b++;
    return { area: "input", a, b };
  }

  private inputRange(s: Extract<Selection, { area: "input" }>): [number, number] {
    const end = Math.max(s.a, s.b);
    return [Math.min(s.a, s.b), end + (this.input.slice(end).match(/^[\s\S]\ufe0f?/u)?.[0].length ?? 0)];
  }

  private selectedText(): string {
    const s = this.selection;
    if (!s) return "";
    if (s.area === "input") return this.expand(this.input.slice(...this.inputRange(s)));
    if (s.area === "text") {
      const [a, b] = order(s.a, s.b) <= 0 ? [s.a, s.b] : [s.b, s.a];
      return this.transcript.selected(a, b, this.map.width, this.accent);
    }
    const [a, b] = this.screenRange(s);
    const rows = this.prevFrame.slice(a.y, b.y + 1).map((r) => {
      const [main, side] = r.split("\0").map(stripAnsi) as [string, string];
      return padTo(main, this.map.width) + side;
    });
    return tidy(rows.map((r, i) => cut(r, i ? s.left : a.x, i === rows.length - 1 ? b.x : s.right)));
  }

  private screenRange(s: Extract<Selection, { area: "screen" }>): [Point, Point] {
    return s.a.y - s.b.y || s.a.x - s.b.x ? (s.a.y < s.b.y || (s.a.y === s.b.y && s.a.x < s.b.x) ? [s.a, s.b] : [s.b, s.a]) : [s.a, s.b];
  }

  /** one after the other: a triple click copies twice, and the last one has to win */
  private copying: Promise<void> = Promise.resolve();
  private copiedAt = 0;

  private copySelection() {
    const text = this.selectedText();
    const marked = this.selection;
    this.copying = this.copying.then(async () => {
      if (text.trim()) await this.copy(text);
      // done: the mark goes, unless the user is marking something else already
      if (this.selection === marked) this.selection = null;
      this.scheduleRender();
    });
  }

  private async copy(text: string) {
    const lines = text.split("\n").length;
    const ok = await toClipboard(text);
    this.copiedAt = Date.now();
    const note = (this.hint = !ok ? tr`Zwischenablage nicht verfügbar` : `${fg(theme.green)}${ESC}1m✓ ${lines > 1 ? tr`${lines} Zeilen kopiert` : tr`Kopiert`}${ESC}22m`);
    setTimeout(() => {
      if (this.hint === note) this.hint = "";
      this.scheduleRender();
    }, 2000).unref();
  }

  /** Mark the selected part of a row of the conversation. */
  private markSelected(row: string, spot: Spot | undefined): string {
    const s = this.selection;
    if (s?.area !== "text" || !spot) return row;
    const [a, b] = order(s.a, s.b) <= 0 ? [s.a, s.b] : [s.b, s.a];
    const at = (p: Spot) => spot.line - p.line || spot.row - p.row;
    if (at(a) < 0 || at(b) > 0) return row;
    const from = Math.max(this.transcript.margin(spot.line), at(a) === 0 ? a.col : 0);
    return invert(row, from, Math.min(displayWidth(stripAnsi(row).trimEnd()) - 1, at(b) === 0 ? b.col : Infinity));
  }

  private redraw() {
    this.prevFrame = [];
    this.scheduleRender();
  }

  /** Bell and, where the terminal supports it, a desktop notification – only when nobody is looking. */
  private notify(text: string, after: number) {
    if (loadPrefs().notify === false || this.focused === true) return;
    // terminals that do not report focus: only after a while without a key press
    if (this.focused === null && Date.now() - this.lastKeyAt < 10_000) return;
    if (after && Date.now() - this.busySince < after) return;
    process.stdout.write(`\x07\x1b]9;${stripAnsi(text).replace(/[\x00-\x1f]/g, " ")}\x07`);
  }

  private onKey(str: string | undefined, key: Key) {
    if (this.selection) {
      this.selection = this.press = null;
      this.stopEdge();
      this.scheduleRender();
    }
    // Ctrl+C right after marking is a habit from other programs: it must not abort or quit anything
    if (key.ctrl && key.name === "c" && Date.now() - this.copiedAt < 2000) {
      this.copiedAt = 0;
      return;
    }
    const pause = Date.now() - this.lastKeyAt;
    this.lastKeyAt = Date.now();
    if (this.pendingAsk && this.typingOn && !key.ctrl && key.name !== "escape") {
      if (pause < 700) {
        if (key.name === "backspace") this.saved = this.saved.slice(0, -1);
        else if (str && !key.meta && str >= " ") this.saved += str;
        return this.scheduleRender();
      }
      this.typingOn = false;
    }
    if (key.name === "paste-start") {
      this.pasting = true;
      this.pasted = "";
      return;
    }
    if (key.name === "paste-end") {
      this.pasting = false;
      if (this.search || this.pendingAsk?.kind === "input") return this.insert(this.pasted.trim().split("\n")[0]!);
      const picture = this.pendingAsk ? null : droppedImage(this.pasted);
      return this.insert(picture ? this.pictureToken(picture) : this.collapse(this.pasted));
    }
    if (this.pasting) {
      if (key.name === "return" || key.name === "enter") this.pasted += "\n";
      else if (key.name === "tab") this.pasted += "\t";
      else if (str && !key.ctrl) this.pasted += str.replace(/\r/g, "\n");
      return;
    }
    if (!(key.ctrl && (key.name === "c" || key.name === "d"))) this.quitArmed = 0;

    if (this.aside && !this.pendingAsk && !this.menu && !this.search) {
      if (key.name === "escape") return this.closeAside();
      if (key.name === "pageup" || key.name === "pagedown") {
        this.aside.scroll += key.name === "pageup" ? -4 : 4; // kept in range when drawn
        return this.scheduleRender();
      }
    }

    // global keys
    if (key.ctrl && key.name === "c") return this.ctrlC();
    if (key.ctrl && key.name === "d") {
      if (!this.input && !this.app.busy) this.quit();
      return;
    }
    if (key.ctrl && key.name === "l") {
      this.wipe = true;
      return this.render();
    }
    this.hint = "";
    if (key.ctrl && key.name === "g") return void this.openEditor();
    if (key.ctrl && key.name === "v") return void this.pasteImage();
    if (key.ctrl && key.name === "o") {
      this.transcript.expanded = !this.transcript.expanded;
      return this.scheduleRender();
    }
    if (key.ctrl && key.name === "f") return this.search ? this.endSearch() : this.startSearch();
    if (key.ctrl && (key.name === "p" || key.name === "n")) return this.jump(key.name === "p" ? -1 : 1);
    if (this.search && this.searchKey(key)) return;
    // questions kodo asks on its own behalf (setup, rewind) can be cancelled
    if (this.pendingAsk && !this.app.busy && key.name === "escape") return this.endAsk("");
    if (this.pendingAsk && (!this.input || this.pendingAsk.filter) && this.choices.length && ["up", "down", "tab", ...(this.input ? [] : ["left", "right"])].includes(key.name ?? "")) {
      const a = this.pendingAsk;
      const back = key.name === "up" || key.name === "left" || (key.name === "tab" && key.shift);
      const n = this.choices.length;
      a.selected = a.selected < 0 ? (back ? n - 1 : 0) : (a.selected + (back ? n - 1 : 1)) % n;
      return this.scheduleRender();
    }
    if (key.name === "pageup") return this.scrollBy(this.viewportHeight() - 2);
    if (key.name === "pagedown") return this.scrollBy(-(this.viewportHeight() - 2));
    if (key.shift && key.name === "up") return this.scrollBy(1);
    if (key.shift && key.name === "down") return this.scrollBy(-1);

    // menu navigation
    if (this.menu) {
      const m = this.menu;
      if (key.name === "up") {
        m.selected = (m.selected - 1 + m.items.length) % m.items.length;
        return this.scheduleRender();
      }
      if (key.name === "down") {
        m.selected = (m.selected + 1) % m.items.length;
        return this.scheduleRender();
      }
      if (key.name === "tab") return this.acceptMenu(false);
      if (key.name === "escape") {
        this.menuDismissedFor = this.input;
        this.menu = null;
        return this.scheduleRender();
      }
      if (key.name === "return") {
        const item = m.items[m.selected]!;
        if (this.input.slice(m.from) !== item.value || item.submit) return this.acceptMenu(true);
      }
    }

    switch (key.name) {
      case "return":
        return this.submit();
      case "enter": // Ctrl+J
        return this.insert("\n");
      case "escape":
        if (this.app.busy) this.abort();
        else if (this.scroll) this.scrollBy(-this.scroll);
        else if (!this.input && this.app.agent.turns.length && !this.processing) {
          // pressed quickly, both arrive as one key
          if (key.sequence === "\x1b\x1b" || Date.now() - this.lastEsc < 800) {
            this.lastEsc = 0;
            return void this.process("/rewind");
          }
          this.lastEsc = Date.now();
          this.hint = tr`Nochmal Esc: frühere Nachricht ändern`;
          this.scheduleRender();
        }
        return;
      case "tab":
        if (!this.input && !this.pendingAsk && !this.app.busy) this.app.toggleMode();
        return;
      case "backspace":
        if (key.meta || key.ctrl) return this.deleteWordBack();
        if (this.cursor > 0) {
          // a placeholder goes as a whole
          const token = [...this.pastes.keys(), ...this.app.pictures.keys()].find((k) => this.input.slice(0, this.cursor).endsWith(k));
          const prev = token?.length ?? prevCharLen(this.input, this.cursor);
          this.input = this.input.slice(0, this.cursor - prev) + this.input.slice(this.cursor);
          this.cursor -= prev;
        }
        return this.afterEdit();
      case "delete":
        if (this.cursor < this.input.length) {
          const next = nextCharLen(this.input, this.cursor);
          this.input = this.input.slice(0, this.cursor) + this.input.slice(this.cursor + next);
        }
        return this.afterEdit();
      case "left":
        if (key.meta) this.cursor = wordLeft(this.input, this.cursor);
        else if (this.cursor > 0) this.cursor -= prevCharLen(this.input, this.cursor);
        return this.scheduleRender();
      case "right":
        if (key.meta) this.cursor = wordRight(this.input, this.cursor);
        else if (this.cursor < this.input.length) this.cursor += nextCharLen(this.input, this.cursor);
        return this.scheduleRender();
      case "home":
        this.cursor = this.input.lastIndexOf("\n", this.cursor - 1) + 1;
        return this.scheduleRender();
      case "end":
        if (!this.input && this.scroll) return this.scrollBy(-this.scroll);
        this.cursor = lineEnd(this.input, this.cursor);
        return this.scheduleRender();
      case "up":
        return this.historyOrLine(-1);
      case "down":
        return this.historyOrLine(1);
    }
    if (key.ctrl) {
      switch (key.name) {
        case "a":
          this.cursor = this.input.lastIndexOf("\n", this.cursor - 1) + 1;
          return this.scheduleRender();
        case "e":
          this.cursor = lineEnd(this.input, this.cursor);
          return this.scheduleRender();
        case "u":
          this.input = this.input.slice(this.cursor);
          this.cursor = 0;
          return this.afterEdit();
        case "k":
          this.input = this.input.slice(0, this.cursor) + this.input.slice(lineEnd(this.input, this.cursor));
          return this.afterEdit();
        case "w":
          return this.deleteWordBack();
      }
      return;
    }
    if (str && !key.meta && str >= " ") this.insert(str);
  }

  // ---------------------------------------------------------------- search and jumping

  private startSearch() {
    if (this.pendingAsk || this.transcript.empty) return;
    this.saved = this.input;
    this.search = { hits: [], at: -1 };
    this.setInput("");
  }

  private endSearch(restore = true) {
    if (!this.search) return;
    this.search = null;
    this.setInput(this.saved);
    if (restore) this.saved = "";
  }

  /** Enter/↑ older, ↓ newer, Esc ends. Everything else edits the search text. */
  private searchKey(key: Key): boolean {
    const s = this.search!;
    if (key.name === "escape") return this.endSearch(), true;
    const older = key.name === "return" || key.name === "up";
    if (!older && key.name !== "down") return key.name === "tab";
    if (s.hits.length) {
      s.at = (s.at + (older ? s.hits.length - 1 : 1)) % s.hits.length;
      this.showHit();
    }
    return true;
  }

  private updateSearch() {
    const s = this.search!;
    s.hits = this.transcript.find(this.input);
    s.at = s.hits.length - 1;
    if (s.at >= 0) this.showHit();
  }

  private showHit() {
    const s = this.search!;
    const hit = s.hits[s.at]!;
    const row = this.transcript.reveal(hit, this.input, this.mainWidth, this.accent);
    this.scrollTo(hit.line, Math.floor(this.viewportHeight() / 3) - row);
  }

  /** Previous or next message the user wrote. */
  private jump(dir: -1 | 1) {
    const starts = this.transcript.messageStarts();
    const top = this.lastTotalRows - this.viewportHeight() - this.scroll;
    const rows = starts.map((i) => this.rowOf(i));
    const target = dir < 0 ? rows.findLastIndex((r) => r < top) : rows.findIndex((r) => r > top);
    if (target < 0) return dir > 0 ? this.scrollBy(-this.scroll) : undefined;
    this.scrollTo(starts[target]!, 0);
  }

  private rowOf(line: number): number {
    let row = 0;
    for (let i = 0; i < line; i++) row += this.transcript.rows(i, this.mainWidth, this.accent).length;
    return row;
  }

  /** Scroll so that a line appears `offset` rows below the top. */
  private scrollTo(line: number, offset: number) {
    const row = this.rowOf(line);
    let total = row;
    for (let i = line; i < this.transcript.lines.length; i++) total += this.transcript.rows(i, this.mainWidth, this.accent).length;
    this.lastTotalRows = total;
    this.scroll = Math.max(0, total - this.viewportHeight() - Math.max(0, row - offset));
    this.scheduleRender();
  }

  private ctrlC() {
    if (this.search) return this.endSearch();
    if (this.aside && !this.pendingAsk) return this.closeAside();
    if (this.pendingAsk && !this.app.busy) return this.endAsk("");
    if (this.app.busy) return this.abort();
    if (this.input) {
      this.history.unshift(this.input); // ↑ brings the draft back
      return this.setInput("");
    }
    this.quit();
  }

  /** With a conversation on screen, quitting takes a second key press. */
  private quit() {
    if (!this.app.agent.messages.length || Date.now() - this.quitArmed < 3000) return this.stop();
    this.quitArmed = Date.now();
    this.scheduleRender();
    setTimeout(() => this.scheduleRender(), 3050).unref();
  }

  /** Long pasted text is shown as "[Einfügung 1: 300 Zeilen]" and sent in full. */
  private collapse(text: string): string {
    const lines = text.replace(/\n$/, "").split("\n").length;
    if (lines <= 8 && text.length <= 1500) return text;
    const known = [...this.pastes].find(([, full]) => full === text);
    if (known) return known[0];
    const n = this.pastes.size + 1;
    const token = lines > 1 ? tr`[Einfügung ${n}: ${lines} Zeilen]` : tr`[Einfügung ${n}: ${text.length} Zeichen]`;
    this.pastes.set(token, text);
    return token;
  }

  private expand(text: string): string {
    return text.replace(/\[[^\[\]\n]{1,60}\]/g, (token) => this.pastes.get(token) ?? token);
  }

  private abort() {
    if (this.pendingAsk) this.endAsk("n");
    // messages that were waiting go back into the input box instead of getting lost
    if (this.queue.length) {
      const n = this.queue.length;
      this.setInput([...this.queue, this.input].filter((t) => t.trim()).join("\n\n"));
      this.transcript.section("plain");
      this.transcript.write(c.gray(tr`\n↶ ${n} wartende Nachricht(en) zurück im Eingabefeld\n`));
    }
    this.queue = [];
    this.app.abort();
    this.scheduleRender();
  }

  private insert(text: string) {
    this.input = this.input.slice(0, this.cursor) + text + this.input.slice(this.cursor);
    this.cursor += text.length;
    this.afterEdit();
  }

  private deleteWordBack() {
    const to = wordLeft(this.input, this.cursor);
    this.input = this.input.slice(0, to) + this.input.slice(this.cursor);
    this.cursor = to;
    this.afterEdit();
  }

  private setInput(text: string) {
    this.input = text;
    this.cursor = text.length;
    this.afterEdit();
  }

  private afterEdit() {
    this.histIdx = -1;
    const a = this.pendingAsk;
    // while filtering: the exact name if there is one, otherwise the first match
    if (a) a.selected = a.filter && this.input && this.choices.length ? Math.max(0, this.choices.findIndex((o) => o.key === this.input.trim())) : -1;
    if (this.search) this.updateSearch();
    this.updateMenu();
    this.scheduleRender();
  }

  private historyOrLine(dir: -1 | 1) {
    // inside multi-line input, move between lines first
    const lineStart = this.input.lastIndexOf("\n", this.cursor - 1) + 1;
    if (dir === -1 && lineStart > 0) {
      const col = this.cursor - lineStart;
      const prevStart = this.input.lastIndexOf("\n", lineStart - 2) + 1;
      this.cursor = Math.min(prevStart + col, lineStart - 1);
      return this.scheduleRender();
    }
    const end = lineEnd(this.input, this.cursor);
    if (dir === 1 && end < this.input.length) {
      const col = this.cursor - lineStart;
      this.cursor = Math.min(end + 1 + col, lineEnd(this.input, end + 1));
      return this.scheduleRender();
    }
    if (this.pendingAsk || this.search) return;
    const next = this.histIdx - dir; // up = older = higher index
    if (next < -1 || next >= this.history.length) return;
    if (this.histIdx === -1) this.draft = this.input;
    this.histIdx = next;
    this.input = next === -1 ? this.draft : this.history[next]!;
    this.cursor = this.input.length;
    this.menu = null;
    this.menuDismissedFor = this.input;
    this.scheduleRender();
  }

  private updateMenu() {
    if (this.pendingAsk || this.search || this.cursor !== this.input.length || this.input === this.menuDismissedFor) {
      this.menu = null;
      return;
    }
    this.menuDismissedFor = null;
    const res = this.app.suggestions(this.input);
    if (!res || !res.items.length) {
      this.menu = null;
      return;
    }
    const prev = this.menu?.items[this.menu.selected]?.value;
    const keep = res.items.findIndex((i) => i.value === prev);
    this.menu = { items: res.items, from: res.from, selected: keep >= 0 ? keep : 0 };
  }

  private acceptMenu(viaEnter: boolean) {
    const m = this.menu!;
    const item = m.items[m.selected]!;
    const trailing = item.submit || item.value.endsWith("/") ? "" : " ";
    this.menu = null;
    this.setInput(this.input.slice(0, m.from) + item.value + trailing);
    if (viaEnter && item.submit) this.submit();
  }

  private submit() {
    const text = this.input;
    if (this.pendingAsk) {
      const a = this.pendingAsk;
      const typed = text.trim();
      const choice = this.choices[a.selected];
      // Enter only counts after choosing or typing an answer
      if (!typed && !choice) return;
      const shown = a.secret ? "••••••••" : choice ? choice.text : (a.options.find((o) => o.key === typed)?.text ?? typed);
      this.transcript.write(c.gray(a.kind === "input" ? `${a.label}  ${shown}\n` : `  ↳ ${shown}\n`));
      return this.endAsk(choice ? choice.key : this.expand(text));
    }
    if (!text.trim()) return;
    this.history.unshift(text);
    this.setInput("");
    const question = text.match(/^\s*\/btw\s+(\S[\s\S]*)$/);
    if (question) return void this.askAside(this.expand(question[1]!.trim()));
    if (/^\s*\/(clear|new)\b/.test(text)) this.closeAside();
    this.scroll = 0;
    if (this.processing) {
      this.queue.push(text);
      return this.scheduleRender();
    }
    void this.process(text);
  }

  /** The next message for the model while it works. Commands wait until it is done. */
  private takeWaiting(): string | undefined {
    const text = this.queue[0];
    if (text === undefined || /^\s*[/!]/.test(text)) return undefined;
    this.queue.shift();
    this.app.agent.nextMark = this.transcript.end;
    this.echo(text);
    return this.expand(text);
  }

  /** Runs next to whatever the model is doing, so it has its own place on screen. */
  private async askAside(question: string) {
    this.aside?.ac.abort();
    const view = new Transcript();
    view.onChange = () => this.scheduleRender();
    const a: Aside = { question, view, flow: "", done: false, scroll: 0, ac: new AbortController() };
    this.aside = a;
    this.scheduleRender();
    const md = new MarkdownStream((s) => view.write(s), true, view);
    try {
      await this.app.aside(question, a.ac.signal, {
        flow: (r) => (a.flow = `↗ ${clean(r.target)} · ${shortEndpoint(r.endpoint)} · ${fmtBytes(r.totalBytes)}`),
        text: (d) => md.push(clean(d)),
      });
      md.flush();
    } catch (e) {
      md.flush();
      if (!a.ac.signal.aborted) view.write(errorText(e, this.app.agent.provider.describeError(e)).trim());
    }
    a.done = true;
    this.scheduleRender();
  }

  private closeAside() {
    this.aside?.ac.abort();
    this.aside = null;
    this.scheduleRender();
  }

  private asidePanel(): string[] {
    const a = this.aside;
    // the conversation keeps at least three rows
    const room = Math.min(Math.floor(this.rows / 2), this.rows - this.inputHeight() - this.choiceRows - 6);
    if (!a || room < 3) return [];
    const w = this.mainWidth - 4;
    const bar = (s: string) => `  ${bg(theme.panel)}${padTo(truncate(s, w), w)}${BG0}`;
    const all = a.view.lines.flatMap((_, i) => a.view.rows(i, w - 4, this.accent)).map((r) => r.trimEnd());
    while (all.length && !stripAnsi(all.at(-1)!)) all.pop();
    if (!all.length) all.push(a.done ? "–" : `${fg(theme.faint)}${tr`denkt nach`} …${FG0}`);
    const height = Math.min(room - 2, all.length);
    a.scroll = Math.max(0, Math.min(a.scroll, all.length - height));
    const more = all.length > height ? ` · PgUp/PgDn ${a.scroll + height}/${all.length}` : "";
    return [
      bar(` ${fg(theme.teal)}btw${FG0} ${ESC}1m${a.question.replace(/\s+/g, " ")}${ESC}22m`),
      ...all.slice(a.scroll, a.scroll + height).map((r) => bar(`  ${r}`)),
      bar(` ${fg(theme.faint)}${tr`Esc schließt`}${more}${a.flow ? ` · ${a.flow}` : ""}${FG0}`),
    ];
  }

  private async process(text: string) {
    this.processing = true;
    let next: string | undefined = text;
    while (next !== undefined && !this.stopped) {
      this.busySince = 0;
      this.app.agent.nextMark = this.transcript.end;
      this.echo(next);
      await this.app.handleInput(this.expand(next));
      next = this.queue.shift();
    }
    this.processing = false;
    if (this.busySince) this.notify(tr`kodo ist fertig`, 5000);
    this.busySince = 0;
    this.scheduleRender();
  }

  private echo(text: string) {
    const t = text.trim();
    const T = this.transcript;
    if (stripAnsi(T.lines[T.lines.length - 1]!) !== "") T.write("\n");
    if (t.startsWith("/")) {
      T.section("plain");
      T.write(`${fg(theme.faint)}❯${FG0} ${c.cyan(t)}\n`);
      return;
    }
    if (t.startsWith("!")) {
      T.section("plain");
      T.write(`${fg(theme.faint)}$${FG0} ${c.bold(t.slice(1).trim())}\n`);
      return;
    }
    T.section("user");
    T.write(`\n${t}\n\n`);
    T.section("plain");
  }

  private scrollBy(rows: number) {
    this.scroll = Math.max(0, Math.min(this.scroll + rows, Math.max(0, this.lastTotalRows - this.viewportHeight())));
    this.scheduleRender();
  }

  private updateSpinner() {
    if (this.app.busy && !this.busySince) this.busySince = Date.now();
    if (!this.app.busy && this.wasBusy) this.lastTook = Date.now() - this.busySince;
    this.wasBusy = this.app.busy;
    if (this.app.busy && !this.spinnerTimer) {
      this.spinnerTimer = setInterval(() => {
        this.spinner = (this.spinner + 1) % SPINNER.length;
        this.scheduleRender();
      }, 90);
    } else if (!this.app.busy && this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }
  }

  // ---------------------------------------------------------------- render

  private get cols() {
    return process.stdout.columns || 80;
  }

  private get rows() {
    return process.stdout.rows || 24;
  }

  private get sidebar() {
    return this.cols >= SIDEBAR_MIN_COLS;
  }

  /** width of the main column (transcript, input, status) */
  private get mainWidth() {
    return this.sidebar ? this.cols - SIDEBAR_WIDTH : this.cols;
  }

  private inputLayout() {
    const avail = Math.max(10, this.mainWidth - 6); // "│ › " … " │"
    const rows: string[] = [""];
    /** position in the text where each row starts */
    const starts = [0];
    let w = 0;
    let cursorRow = 0;
    let cursorCol = 0;
    let i = 0;
    const shown = this.pendingAsk?.secret ? "•".repeat(this.input.length) : this.input;
    for (const ch of shown) {
      if (i === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, w];
      i += ch.length;
      if (ch === "\n") {
        rows.push("");
        starts.push(i);
        w = 0;
        continue;
      }
      const cw = displayWidth(ch);
      if (w + cw > avail) {
        rows.push("");
        starts.push(i - ch.length);
        w = 0;
        if (i - ch.length === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, 0];
      }
      rows[rows.length - 1] += ch;
      w += cw;
    }
    if (this.cursor >= this.input.length) [cursorRow, cursorCol] = [rows.length - 1, w];
    if (cursorCol >= avail) {
      rows.push("");
      starts.push(this.input.length);
      [cursorRow, cursorCol] = [rows.length - 1, 0];
    }
    return { rows, starts, cursorRow, cursorCol, avail };
  }

  private inputHeight() {
    return Math.min(MAX_INPUT_ROWS, this.inputLayout().rows.length);
  }

  /** rows for the choices of an open question */
  private get choiceRows() {
    return Math.min(MAX_CHOICES, this.choices.length);
  }

  /** options of the open question that match what is typed */
  private get choices() {
    const a = this.pendingAsk;
    if (!a) return [];
    const q = a.filter ? this.input.trim().toLowerCase() : "";
    return q ? a.options.filter((o) => o.text.toLowerCase().includes(q)) : a.options;
  }

  /** Task list above the input box (in the sidebar when it is open). */
  private taskRows(width: number, max: number): string[] {
    const tasks = this.app.agent.tasks;
    if (!tasks.length) return [];
    const done = tasks.filter((t) => t.status === "done").length;
    const color: Record<Task["status"], number> = { pending: theme.faint, in_progress: theme.amber, done: theme.green };
    // keep the current task in view
    const at = Math.max(0, tasks.findIndex((t) => t.status === "in_progress"));
    const room = Math.max(1, max - 1);
    const from = Math.max(0, Math.min(at - 1, tasks.length - room));
    return [
      `${fg(theme.faint)}${tr`Aufgaben`} ${done}/${tasks.length}${FG0}`,
      ...tasks.slice(from, from + room).map((t) => {
        const text = truncate(t.title, width - 2);
        return `${fg(color[t.status])}${TASK_MARK[t.status]}${FG0} ${t.status === "in_progress" ? text : `${fg(theme.muted)}${text}${FG0}`}`;
      }),
    ];
  }

  private get taskPanel(): string[] {
    if (this.sidebar || this.pendingAsk) return [];
    if (this.rows < 18) {
      // short window: only the current task
      const { tasks } = this.app.agent;
      const now = tasks.find((t) => t.status === "in_progress");
      if (!now || this.rows < 10) return [];
      const count = `${tasks.filter((t) => t.status === "done").length}/${tasks.length}`;
      return [`  ${fg(theme.amber)}${TASK_MARK.in_progress}${FG0} ${truncate(now.title, this.mainWidth - 8 - count.length)} ${fg(theme.faint)}${count}${FG0}`];
    }
    return this.taskRows(this.mainWidth - 4, MAX_TASK_ROWS).map((r) => `  ${r}`);
  }

  /** what stands between conversation and input box */
  private get panels(): string[] {
    const aside = this.asidePanel();
    return aside.length ? aside : this.taskPanel;
  }

  /** transcript rows = screen minus input box (borders + rows) and status bar */
  private viewportHeight() {
    return Math.max(3, this.rows - this.inputHeight() - this.choiceRows - this.panels.length - 3);
  }

  private get accent() {
    return accent(this.app.agent.mode);
  }

  private scheduleRender() {
    if (this.renderTimer || this.stopped) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      this.render();
    }, 16);
  }

  private welcome(width: number, height: number): string[] {
    const agent = this.app.agent;
    const key = (k: string, label: string) => `${fg(accent(agent.mode))}${k.padEnd(4)}${FG0}${fg(theme.muted)}${label.padEnd(18)}${FG0}`;
    const target = [
      `${c.bold(agent.provider.label)} ${fg(theme.faint)}·${FG0} ${agent.opts.model}`,
      `${fg(theme.faint)}→ ${shortEndpoint(agent.provider.endpoint)}${FG0}`,
      activePolicy() ? tr`${fg(theme.green)}● Admin-Freigabeliste aktiv${FG0}` : tr`${fg(theme.faint)}○ keine Admin-Freigabeliste${FG0}`,
      `${fg(theme.faint)}${truncatePath(shortDir(this.app.root), Math.min(56, width - 4))}${FG0}`,
    ];
    const keys = [
      key("/", tr`Befehle`) + key("@", tr`Datei anhängen`),
      key("!", tr`Shell-Befehl`) + key("Tab", tr`Plan ↔ Build`),
      key("↑", tr`frühere Eingaben`) + key("Esc", tr`abbrechen`),
    ];
    const tip = tr`${fg(theme.faint)}Tipp: /init legt eine AGENTS.md für dieses Projekt an${FG0}`;
    const slogan = tr`${fg(theme.muted)}dein Coding-Agent im Terminal${FG0}`;
    // small windows get less
    const block = [
      [...logoLines(), "", slogan, "", ...target, "", ...keys, "", tip],
      [...logoLines(), "", ...target, "", ...keys],
      [...target, "", ...keys],
      target,
    ].find((b) => b.length <= height) ?? target.slice(0, height);
    const blockW = Math.max(...block.map((l) => displayWidth(l)));
    const left = " ".repeat(Math.max(0, Math.floor((width - blockW) / 2)));
    const lines = block.map((l) => (displayWidth(l) ? left + l : ""));
    const top = Math.max(0, Math.floor((height - lines.length) / 2));
    const outLines = Array<string>(top).fill("").concat(lines);
    while (outLines.length < height) outLines.push("");
    return outLines.slice(0, height);
  }

  private render() {
    if (this.stopped || this.away) return;
    const rows = this.rows;
    const mainW = this.mainWidth;
    const agent = this.app.agent;
    const acc = this.pendingAsk ? (this.pendingAsk.kind && this.pendingAsk.kind !== "approval" ? theme.teal : theme.coral) : this.search ? theme.teal : this.accent;
    const layout = this.inputLayout();
    const ih = Math.min(MAX_INPUT_ROWS, layout.rows.length);
    const vh = this.viewportHeight();
    const main: string[] = [];
    if (this.drawnTheme !== themeName()) {
      this.drawnTheme = themeName();
      this.prevFrame = [];
    }

    // ---- transcript (or welcome screen)
    let view: string[];
    let spots: (Spot | undefined)[] = [];
    if (this.transcript.empty) {
      view = this.welcome(mainW, vh);
      this.lastTotalRows = 0;
    } else {
      const T = this.transcript;
      const n = T.lines.length;
      let total = 0;
      for (let i = 0; i < n; i++) total += T.rows(i, mainW, this.accent).length;
      if (this.scroll > 0 && mainW !== this.anchor.width) {
        // everything wraps differently now: keep the same text at the bottom of the view
        this.scroll = 0;
        for (let i = this.anchor.line + 1; i < n; i++) this.scroll += T.rows(i, mainW, this.accent).length;
      } else if (this.scroll > 0 && total > this.lastTotalRows) this.scroll += total - this.lastTotalRows; // stay in place while reading
      this.lastTotalRows = total;
      this.scroll = Math.min(this.scroll, Math.max(0, total - vh));
      let bottom = n - 1;
      for (let below = 0; bottom > 0 && (below += T.rows(bottom, mainW, this.accent).length) <= this.scroll; ) bottom--;
      this.anchor = { line: bottom, width: mainW };
      const need = vh + this.scroll;
      const all: string[] = [];
      const where: (Spot | undefined)[] = [];
      for (let i = n - 1; i >= 0 && all.length < need; i--) {
        const own = T.rows(i, mainW, this.accent);
        all.unshift(...own);
        where.unshift(...own.map((_, row) => ({ line: i, row, col: 0 })));
      }
      const end = all.length - this.scroll;
      view = all.slice(Math.max(0, end - vh), end);
      spots = where.slice(Math.max(0, end - vh), end);
      while (view.length < vh) view.unshift(""), spots.unshift(undefined);
      if (this.selection?.area === "text") view = view.map((r, y) => this.markSelected(r, spots[y]));
      if (this.search && this.input) view = view.map((r) => markMatches(r, this.input));
    }

    // ---- "/" and "@" menu as a floating panel above the input box
    if (this.menu) {
      const m = this.menu;
      const visible = Math.min(MAX_MENU_ROWS, m.items.length, vh - 2);
      const start = Math.max(0, Math.min(m.selected - visible + 1, m.items.length - visible));
      const items = m.items.slice(start, start + visible);
      const panelW = Math.min(mainW - 4, 76);
      const labelW = Math.min(30, Math.max(...items.map((it) => displayWidth(it.label ?? it.value))) + 2);
      const panel = items.map((it, n) => {
        const sel = start + n === m.selected;
        const label = padTo(it.label ?? it.value, labelW);
        const marker = sel ? `${fg(acc)}›${FG0}` : " ";
        const body = sel ? `${ESC}1m${label}${ESC}22m${fg(theme.text)}${it.hint ?? ""}` : `${label}${fg(theme.muted)}${it.hint ?? ""}`;
        return "  " + bg(sel ? theme.panelHi : theme.panel) + padTo(truncate(` ${marker} ${body}`, panelW), panelW) + FG0 + BG0;
      });
      const counter = m.items.length > visible ? `${m.selected + 1}/${m.items.length} · ` : "";
      panel.push("  " + bg(theme.panel) + fg(theme.faint) + padTo(tr`   ${counter}↑↓ wählen · Tab/Enter übernehmen · Esc schließen`, panelW) + FG0 + BG0);
      view.splice(view.length - panel.length, panel.length, ...panel);
    }
    main.push(...view);
    const panel = this.panels;
    main.push(...panel);

    // ---- input box
    const border = (s: string) => `${fg(acc)}${s}${FG0}`;
    const kind = this.pendingAsk?.kind ?? "approval";
    const badgeText = this.pendingAsk ? (kind === "approval" ? tr` FREIGABE ` : kind === "question" ? tr` FRAGE ` : tr` EINGABE `) : this.search ? tr` SUCHE ` : agent.mode === "plan" ? " PLAN " : " BUILD ";
    const badge = `${bg(acc)}${fg(16)}${ESC}1m${badgeText}${ESC}22m${FG0}${BG0}`;
    let rightLabel = "";
    if (this.pendingAsk) rightLabel = `${fg(theme.coral)}${truncate(this.pendingAsk.label, Math.max(10, mainW - 24))}${FG0}`;
    else if (this.search) {
      const n = this.search.hits.length;
      rightLabel = `${fg(theme.teal)}${n ? tr`${this.search.at + 1} von ${n}` : this.input ? tr`keine Treffer` : tr`Text eingeben`} · ↑ ↓ · Esc${FG0}`;
    } else if (this.scroll) rightLabel = tr`${fg(theme.teal)}↑ ${this.scroll} Zeilen · Esc springt nach unten${FG0}`;
    else if (this.queue.length) rightLabel = tr`${fg(theme.teal)}${this.queue.length} Nachricht(en) warten${FG0}`;
    const labelRoom = mainW - 6 - displayWidth(badgeText);
    rightLabel = labelRoom < 6 ? "" : truncate(rightLabel, labelRoom);
    // "╭─" + badge + fill + [" label " + "─"] + "╮" = mainW
    const topFill = mainW - 3 - displayWidth(badgeText) - (rightLabel ? displayWidth(rightLabel) + 3 : 0);
    main.push(border("╭─") + badge + border("─".repeat(Math.max(0, topFill))) + (rightLabel ? ` ${rightLabel} ` + border("─") : "") + border("╮"));

    // choices of an open question; nothing is preselected
    const choices = this.choices;
    const firstChoice = Math.max(0, Math.min((this.pendingAsk?.selected ?? 0) - MAX_CHOICES + 1, choices.length - MAX_CHOICES));
    choices.slice(firstChoice, firstChoice + MAX_CHOICES).forEach((o, n) => {
      const i = firstChoice + n;
      const on = i === this.pendingAsk!.selected;
      const text = ` ${on ? "›" : " "} ${o.text}`;
      // long lists are not chosen by letter
      const keyHint = o.key.length > 2 ? "  " : `${o.key} `.padStart(2);
      const line = padTo(truncate(text, mainW - 4 - keyHint.length), mainW - 4 - keyHint.length) + keyHint;
      main.push(border("│") + " " + (on ? `${bg(theme.panelHi)}${ESC}1m${line}${ESC}22m${BG0}` : `${line.slice(0, line.length - keyHint.length)}${fg(theme.faint)}${keyHint}${FG0}`) + " " + border("│"));
    });

    const top = Math.max(0, Math.min(layout.cursorRow - ih + 1, layout.rows.length - ih));
    const prompt = this.pendingAsk ? `${fg(theme.coral)}? ${FG0}` : `${fg(acc)}› ${FG0}`;
    for (let r = 0; r < ih; r++) {
      const idx = top + r;
      let text = layout.rows[idx] ?? "";
      if (idx === 0 && !this.input) {
        text = this.pendingAsk
          ? choices.length
            ? tr`${fg(theme.faint)}↑ ↓ wählen und Enter · ${this.pendingAsk.other}${FG0}`
            : `${fg(theme.faint)}${this.pendingAsk.other}${FG0}`
          : this.search
            ? tr`${fg(theme.faint)}im Verlauf suchen …${FG0}`
          : `${fg(theme.faint)}${this.app.busy ? tr`eingreifen: kodo liest deine Nachricht nach dem laufenden Schritt` : tr`Nachricht an kodo …`}${FG0}`;
      }
      const s = this.selection;
      if (s?.area === "input" && this.input) {
        const col = (offset: number) => displayWidth((layout.rows[idx] ?? "").slice(0, Math.max(0, offset - layout.starts[idx]!)));
        const [from, to] = this.inputRange(s);
        text = invert(text, col(from), col(to) - 1);
      }
      main.push(border("│") + " " + (idx === 0 ? prompt : "  ") + padTo(truncate(text, layout.avail), layout.avail) + " " + border("│"));
    }
    // model and context are in the sidebar when it is open
    const model = this.sidebar ? "" : ` ${truncate(`${agent.provider.label} · ${agent.opts.model}`, Math.max(4, mainW - 12))} `;
    const hint = tr` ⏎ senden · ⌃J neue Zeile · / Befehle `;
    const showHint = !this.pendingAsk && !this.search && displayWidth(model) + displayWidth(hint) + 6 <= mainW;
    const botFill = mainW - 3 - displayWidth(model) - (showHint ? displayWidth(hint) : 0) - 1;
    main.push(
      border("╰─") + (showHint ? `${fg(theme.faint)}${hint}${FG0}` : "") + border("─".repeat(Math.max(0, botFill))) + `${fg(theme.muted)}${model}${FG0}` + border("─╯"),
    );

    // ---- status bar
    let left: string;
    const right = this.sidebar ? "" : this.contextGauge(10) + this.costLabel();
    const room = mainW - 3 - displayWidth(right);
    if (this.pendingAsk) left = kind === "approval" ? tr`${fg(theme.coral)}●${FG0} wartet auf deine Freigabe` : `${fg(theme.teal)}●${FG0} ${tr`wartet auf deine Antwort`}${this.app.busy ? "" : ` ${fg(theme.faint)}· ${tr`Esc bricht ab`}${FG0}`}`;
    else if (this.app.busy) {
      const time = this.busySince ? ` ${fg(theme.faint)}${duration(Date.now() - this.busySince)}${FG0}` : "";
      left = `${fg(acc)}${SPINNER[this.spinner]}${FG0} ${this.activityText || tr`arbeitet`}${time} ${fg(theme.faint)}· ${tr`Esc bricht ab`}${FG0}`;
    } else {
      const took = this.lastTook >= 1000 ? ` · ${duration(this.lastTook)}` : "";
      const keys = this.transcript.empty ? "" : tr` · ⌃O Details ${this.transcript.expanded ? tr`zu` : tr`auf`} · ⌃F suchen · ⌃P/⌃N Nachrichten`;
      left = [tr`● bereit${took}${keys}`, tr`● bereit${took}`].find((t) => displayWidth(t) <= room) ?? "●";
      left = `${fg(theme.faint)}${left}${FG0}`;
    }
    if (this.hint) left = `${fg(theme.teal)}${this.hint}${FG0}`;
    else if (agent.mode === "plan" && !this.app.busy && !this.pendingAsk && agent.messages.length) left = `${fg(theme.violet)}${tr`Plan passt? /go setzt ihn um`}${FG0}`;
    if (this.quitArmed && Date.now() - this.quitArmed < 3000) {
      left = `${fg(theme.amber)}${tr`Nochmal Strg+C beendet kodo`}${storage.sessions ? "" : tr` – die Unterhaltung wird nicht gespeichert`}${FG0}`;
    }
    left = truncate(left, Math.max(4, room));
    const space = mainW - 2 - displayWidth(left) - displayWidth(right);
    main.push(" " + left + " ".repeat(Math.max(1, space)) + right + " ");

    // ---- compose with sidebar
    // too little height for everything: the input box at the bottom stays
    const cut0 = Math.max(0, main.length - rows);
    main.splice(0, cut0);
    this.map = { height: Math.max(0, vh - cut0), width: mainW, rows: spots.slice(cut0), inputY: vh + panel.length + 1 + this.choiceRows - cut0, inputTop: top, inputRows: ih };
    const sidebar = this.sidebar ? this.sidebarLines(rows) : null;
    const base = baseCodes();
    // drawn in one go where the terminal supports it, so nothing flickers
    let buf = `${ESC}?2026h${ESC}?25l`;
    if (this.wipe) {
      this.wipe = false;
      this.prevFrame = [];
      buf += `${ESC}0m${base}${ESC}2J`;
    }

    // draw only rows that changed
    const frame: string[] = [];
    for (let r = 0; r < rows; r++) {
      let line = truncate(main[r] ?? "", mainW);
      let side = sidebar?.[r] ?? "";
      const s = this.selection;
      if (s?.area === "screen") {
        const [a, b] = this.screenRange(s);
        if (r >= a.y && r <= b.y) {
          const [from, to] = [r === a.y ? a.x : s.left, r === b.y ? b.x : s.right];
          if (s.left) side = invert(side, from - mainW, to - mainW);
          else line = invert(line, from, Math.min(to, displayWidth(stripAnsi(line).trimEnd()) - 1));
        }
      }
      frame.push(`${line}\0${side}`);
      if (this.prevFrame[r] === frame[r]) continue;
      const at = (col: number) => `${ESC}${r + 1};${col}H`;
      const clear = `${ESC}0m${base}${ESC}K`;
      // in a full row, erasing afterwards would take the last character with it
      const full = displayWidth(line) >= this.cols;
      buf += (full ? at(Math.max(1, this.cols - 8)) + clear : "") + `${at(1)}${base}${paint(line)}${full ? `${ESC}0m` : clear}`;
      // placed by column: characters the terminal draws wider or narrower cannot shift it
      if (side) buf += `${at(mainW + 1)}${base}${paint(side)}${ESC}0m`;
    }
    this.prevFrame = frame;
    const cursorY = Math.max(1, vh + panel.length + 2 + this.choiceRows + (layout.cursorRow - top) - cut0);
    const cursorX = 5 + layout.cursorCol;
    buf += `${ESC}${cursorY};${cursorX}H${ESC}?25h${ESC}?2026l`;
    process.stdout.write(buf);
  }

  /** e.g. "▰▰▰▱▱▱▱▱▱▱ 32 %  128k/400k" */
  private contextGauge(width: number): string {
    const agent = this.app.agent;
    const tokens = agent.contextTokens;
    const limit = agent.contextLimit;
    if (!tokens) return "";
    if (!limit) return tr`${fg(theme.muted)}Kontext ${fmtTokens(tokens)}${FG0}`;
    const pct = Math.min(100, Math.round((tokens / limit) * 100));
    const filled = Math.round((pct / 100) * width);
    const color = pct >= 85 ? theme.red : pct >= 60 ? theme.amber : theme.green;
    return `${fg(color)}${"▰".repeat(filled)}${fg(theme.faint)}${"▱".repeat(width - filled)}${FG0} ${pct} % ${fg(theme.faint)}${fmtTokens(tokens)}/${fmtTokens(limit)}${FG0}`;
  }

  private costLabel(): string {
    const usd = this.app.agent.costUsd();
    return !usd ? "" : `${fg(theme.faint)}  ·  $${usd.toFixed(usd < 1 ? 3 : 2)}${FG0}`;
  }

  /** Right-hand panel with session details (wide terminals only). */
  private sidebarLines(height: number): string[] {
    const agent = this.app.agent;
    const w = SIDEBAR_WIDTH - 4; // "│" + 2 spaces + text + 1 space = SIDEBAR_WIDTH
    const lines: string[] = [];
    const head = (t: string) => lines.push(`${fg(theme.faint)}${t}${FG0}`);
    const gap = () => lines.push("");

    lines.push(`${fg(theme.amber)}${ESC}1m◆ kodo${ESC}22m${FG0}`);
    gap();
    head(tr`SITZUNG`);
    const title = agent.session.title || tr`neue Sitzung`;
    for (const l of wrapAnsi(title.trim(), w).slice(0, 3)) lines.push(l);
    const userMsgs = agent.session.messages.filter(
      (m) => m.role === "user" && (typeof m.content === "string" || (m.content ?? []).some((b) => b.type === "text")),
    ).length;
    lines.push(`${fg(theme.faint)}${agent.session.id} · ${userMsgs} ${userMsgs === 1 ? tr`Nachricht` : tr`Nachrichten`}${FG0}`);
    gap();
    const tasks = this.taskRows(w, 9);
    if (tasks.length) {
      head(tr`AUFGABEN`);
      lines.push(...tasks.slice(1));
      gap();
    }
    head(tr`MODELL`);
    lines.push(truncate(agent.provider.label, w));
    lines.push(`${fg(theme.muted)}${truncate(agent.opts.model, w - 12)}${fg(theme.faint)} · ${agent.opts.effort}${FG0}`);
    lines.push(`${fg(theme.faint)}→ ${truncate(shortEndpoint(agent.provider.endpoint), w - 2)}${FG0}`);
    gap();
    head(tr`MODUS`);
    lines.push(
      agent.mode === "plan"
        ? `${fg(theme.violet)}● plan${FG0} ${fg(theme.faint)}${tr`nur lesen`}${FG0}`
        : tr`${fg(theme.amber)}● build${FG0} ${fg(theme.faint)}ändern & ausführen${FG0}`,
    );
    gap();
    head(tr`DATENSCHUTZ`);
    lines.push(activePolicy() ? tr`${fg(theme.green)}●${FG0} Freigabeliste aktiv` : tr`${fg(theme.faint)}○ keine Freigabeliste${FG0}`);
    lines.push(
      tr`${fg(theme.faint)}speichern: ${storage.sessions ? tr`${fg(theme.amber)}Sitzungen${fg(theme.faint)}` : tr`nichts`} · ${this.app.agent.flows.length} Anfragen${FG0}`,
    );
    gap();
    head(tr`KONTEXT`);
    lines.push(this.contextGauge(16) || tr`${fg(theme.faint)}noch nicht gemessen${FG0}`);
    gap();
    head(tr`VERBRAUCH`);
    const u = agent.usage;
    lines.push(`${fmtTokens(u.input + u.cacheRead + u.cacheWrite)} in ${fg(theme.faint)}·${FG0} ${fmtTokens(u.output)} out`);
    const usd = agent.costUsd();
    if (usd !== null) lines.push(`${fg(theme.muted)}≈ $${usd.toFixed(4)}${FG0}`);
    gap();
    const changed = agent.changedFiles();
    head(tr`GEÄNDERT${changed.length ? ` (${changed.length})` : ""}`);
    if (!changed.length) lines.push(tr`${fg(theme.faint)}noch keine Dateien${FG0}`);
    const room = Math.max(1, height - lines.length - 3);
    for (const f of changed.slice(0, room)) {
      lines.push(`${f.created ? `${fg(theme.green)}+` : `${fg(theme.amber)}~`}${FG0} ${truncatePath(f.path, w - 2)}`);
    }
    if (changed.length > room) lines.push(tr`${fg(theme.faint)}… ${changed.length - room} weitere${FG0}`);

    while (lines.length < height - 1) lines.push("");
    lines.splice(height - 1);
    lines.push(`${fg(theme.faint)}${truncatePath(shortDir(this.app.root), w)}${FG0}`);
    return lines.map((l) => `${bg(234)}${fg(theme.faint)}│${FG0}  ${padTo(truncate(l, w), w)} ${BG0}`);
  }
}

// ------------------------------------------------------------------ helpers

/** "8 s", "2 min 05 s" */
function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

function shortDir(dir: string): string {
  const home = os.homedir();
  return dir.startsWith(home) ? "~" + dir.slice(home.length) : dir;
}

function restoreTerminal() {
  process.stdout.write(`${ESC}?1004l${ESC}?1002l${ESC}?1006l${ESC}?2004l${ESC}0m${ESC}?25h${ESC}?7h${ESC}?1049l`);
}

function prevCharLen(s: string, i: number) {
  const code = s.charCodeAt(i - 1);
  return code >= 0xdc00 && code <= 0xdfff && i >= 2 ? 2 : 1;
}

function nextCharLen(s: string, i: number) {
  const code = s.charCodeAt(i);
  return code >= 0xd800 && code <= 0xdbff ? 2 : 1;
}

function lineEnd(s: string, i: number) {
  const n = s.indexOf("\n", i);
  return n === -1 ? s.length : n;
}

function wordLeft(s: string, i: number) {
  let j = i;
  while (j > 0 && /\s/.test(s[j - 1]!)) j--;
  while (j > 0 && !/\s/.test(s[j - 1]!)) j--;
  return j;
}

function wordRight(s: string, i: number) {
  let j = i;
  while (j < s.length && /\s/.test(s[j]!)) j++;
  while (j < s.length && !/\s/.test(s[j]!)) j++;
  return j;
}
