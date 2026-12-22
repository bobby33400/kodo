import { test } from "node:test";
import assert from "node:assert/strict";
import { Tui } from "../src/tui.ts";
import { Transcript } from "../src/transcript.ts";
import { MarkdownStream } from "../src/markdown.ts";
import { displayWidth, stripAnsi } from "../src/text.ts";
import { getSink, setSink, toolLine, toolResultLine } from "../src/ui.ts";
import { agent, project } from "./helpers.ts";
import { App } from "../src/app.ts";
import { sidebarWidth } from "../src/tui/sidebar.ts";

const root = await project();

/** Draw once at a size and return what was written. */
function draw(tui: any, cols: number, rows: number): string {
  const { write } = process.stdout;
  const size = [process.stdout.columns, process.stdout.rows];
  let text = "";
  Object.assign(process.stdout, { columns: cols, rows, write: (s: string) => ((text += s), true) });
  try {
    tui.render();
  } finally {
    Object.assign(process.stdout, { columns: size[0], rows: size[1], write });
  }
  return text;
}

/** The rows on screen; the sidebar is written on its own and put behind its row again. */
function rowsOf(tui: any): string[] {
  return tui.terminal.shown.map((r: string) => stripAnsi(r.replace("\0", "")));
}

function filled() {
  const tui = new Tui(new App(agent(root, []), root, {}), []) as any;
  tui.scheduleRender = () => {};
  tui.focused = true; // no notifications on the real screen
  const before = getSink();
  setSink(tui.transcript);
  for (let i = 0; i < 12; i++) {
    tui.echo(`Nachricht ${i} mit etwas mehr Text 日本語`);
    const md = new MarkdownStream((s) => tui.transcript.write(s), true, tui.transcript as Transcript);
    md.push("# Titel 🚀\n\nEin **langer** Absatz, der in schmalen Fenstern umbrechen muss.\n\n| a | b |\n|---|---|\n| eins | zwei drei vier |\n\n```ts\nconst x = 1;\n```\n");
    md.flush();
    toolLine("bash", "npm test -- --watch=false --reporter=dot");
    toolResultLine("ok\n[exit 0]", false, "bash");
  }
  setSink(before);
  return tui;
}

const states: Record<string, (tui: any) => void> = {
  idle: () => {},
  scrolled: (t) => (t.conversation.scroll = 25),
  typing: (t) => t.setInput("ein langer angefangener Text, der über mehrere Zeilen geht ".repeat(4)),
  question: (t) => void t.ask({ label: "Eine ziemlich lange Frage an dich, die nicht passt?", options: [{ key: "j", text: "Ja" }, { key: "i", text: "Immer, auch wenn der Text sehr lang wird" }, { key: "n", text: "Nein" }], other: "oder tippen" }),
  waiting: (t) => t.queue.push("a", "b"),
  search: (t) => (t.startSearch(), t.setInput("Absatz")),
  tasks: (t) => (t.app.agent.tasks = [{ title: "Eine Aufgabe mit langem Titel, länger als das Fenster breit ist", status: "in_progress" }, { title: "Zwei", status: "pending" }]),
  phases: (t) => (t.app.agent.tasks = Array.from({ length: 30 }, (_, i) => ({ title: `Aufgabe ${i} mit 日本語 und etwas mehr Text`, status: i < 12 ? "done" : i === 12 ? "in_progress" : "pending", phase: `Phase ${Math.floor(i / 7)}` }))),
  progress: (t) => (t.app.agent.progress.exploring("a"), t.app.agent.progress.fileChanged("a"), t.app.agent.progress.commandStarted("npm test -- --lang=日本語日本語日本語")(true)),
  asking: (t) => (t.app.agent.opts.autoApprove = false), // the others run without asking, which has its own badge
  aside: (t) => (t.askAside("Nebenbei gefragt"), t.aside.answer.write("Antwort ".repeat(60))),
  noted: (t) => (t.hint = "Ein Hinweis, der für schmale Fenster viel zu lang ist und gekürzt werden muss"),
};

test("the frame fits every window size, with the input box closed and complete", () => {
  for (const [name, prepare] of Object.entries(states)) {
    const tui = filled();
    prepare(tui);
    for (const cols of [16, 20, 27, 33, 40, 59, 79, 80, 91, 92, 93, 100, 119, 120, 121, 180, 240]) {
      for (const rows of [6, 9, 12, 17, 18, 24, 50]) {
        draw(tui, cols, rows);
        const at = `${name} ${cols}x${rows}`;
        const all = rowsOf(tui);
        assert.equal(all.length, rows, at);
        for (const r of all) assert.ok(displayWidth(r) <= cols, `${at}: ${r}`);
        // the sidebar is there in every row or in none, and always equally wide
        const sides = new Set(tui.terminal.shown.map((r: string) => displayWidth(stripAnsi(r.split("\0")[1]!))));
        const job = /tasks|phases|progress/.test(name);
        assert.deepEqual([...sides], [cols >= (job ? 92 : 120) ? sidebarWidth(cols) : 0], at);
        const main = tui.terminal.shown.map((r: string) => stripAnsi(r.split("\0")[0]!).trimEnd());
        assert.equal(main.filter((r: string) => r.startsWith("╰─") && r.endsWith("╯")).length, 1, `${at}\n${all.join("\n")}`);
        if (rows >= 12) assert.equal(main.filter((r: string) => r.startsWith("╭─") && r.endsWith("╮")).length, 1, `${at}\n${all.join("\n")}`);
      }
    }
  }
});

test("a full row is never followed by an erase, and a resize empties the screen first", async () => {
  const tui = filled();
  const text = draw(tui, 80, 24);
  // one piece per cursor position
  const pieces = text.split(/\x1b\[\d+;\d+H/).slice(1);
  assert.ok(pieces.some((p) => displayWidth(stripAnsi(p)) === 80));
  for (const p of pieces) if (p.includes("\x1b[K")) assert.ok(displayWidth(stripAnsi(p.split("\x1b[K")[0]!)) < 80, JSON.stringify(p));
  assert.doesNotMatch(draw(tui, 80, 24), /[╭╰]/); // nothing changed, nothing drawn
  tui.onResize();
  const again = draw(tui, 80, 24);
  assert.ok(again.indexOf("\x1b[2J") > 0 && again.indexOf("\x1b[2J") < again.indexOf("╭"));
  assert.match(again, /^\x1b\[\?2026h[\s\S]*\x1b\[\?2026l$/);
  clearTimeout(tui.resizeTimer);
});

test("scrolled up, the same text stays in view when the width changes", () => {
  const tui = filled();
  draw(tui, 100, 24);
  tui.conversation.scroll = 40;
  draw(tui, 100, 24);
  const line = tui.conversation.anchor.line;
  for (const cols of [60, 130, 45, 100]) {
    draw(tui, cols, 24);
    assert.ok(Math.abs(tui.conversation.anchor.line - line) <= 1, `${cols}: ${tui.conversation.anchor.line} statt ${line}`);
  }
});
