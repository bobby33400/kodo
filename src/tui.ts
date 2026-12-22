/**
 * Full-screen terminal UI (like opencode): header, scrollable transcript,
 * input box with "/" and "@" menu, and a status bar. No dependencies: it uses
 * the terminal's alternate screen and redraws only rows that changed.
 */
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import os from "node:os";
import type { App } from "./app.ts";
import { setSink, logoLines, accent, theme, c, type Sink, type Section } from "./ui.ts";
import { displayWidth, stripAnsi } from "./markdown.ts";
import type { Suggestion } from "./menu.ts";
import { fmtTokens, type AskInfo } from "./agent.ts";
import { shortEndpoint } from "./dataflow.ts";
import { activePolicy } from "./policy.ts";
import { storage } from "./session.ts";

type Key = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string };

const ESC = "\x1b[";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_INPUT_ROWS = 6;
const MAX_MENU_ROWS = 8;
const SIDEBAR_MIN_COLS = 120;
const SIDEBAR_WIDTH = 34;
const fg = (n: number) => `${ESC}38;5;${n}m`;
const bg = (n: number) => `${ESC}48;5;${n}m`;
const FG0 = `${ESC}39m`;
const BG0 = `${ESC}49m`;

// ------------------------------------------------------------------ transcript

/** Logical lines of output (with colors), each tagged with the kind of block it belongs to. */
class Transcript implements Sink {
  lines: string[] = [""];
  kinds: Section[] = ["plain"];
  private kind: Section = "plain";
  private sgr = ""; // active color codes at the end of the text, carried to the next line
  onChange: () => void = () => {};
  onActivity: (text: string) => void = () => {};

  get empty() {
    return this.lines.length === 1 && this.lines[0] === "";
  }

  write(s: string) {
    // only colors are meaningful here; drop cursor movement and carriage returns
    s = s.replace(/\r\n/g, "\n").replace(/\x1b\[[0-9;]*[ABCDEFGHJKSTf]/g, "").replace(/\x1b[78]/g, "").replace(/\r/g, "");
    const parts = s.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) {
        this.lines.push(this.sgr);
        this.kinds.push(this.kind);
      }
      this.lines[this.lines.length - 1] += part;
      this.sgr = updateSgr(this.sgr, part);
    });
    this.onChange();
  }

  replaceTail(n: number, text: string) {
    const keep = Math.max(0, this.lines.length - n);
    this.lines.splice(keep);
    this.kinds.splice(keep);
    this.lines.push("");
    this.kinds.push(this.kind);
    this.sgr = "";
    this.write(text);
  }

  section(kind: Section) {
    this.kind = kind;
    // an empty current line already belongs to the new block
    if (stripAnsi(this.lines[this.lines.length - 1]!) === "") this.kinds[this.kinds.length - 1] = kind;
  }

  activity(text: string) {
    this.onActivity(text);
  }
}

/**
 * Track which colors/styles are active after `text`, starting from `state`
 * (both as minimal escape sequences). Handles resets of single attributes
 * (22, 23, 39, 49 …), so the carried state never grows.
 */
