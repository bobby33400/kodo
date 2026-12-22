/**
 * /btw: a side question and its answer. It runs next to whatever the model is
 * doing, so it has its own place above the input box. Neither question nor
 * answer becomes part of the conversation.
 */
import { tr } from "../i18n.ts";
import { errorText } from "../app.ts";
import { fmtBytes, shortEndpoint } from "../dataflow.ts";
import { MarkdownStream } from "../markdown.ts";
import { clean } from "../safety.ts";
import { padTo, stripAnsi, truncate } from "../text.ts";
import { Transcript } from "../transcript.ts";
import type { Tui } from "../tui.ts";
import { theme } from "../ui.ts";
import { BG0, FG0, bg, bold, fg } from "./style.ts";

export class SideQuestion {
  /** first visible row of the answer; kept in range when drawn */
  scroll = 0;
  private question: string;
  private answer = new Transcript();
  /** where the question went, e.g. "↗ Firmen-KI · ki.example.com/v1 · 2,1 KB" */
  private flow = "";
  private done = false;
  private stop = new AbortController();
  private ui: Tui;

  constructor(ui: Tui, question: string) {
    this.ui = ui;
    this.question = question;
    this.answer.onChange = () => ui.scheduleRender();
  }

  /** Ask the model; the answer appears while it arrives. Errors are shown in the panel. */
  async run() {
    const { app } = this.ui;
    const markdown = new MarkdownStream((s) => this.answer.write(s), true, this.answer);
    try {
      await app.aside(this.question, this.stop.signal, {
        flow: (r) => (this.flow = `↗ ${clean(r.target)} · ${shortEndpoint(r.endpoint)} · ${fmtBytes(r.totalBytes)}`),
        text: (delta) => markdown.push(clean(delta)),
      });
      markdown.flush();
    } catch (e) {
      markdown.flush();
      if (!this.stop.signal.aborted) this.answer.write(errorText(e, app.agent.provider.describeError(e)).trim());
    }
    this.done = true;
    this.ui.scheduleRender();
  }

  cancel() {
    this.stop.abort();
  }

  /** The panel, at most `room` rows high; empty when that is too little. */
  rows(width: number, room: number, accent: number): string[] {
    if (room < 3) return [];
    const inner = width - 4;
    const bar = (s: string) => `  ${bg(theme.panel)}${padTo(truncate(s, inner), inner)}${BG0}`;
    const text = this.text(inner - 4, accent);
    const height = Math.min(room - 2, text.length);
    this.scroll = Math.max(0, Math.min(this.scroll, text.length - height));
    const position = text.length > height ? ` · PgUp/PgDn ${this.scroll + height}/${text.length}` : "";
    return [
      bar(` ${fg(theme.teal)}btw${FG0} ${bold(this.question.replace(/\s+/g, " "))}`),
      ...text.slice(this.scroll, this.scroll + height).map((r) => bar(`  ${r}`)),
      bar(` ${fg(theme.faint)}${tr`Esc schließt`}${position}${this.flow ? ` · ${this.flow}` : ""}${FG0}`),
    ];
  }

  private text(width: number, accent: number): string[] {
    const rows = this.answer.lines.flatMap((_, i) => this.answer.rows(i, width, accent)).map((r) => r.trimEnd());
    while (rows.length && !stripAnsi(rows.at(-1)!)) rows.pop();
    if (rows.length) return rows;
    return [this.done ? "–" : `${fg(theme.faint)}${tr`denkt nach`} …${FG0}`];
  }
}
