/** The suggestion menu of the line-by-line interface, drawn below the input line. The types are used by both interfaces. */
import { tr } from "./i18n.ts";
import { cursorTo } from "node:readline";
import type { Interface } from "node:readline";
import { cleanLine } from "./safety.ts";

export interface Suggestion {
  /** text that replaces the current token */
  value: string;
  /** shown in the list (defaults to value) */
  label?: string;
  hint?: string;
  /** accepting with Enter submits the line right away (commands without arguments) */
  submit?: boolean;
}

export interface SuggestionResult {
  items: Suggestion[];
  /** index in the line where the token being completed starts */
  from: number;
}

export type SuggestionSource = (line: string) => SuggestionResult | null;

type Key = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string };
type TtyWrite = (s: string | undefined, key: Key) => void;
type RlInternals = Interface & { line: string; cursor: number; getPrompt(): string; getCursorPos(): { rows: number; cols: number } };

const MAX_VISIBLE = 8;
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

/**
 * A live suggestion list drawn under the input line (like opencode's "/" menu).
 * ↑/↓ choose, Tab completes, Enter completes (and submits commands without
 * arguments), Esc hides the list.
 */
export class InlineMenu {
  private items: Suggestion[] = [];
  private from = 0;
  private selected = 0;
  private drawn = 0;
  private dismissedFor: string | null = null;
  private replacing = false;
  enabled = true;
  private rl: RlInternals;
  private source: SuggestionSource;
  private onKey?: (key: Key, line: string) => boolean;

  constructor(rl: Interface, source: SuggestionSource, onKey?: (key: Key, line: string) => boolean) {
    this.rl = rl as RlInternals;
    this.source = source;
    this.onKey = onKey;
  }

  /** Hook into readline's key handling. Returns false if this Node version doesn't allow it. */
  install(): boolean {
    const kTtyWrite = findSymbol(this.rl, "_ttyWrite");
    if (!kTtyWrite || !process.stdout.isTTY) return false;
    const rl = this.rl as unknown as Record<symbol, TtyWrite>;
    const original = rl[kTtyWrite]!.bind(this.rl);
    rl[kTtyWrite] = (s, key = {}) => {
      if (this.replacing) return original(s, key);
      if (this.handle(key, original, s)) return;
      original(s, key);
      this.update();
    };
    return true;
  }

  private get open() {
    return this.enabled && this.items.length > 0;
  }

  /** true = key consumed */
  private handle(key: Key, original: TtyWrite, s: string | undefined): boolean {
    if (this.onKey?.(key, this.rl.line)) {
      this.clear();
      return true;
    }
    if (!this.open) return false;
    switch (key.name) {
      case "up":
        this.selected = (this.selected - 1 + this.items.length) % this.items.length;
        this.render();
        return true;
      case "down":
        this.selected = (this.selected + 1) % this.items.length;
        this.render();
        return true;
      case "escape":
        this.dismissedFor = this.rl.line;
        this.clear();
        this.items = [];
        return true;
      case "tab":
        this.accept(false, original);
        return true;
      case "return":
      case "enter": {
        const item = this.items[this.selected]!;
        const token = this.rl.line.slice(this.from);
        // Already fully typed and nothing to add: let Enter submit normally.
        if (token === item.value && !item.submit) {
          this.clear();
          return false;
        }
        this.accept(true, original);
        return true;
      }
      default:
        if (key.name === "c" && key.ctrl) this.clear();
        void s;
        return false;
    }
  }

  /** Put the selected suggestion into the input line; Enter may send it right away. */
  private accept(viaEnter: boolean, original: TtyWrite) {
    const item = this.items[this.selected]!;
    const before = this.rl.line.slice(0, this.from);
    const trailing = item.submit || item.value.endsWith("/") ? "" : " ";
    this.setLine(before + item.value + trailing);
    this.clear();
    this.items = [];
    if (viaEnter && item.submit) {
      original(undefined, { name: "return" });
      return;
    }
    this.update();
  }

  private setLine(text: string) {
    // Replace the whole input line through readline itself so its state stays right.
    this.replacing = true;
    try {
      this.rl.write(null as unknown as string, { ctrl: true, name: "e" });
      this.rl.write(null as unknown as string, { ctrl: true, name: "u" });
      this.rl.write(text);
    } finally {
      this.replacing = false;
    }
  }

  /** Recompute suggestions for the current line and redraw. */
  update() {
    const line = this.rl.line;
    if (!this.enabled || this.rl.cursor !== line.length || line === this.dismissedFor) {
      this.clear();
      this.items = [];
      return;
    }
    this.dismissedFor = null;
    const res = this.source(line);
    const prev = this.items[this.selected]?.value;
    this.items = res?.items ?? [];
    this.from = res?.from ?? 0;
    const keep = this.items.findIndex((i) => i.value === prev);
    this.selected = keep >= 0 ? keep : 0;
    this.render();
  }

  /** Draw the list below the input line and move the cursor back. */
  private render() {
    if (!this.open) return this.clear();
    const cols = process.stdout.columns || 80;
    const { cols: cursorCol } = this.rl.getCursorPos();
    const start = Math.max(0, Math.min(this.selected - MAX_VISIBLE + 1, this.items.length - MAX_VISIBLE));
    const visible = this.items.slice(start, start + MAX_VISIBLE);
    const labelWidth = Math.min(32, Math.max(...visible.map((i) => (i.label ?? i.value).length)) + 2);

    const lines = visible.map((item, n) => {
      const idx = start + n;
      const label = cleanLine(item.label ?? item.value).padEnd(labelWidth);
      const text = ` ${label}${cleanLine(item.hint ?? "")}`.slice(0, cols - 2);
      return idx === this.selected ? `\x1b[7m${text.padEnd(Math.min(cols - 2, 60))}\x1b[0m` : `\x1b[90m${text}\x1b[0m`;
    });
    if (this.items.length > visible.length) {
      lines.push(tr`\x1b[90m  ${this.selected + 1}/${this.items.length} · ↑↓ wählen · Tab/Enter übernehmen · Esc schließen\x1b[0m`);
    } else {
      lines.push(tr`\x1b[90m  ↑↓ wählen · Tab/Enter übernehmen · Esc schließen\x1b[0m`);
    }

    const n = lines.length;
    // Make room below (scrolls if the prompt is on the last line), come back up,
    // draw the list, then return the cursor to where it was.
    let buf = "\n".repeat(n) + `\x1b[${n}A`;
    process.stdout.write(buf);
    cursorTo(process.stdout, cursorCol);
    buf = "\x1b7";
    for (const l of lines) buf += `\n\r\x1b[2K${l}`;
    buf += "\x1b[J\x1b8";
    process.stdout.write(buf);
    this.drawn = n;
  }

  clear() {
    if (!this.drawn) return;
    process.stdout.write("\x1b7\x1b[1B\r\x1b[J\x1b8");
    this.drawn = 0;
  }
}

function findSymbol(obj: object, description: string): symbol | null {
  for (let p: object | null = obj; p; p = Object.getPrototypeOf(p)) {
    const sym = Object.getOwnPropertySymbols(p).find((s) => s.description === description);
    if (sym) return sym;
  }
  return null;
}

export { stripAnsi };