function updateSgr(state: string, text: string): string {
  if (!text.includes("\x1b[")) return state;
  const st = { fg: "", bg: "", bold: false, dim: false, italic: false, underline: false, strike: false, inverse: false };
  const apply = (params: string) => {
    const p = params === "" ? [0] : params.split(";").map(Number);
    for (let i = 0; i < p.length; i++) {
      const n = p[i]!;
      if (n === 0) Object.assign(st, { fg: "", bg: "", bold: false, dim: false, italic: false, underline: false, strike: false, inverse: false });
      else if (n === 1) st.bold = true;
      else if (n === 2) st.dim = true;
      else if (n === 3) st.italic = true;
      else if (n === 4) st.underline = true;
      else if (n === 7) st.inverse = true;
      else if (n === 9) st.strike = true;
      else if (n === 22) st.bold = st.dim = false;
      else if (n === 23) st.italic = false;
      else if (n === 24) st.underline = false;
      else if (n === 27) st.inverse = false;
      else if (n === 29) st.strike = false;
      else if (n === 39) st.fg = "";
      else if (n === 49) st.bg = "";
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) st.fg = String(n);
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) st.bg = String(n);
      else if ((n === 38 || n === 48) && p[i + 1] === 5) {
        const v = `${n};5;${p[i + 2]}`;
        if (n === 38) st.fg = v;
        else st.bg = v;
        i += 2;
      } else if ((n === 38 || n === 48) && p[i + 1] === 2) {
        const v = `${n};2;${p[i + 2]};${p[i + 3]};${p[i + 4]}`;
        if (n === 38) st.fg = v;
        else st.bg = v;
        i += 4;
      }
    }
  };
  for (const m of (state + text).matchAll(/\x1b\[([0-9;]*)m/g)) apply(m[1]!);
  const codes: string[] = [];
  if (st.bold) codes.push("1");
  if (st.dim) codes.push("2");
  if (st.italic) codes.push("3");
  if (st.underline) codes.push("4");
  if (st.inverse) codes.push("7");
  if (st.strike) codes.push("9");
  if (st.fg) codes.push(st.fg);
  if (st.bg) codes.push(st.bg);
  return codes.length ? `\x1b[${codes.join(";")}m` : "";
}

/** Wrap a line with color codes to the given width; colors continue on the next row. */
function wrapAnsi(line: string, width: number): string[] {
  if (width <= 0) return [line];
  const rows: string[] = [];
  let row = "";
  let w = 0;
  let sgr = "";
  const re = /\x1b\[[0-9;]*m|[\s\S]/gu;
  for (const m of line.matchAll(re)) {
    const tok = m[0];
    if (tok.startsWith("\x1b[")) {
      row += tok;
      sgr = updateSgr(sgr, tok);
      continue;
    }
    const cw = displayWidth(tok);
    if (w + cw > width) {
      rows.push(row);
      row = sgr;
      w = 0;
    }
    row += tok;
    w += cw;
  }
  rows.push(row);
  return rows;
}

// ------------------------------------------------------------------ the UI

export class Tui {
  private app: App;
  private transcript = new Transcript();
  private wrapCache = new Map<string, string[]>();
  private wrapWidth = 0;

  private input = "";
  private cursor = 0;
  private history: string[];
  private histIdx = -1;
  private draft = "";

  private scroll = 0; // rows scrolled up from the bottom
  private lastTotalRows = 0;

  private menu: { items: Suggestion[]; from: number; selected: number } | null = null;
  private menuDismissedFor: string | null = null;

  private pendingAsk: { label: string; hint: string; resolve: (answer: string) => void } | null = null;
  /** input set aside while a question is open */
  private saved = "";
  /** the user was in the middle of typing when the question appeared */
  private typingOn = false;
  private lastKeyAt = 0;
  private queue: string[] = [];
  private processing = false;

  private activityText = "";
  private pasting = false;
  private spinner = 0;
  private spinnerTimer: NodeJS.Timeout | null = null;
  private prevFrame: string[] = [];
  private renderTimer: NodeJS.Timeout | null = null;
  private mouse = process.env.KODO_MOUSE !== "0";
  private done!: () => void;
  private stopped = false;
  private keyStream = new PassThrough();
  private onData = (d: Buffer) => this.handleData(d);
  private onResize = () => {
    this.prevFrame = [];
    this.wrapCache.clear();
    this.render();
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

    const stdout = process.stdout;
    stdout.write(`${ESC}?1049h${ESC}2J${ESC}?2004h` + (this.mouse ? `${ESC}?1000h${ESC}?1006h` : ""));
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", this.onData);
    emitKeypressEvents(this.keyStream);
    this.keyStream.on("keypress", (str: string | undefined, key: Key) => this.onKey(str, key ?? {}));
    stdout.on("resize", this.onResize);
    process.on("exit", restoreTerminal);

    this.render();
    return new Promise((resolve) => (this.done = resolve));
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    if (this.renderTimer) clearTimeout(this.renderTimer);
    process.stdin.off("data", this.onData);
    process.stdout.off("resize", this.onResize);
    process.off("exit", restoreTerminal);
    restoreTerminal();
    process.stdin.setRawMode(false);
    process.stdin.pause();
    setSink({ write: (s) => void process.stdout.write(s) });
    this.done();
  }

  /**
   * Permission question from the agent, answered in the input box. Whatever the
   * user was typing is set aside and comes back afterwards; keys from a sentence
   * still being typed go there too, so they can never answer the question.
   */
  private ask(info: AskInfo): Promise<string> {
    return new Promise((resolve) => {
      this.pendingAsk = { label: info.label, hint: info.hint, resolve };
      this.saved = this.input;
      this.typingOn = Date.now() - this.lastKeyAt < 1200;
      this.setInput("");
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

  /** Mouse wheel arrives as SGR mouse sequences; everything else goes to the key parser. */
  private handleData(d: Buffer) {
    const s = d.toString("utf8");
    const rest = s.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_m, b) => {
      const button = Number(b);
      if (button === 64) this.scrollBy(3);
      if (button === 65) this.scrollBy(-3);
      return "";
    });
    if (rest) this.keyStream.write(rest);
  }

  private onKey(str: string | undefined, key: Key) {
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
    if (key.name === "paste-start") return void (this.pasting = true);
    if (key.name === "paste-end") {
      this.pasting = false;
      return this.afterEdit();
    }
    if (this.pasting) {
      if (key.name === "return" || key.name === "enter") this.insert("\n");
      else if (str && !key.ctrl) this.insert(str.replace(/\r/g, "\n"));
      return; // menu and render update after paste-end
    }

    // global keys
    if (key.ctrl && key.name === "c") return this.ctrlC();
    if (key.ctrl && key.name === "d") {
      if (!this.input && !this.app.busy) this.stop();
      return;
    }
    if (key.ctrl && key.name === "l") {
      this.prevFrame = [];
      return this.render();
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
        return;
      case "tab":
        if (!this.input && !this.pendingAsk && !this.app.busy) this.app.toggleMode();
        return;
      case "backspace":
        if (key.meta || key.ctrl) return this.deleteWordBack();
        if (this.cursor > 0) {
          const prev = prevCharLen(this.input, this.cursor);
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

  private ctrlC() {
    if (this.app.busy || this.pendingAsk) return this.abort();
    if (this.input) return this.setInput("");
    this.stop();
  }

  private abort() {
    if (this.pendingAsk) this.endAsk("n");
    this.queue = [];
    this.app.abort();
    this.scheduleRender();
  }

  private insert(text: string) {
    this.input = this.input.slice(0, this.cursor) + text + this.input.slice(this.cursor);
    this.cursor += text.length;
    if (!this.pasting) this.afterEdit();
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
    if (this.pendingAsk) return;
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
    if (this.pendingAsk || this.cursor !== this.input.length || this.input === this.menuDismissedFor) {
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
      if (!text.trim()) return; // Enter alone never approves
      this.transcript.write(c.gray(`  ↳ ${text.trim()}\n`));
      return this.endAsk(text);
    }
    if (!text.trim()) return;
    this.history.unshift(text);
    this.setInput("");
    this.scroll = 0;
    if (this.processing) {
      this.queue.push(text);
      return this.scheduleRender();
    }
    void this.process(text);
  }

  private async process(text: string) {
    this.processing = true;
    let next: string | undefined = text;
    while (next !== undefined && !this.stopped) {
      this.echo(next);
      await this.app.handleInput(next);
      next = this.queue.shift();
    }
    this.processing = false;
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
    let w = 0;
    let cursorRow = 0;
    let cursorCol = 0;
    let i = 0;
    for (const ch of this.input) {
      if (i === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, w];
      i += ch.length;
      if (ch === "\n") {
        rows.push("");
        w = 0;
        continue;
      }
      const cw = displayWidth(ch);
      if (w + cw > avail) {
        rows.push("");
        w = 0;
        if (i - ch.length === this.cursor) [cursorRow, cursorCol] = [rows.length - 1, 0];
      }
      rows[rows.length - 1] += ch;
      w += cw;
    }
    if (this.cursor >= this.input.length) [cursorRow, cursorCol] = [rows.length - 1, w];
    if (cursorCol >= avail) {
      rows.push("");
      [cursorRow, cursorCol] = [rows.length - 1, 0];
    }
    return { rows, cursorRow, cursorCol, avail };
  }

  private inputHeight() {
    return Math.min(MAX_INPUT_ROWS, this.inputLayout().rows.length);
  }

  /** transcript rows = screen minus input box (borders + rows) and status bar */
  private viewportHeight() {
    return Math.max(3, this.rows - this.inputHeight() - 3);
  }

  /** Wrap a transcript line and decorate it according to its block kind. */
  private wrapped(line: string, kind: Section, width: number): string[] {
    if (width !== this.wrapWidth || this.wrapCache.size > 20_000) {
      this.wrapCache.clear();
      this.wrapWidth = width;
    }
    const key = kind + "\u0000" + line;
    let rows = this.wrapCache.get(key);
    if (!rows) {
      rows = decorate(line, kind, width, accent(this.app.agent.mode));
      this.wrapCache.set(key, rows);
    }
    return rows;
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
    const block = [
      ...logoLines(),
      "",
      `${fg(theme.muted)}dein Coding-Agent im Terminal${FG0}`,
      "",
      `${c.bold(agent.provider.label)} ${fg(theme.faint)}·${FG0} ${agent.opts.model}`,
      `${fg(theme.faint)}→ ${shortEndpoint(agent.provider.endpoint)}${FG0}`,
      activePolicy() ? `${fg(theme.green)}● Admin-Freigabeliste aktiv${FG0}` : `${fg(theme.faint)}○ keine Admin-Freigabeliste${FG0}`,
      `${fg(theme.faint)}${shortDir(this.app.root)}${FG0}`,
      "",
      key("/", "Befehle") + key("@", "Datei anhängen"),
      key("!", "Shell-Befehl") + key("Tab", "Plan ↔ Build"),
      key("↑", "frühere Eingaben") + key("Esc", "abbrechen"),
      "",
      `${fg(theme.faint)}Tipp: /init legt eine AGENTS.md für dieses Projekt an${FG0}`,
    ];
    const blockW = Math.max(...block.map((l) => displayWidth(l)));
    const left = " ".repeat(Math.max(0, Math.floor((width - blockW) / 2)));
    const lines = block.map((l) => (displayWidth(l) ? left + l : ""));
    const top = Math.max(0, Math.floor((height - lines.length) / 2));
    const outLines = Array<string>(top).fill("").concat(lines);
    while (outLines.length < height) outLines.push("");
    return outLines.slice(0, height);
  }

  private render() {
    if (this.stopped) return;
    const rows = this.rows;
    const mainW = this.mainWidth;
    const agent = this.app.agent;
    const acc = this.pendingAsk ? theme.coral : accent(agent.mode);
    const layout = this.inputLayout();
    const ih = Math.min(MAX_INPUT_ROWS, layout.rows.length);
    const vh = Math.max(3, rows - ih - 3);
    const main: string[] = [];

    // ---- transcript (or welcome screen)
    let view: string[];
    if (this.transcript.empty) {
      view = this.welcome(mainW, vh);
      this.lastTotalRows = 0;
    } else {
      const { lines, kinds } = this.transcript;
      let total = 0;
      for (let i = 0; i < lines.length; i++) total += this.wrapped(lines[i]!, kinds[i]!, mainW).length;
      if (this.scroll > 0 && total > this.lastTotalRows) this.scroll += total - this.lastTotalRows; // stay in place while reading
      this.lastTotalRows = total;
      this.scroll = Math.min(this.scroll, Math.max(0, total - vh));
      const need = vh + this.scroll;
      const all: string[] = [];
      for (let i = lines.length - 1; i >= 0 && all.length < need; i--) all.unshift(...this.wrapped(lines[i]!, kinds[i]!, mainW));
      const end = all.length - this.scroll;
      view = all.slice(Math.max(0, end - vh), end);
      while (view.length < vh) view.unshift("");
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
      panel.push("  " + bg(theme.panel) + fg(theme.faint) + padTo(`   ${counter}↑↓ wählen · Tab/Enter übernehmen · Esc schließen`, panelW) + FG0 + BG0);
      view.splice(view.length - panel.length, panel.length, ...panel);
    }
    main.push(...view);

    // ---- input box
    const border = (s: string) => `${fg(acc)}${s}${FG0}`;
    const badgeText = this.pendingAsk ? " FREIGABE " : agent.mode === "plan" ? " PLAN " : " BUILD ";
    const badge = `${bg(acc)}${fg(16)}${ESC}1m${badgeText}${ESC}22m${FG0}${BG0}`;
    let rightLabel = "";
    if (this.pendingAsk) rightLabel = `${fg(theme.coral)}${truncate(this.pendingAsk.label, Math.max(10, mainW - 24))}${FG0}`;
    else if (this.scroll) rightLabel = `${fg(theme.teal)}↑ ${this.scroll} Zeilen · Esc springt nach unten${FG0}`;
    else if (this.queue.length) rightLabel = `${fg(theme.teal)}${this.queue.length} Nachricht(en) warten${FG0}`;
    // "╭─" + badge + fill + [" label " + "─"] + "╮" = mainW
    const topFill = mainW - 3 - displayWidth(badgeText) - (rightLabel ? displayWidth(rightLabel) + 3 : 0);
    main.push(border("╭─") + badge + border("─".repeat(Math.max(0, topFill))) + (rightLabel ? ` ${rightLabel} ` + border("─") : "") + border("╮"));

    const top = Math.max(0, Math.min(layout.cursorRow - ih + 1, layout.rows.length - ih));
    const prompt = this.pendingAsk ? `${fg(theme.coral)}? ${FG0}` : `${fg(acc)}› ${FG0}`;
    for (let r = 0; r < ih; r++) {
      const idx = top + r;
      let text = layout.rows[idx] ?? "";
      if (idx === 0 && !this.input) {
        text = this.pendingAsk
          ? `${fg(theme.faint)}${this.pendingAsk.hint}, dann Enter${FG0}`
          : `${fg(theme.faint)}${this.app.busy ? "nächste Nachricht tippen – wird nach der Antwort gesendet" : "Nachricht an kodo …"}${FG0}`;
      }
      main.push(border("│") + " " + (idx === 0 ? prompt : "  ") + padTo(truncate(text, layout.avail), layout.avail) + " " + border("│"));
    }
    const model = ` ${agent.provider.label} · ${agent.opts.model} `;
    const hint = ` ⏎ senden · ⌃J neue Zeile · / Befehle `;
    const showHint = displayWidth(model) + displayWidth(hint) + 6 <= mainW;
    const botFill = mainW - 3 - displayWidth(model) - (showHint ? displayWidth(hint) : 0) - 1;
    main.push(
      border("╰─") + (showHint ? `${fg(theme.faint)}${hint}${FG0}` : "") + border("─".repeat(Math.max(0, botFill))) + `${fg(theme.muted)}${model}${FG0}` + border("─╯"),
    );

    // ---- status bar
    let left: string;
    if (this.pendingAsk) left = `${fg(theme.coral)}●${FG0} wartet auf deine Freigabe`;
    else if (this.app.busy) left = `${fg(acc)}${SPINNER[this.spinner]}${FG0} ${this.activityText || "arbeitet"} ${fg(theme.faint)}· Esc bricht ab${FG0}`;
    else left = `${fg(theme.faint)}● bereit${FG0}`;
    const right = this.contextGauge(10) + this.costLabel();
    const space = mainW - 2 - displayWidth(left) - displayWidth(right);
    main.push(" " + left + " ".repeat(Math.max(1, space)) + right + " ");

    // ---- compose with sidebar
    const sidebar = this.sidebar ? this.sidebarLines(rows) : null;
    const frame = main.map((line, r) => (sidebar ? padTo(truncate(line, mainW), mainW) + `${ESC}0m` + sidebar[r] : line));

    // draw only rows that changed
    let buf = `${ESC}?25l`;
    for (let r = 0; r < rows; r++) {
      const line = frame[r] ?? "";
      if (this.prevFrame[r] !== line) buf += `${ESC}${r + 1};1H${line}${ESC}0m${ESC}K`;
    }
    this.prevFrame = frame;
    const cursorY = vh + 2 + (layout.cursorRow - top);
    const cursorX = 5 + layout.cursorCol;
    buf += `${ESC}${cursorY};${cursorX}H${ESC}?25h`;
    process.stdout.write(buf);
  }

  /** e.g. "▰▰▰▱▱▱▱▱▱▱ 32 %  128k/400k" */
  private contextGauge(width: number): string {
    const agent = this.app.agent;
    const tokens = agent.contextTokens;
    const limit = agent.contextLimit;
    if (!tokens) return "";
    if (!limit) return `${fg(theme.muted)}Kontext ${fmtTokens(tokens)}${FG0}`;
    const pct = Math.min(100, Math.round((tokens / limit) * 100));
    const filled = Math.round((pct / 100) * width);
    const color = pct >= 85 ? theme.red : pct >= 60 ? theme.amber : theme.green;
    return `${fg(color)}${"▰".repeat(filled)}${fg(theme.faint)}${"▱".repeat(width - filled)}${FG0} ${pct} % ${fg(theme.faint)}${fmtTokens(tokens)}/${fmtTokens(limit)}${FG0}`;
  }

  private costLabel(): string {
    const usd = this.app.agent.costUsd();
    return usd === null ? "" : `${fg(theme.faint)}  ·  $${usd.toFixed(usd < 1 ? 3 : 2)}${FG0}`;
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
    head("SITZUNG");
    const title = agent.session.title || "neue Sitzung";
    for (const l of wrapPlain(title, w).slice(0, 3)) lines.push(l);
    const userMsgs = agent.session.messages.filter(
      (m) => m.role === "user" && (typeof m.content === "string" || (m.content ?? []).some((b) => b.type === "text")),
    ).length;
    lines.push(`${fg(theme.faint)}${agent.session.id} · ${userMsgs} Nachricht${userMsgs === 1 ? "" : "en"}${FG0}`);
    gap();
    head("MODELL");
    lines.push(truncate(agent.provider.label, w));
    lines.push(`${fg(theme.muted)}${truncate(agent.opts.model, w - 12)}${fg(theme.faint)} · ${agent.opts.effort}${FG0}`);
    lines.push(`${fg(theme.faint)}→ ${truncate(shortEndpoint(agent.provider.endpoint), w - 2)}${FG0}`);
    gap();
    head("MODUS");
    lines.push(
      agent.mode === "plan"
        ? `${fg(theme.violet)}● plan${FG0} ${fg(theme.faint)}nur lesen${FG0}`
        : `${fg(theme.amber)}● build${FG0} ${fg(theme.faint)}ändern & ausführen${FG0}`,
    );
    gap();
    head("DATENSCHUTZ");
    lines.push(activePolicy() ? `${fg(theme.green)}●${FG0} Freigabeliste aktiv` : `${fg(theme.faint)}○ keine Freigabeliste${FG0}`);
    lines.push(
      `${fg(theme.faint)}speichern: ${storage.sessions ? `${fg(theme.amber)}Sitzungen${fg(theme.faint)}` : "nichts"} · ${this.app.agent.flows.length} Anfragen${FG0}`,
    );
    gap();
    head("KONTEXT");
    lines.push(this.contextGauge(16) || `${fg(theme.faint)}noch nicht gemessen${FG0}`);
    gap();
    head("VERBRAUCH");
    const u = agent.usage;
    lines.push(`${fmtTokens(u.input + u.cacheRead + u.cacheWrite)} in ${fg(theme.faint)}·${FG0} ${fmtTokens(u.output)} out`);
    const usd = agent.costUsd();
    if (usd !== null) lines.push(`${fg(theme.muted)}≈ $${usd.toFixed(4)}${FG0}`);
    gap();
    const changed = agent.changedFiles();
    head(`GEÄNDERT${changed.length ? ` (${changed.length})` : ""}`);
    if (!changed.length) lines.push(`${fg(theme.faint)}noch keine Dateien${FG0}`);
    const room = Math.max(1, height - lines.length - 3);
    for (const f of changed.slice(0, room)) {
      lines.push(`${f.created ? `${fg(theme.green)}+` : `${fg(theme.amber)}~`}${FG0} ${truncate(f.path, w - 2)}`);
    }
    if (changed.length > room) lines.push(`${fg(theme.faint)}… ${changed.length - room} weitere${FG0}`);

    while (lines.length < height - 1) lines.push("");
    lines.splice(height - 1);
    lines.push(`${fg(theme.faint)}${truncate(shortDir(this.app.root), w)}${FG0}`);
    return lines.map((l) => `${bg(234)}${fg(theme.faint)}│${FG0}  ${padTo(truncate(l, w), w)} ${BG0}`);
  }
}

// ------------------------------------------------------------------ helpers

/** Indent, bar or background for each kind of transcript block. */
function decorate(line: string, kind: Section, width: number, accentColor: number): string[] {
  switch (kind) {
    case "user": {
      const inner = width - 4;
      return wrapAnsi(line, inner).map((r) => `${bg(theme.panel)}${fg(accentColor)}▌${FG0}  ${padTo(r, inner)} ${BG0}`);
    }
    case "thinking":
      return wrapAnsi(line, width - 4).map((r) => `  ${fg(theme.faint)}┊${FG0} ${r}`);
    case "assistant":
    case "tool":
      return wrapAnsi(line, width - 2).map((r) => `  ${r}`);
    default:
      return wrapAnsi(line, width);
  }
}

function shortDir(dir: string): string {
  const home = os.homedir();
  return dir.startsWith(home) ? "~" + dir.slice(home.length) : dir;
}

function wrapPlain(text: string, width: number): string[] {
  const words = text.split(/\s+/);
  const rows: string[] = [];
  let row = "";
  for (const word of words) {
    if (row && displayWidth(row + " " + word) > width) {
      rows.push(row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  if (row) rows.push(row);
  return rows.map((r) => truncate(r, width));
}


function restoreTerminal() {
  process.stdout.write(`${ESC}?1000l${ESC}?1006l${ESC}?2004l${ESC}0m${ESC}?25h${ESC}?1049l`);
}

function padTo(s: string, w: number): string {
  return s + " ".repeat(Math.max(0, w - displayWidth(s)));
}

/** Cut a string with color codes to a display width. */
function truncate(s: string, width: number): string {
  if (displayWidth(s) <= width) return s;
  let outStr = "";
  let w = 0;
  for (const m of s.matchAll(/\x1b\[[0-9;]*m|[\s\S]/gu)) {
    if (m[0].startsWith("\x1b[")) {
      outStr += m[0];
      continue;
    }
    const cw = displayWidth(m[0]);
    if (w + cw > width - 1) break;
    outStr += m[0];
    w += cw;
  }
  return outStr + "…";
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
