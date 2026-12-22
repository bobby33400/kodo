// Names, commands and answers come from the model or from someone else's project. None of them may control the terminal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { App } from "../src/app.ts";
import { FileIndex } from "../src/files.ts";
import { MarkdownStream } from "../src/markdown.ts";
import { clean, cleanLine, onlyColors } from "../src/safety.ts";
import { stripAnsi } from "../src/text.ts";
import { Transcript } from "../src/transcript.ts";
import { Tui } from "../src/tui.ts";
import { activity, getSink, out, setSink } from "../src/ui.ts";
import { agent, call, project, read, say } from "./helpers.ts";

/** Sets the clipboard, hides text, erases, turns the direction of writing around, and more. */
const EVIL = "\x1b]52;c;QkFE\x07\x1b[8m\x1b[2J\x9b3J\x1b]0;titel\x1b\\\u202e\b\r";
/** The same as a file name (without what a file system refuses). */
const NAME = "a\x1b]52;c;QkFE\x07\x1b[2Jb\u202ec.txt";

/** What kodo itself writes: colors and styles (not "hidden"), cursor position, erasing to the end of the row, drawing in one go. */
const OWN = /\x1b\[(?:(?:(?:[0-479]|2[2-479]|[34]9|[34]8;5;\d+)(?:;(?=\d)|(?=m)))*m|\d+;\d+H|K|2J|\?(?:2026|25)[hl])/g;

/** Fails if anything but kodo's own codes is in what was written to the terminal. */
function assertHarmless(written: string, where: string) {
  const rest = written.replace(OWN, "").replace(/[\n\t]/g, "");
  const at = rest.search(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
  assert.ok(at < 0, `${where}: ${JSON.stringify(rest.slice(Math.max(0, at - 60), at + 40))}`);
}

/** A conversation in which everything that can carry a name or text carries the evil one. */
const script = () => [
  call("tasks", { tasks: [{ title: `Lesen ${EVIL}`, phase: `Planung ${EVIL}`, status: "in_progress" }, { title: `Bauen ${EVIL}`, phase: "Umsetzung", status: "pending" }] }),
  call("read_file", { path: NAME }),
  call("grep", { pattern: `x|${EVIL}` }),
  call("glob", { pattern: "*" }),
  call("list_dir", { path: "." }),
  call("write_file", { path: `neu-${NAME}`, content: `${EVIL}\n` }),
  call("edit_file", { path: NAME, old_string: "x", new_string: EVIL }),
  call("bash", { command: `printf '\\033]52;c;QkFE\\007\\033[2J' # test ${EVIL}` }),
  call("bash", { command: `false test ${EVIL}` }),
  call("read_file", { path: `fehlt ${EVIL}` }),
  call("ask_user", { question: `Welche? ${EVIL}`, options: [`eins ${EVIL}`, `zwei ${EVIL}`] }),
  call("unbekannt", { a: EVIL }),
  say(`Fertig ${EVIL} **fett ${EVIL}**\n\n| a ${EVIL} | b |\n|---|---|\n| c | d ${EVIL} |\n\n\`\`\`ts\nconst x = "${EVIL}";\n\`\`\`\n`),
];
const COMMANDS = ["/diff", "/undo", "/redo", "/dataflow", "/tasks", "/copy", "/yolo off", "/policy", `/help ${EVIL}`, `/${EVIL}`, `@${NAME} ${EVIL}`];

const setup = async () => {
  const root = await project({ [NAME]: "x\n", "AGENTS.md": "x" }, true);
  const labels: string[] = [];
  return { root, labels };
};

test("line-by-line view: nothing but colors reaches the terminal", async () => {
  const { root, labels } = await setup();
  const before = getSink();
  let written = "";
  setSink({ write: (s) => void (written += s) });
  try {
    const a = agent(root, [...script(), say("ok")], {
      autoApprove: false,
      ask: async (text, info) => (labels.push(text, info.label, info.other, ...info.options.map((o) => o.text)), info.kind === "question" ? "1" : "a"),
    });
    const x = new App(a, root, {});
    await x.handleInput(`los ${EVIL}`);
    for (const command of COMMANDS) await x.handleInput(command);
    x.replay(a.session);
    assertHarmless(written, "output");
    assertHarmless(labels.join("\n"), "questions");
    assert.ok(labels.some((l) => l.includes("␛]52")), "visible in the question");
    assert.ok(written.includes("␛]52"));
    assert.notEqual(await read(root, `neu-${NAME}`), null); // the script really ran
  } finally {
    setSink(before);
  }
});

test("full screen: nothing but colors reaches the terminal, in no state of the interface", async () => {
  const { root } = await setup();
  const before = getSink();
  const { write } = process.stdout;
  const size = [process.stdout.columns, process.stdout.rows];
  let written = "";
  const a = agent(root, [...script(), say("ok")], { autoApprove: false });
  const x = new App(a, root, {});
  const tui = new Tui(x, []) as any;
  tui.scheduleRender = () => {};
  const draw = (where: string) => {
    for (const [columns, rows] of [[160, 50], [100, 30], [60, 20]] as const) {
      Object.assign(process.stdout, { columns, rows, write: (s: string) => ((written += s), true) });
      try {
        tui.terminal.forget();
        tui.render();
      } finally {
        Object.assign(process.stdout, { columns: size[0], rows: size[1], write });
      }
      assertHarmless(written, `${where} ${columns}x${rows}`);
      written = "";
    }
  };
  tui.connect();
  tui.focused = true; // no notifications on the real screen
  try {
    // every question is drawn before it is answered
    const asked: string[] = [];
    a.opts.ask = (_text, info) => {
      const answer = tui.ask(info);
      asked.push(info.label);
      draw(`question ${info.kind ?? "approval"}`);
      setImmediate(() => tui.answerQuestion(info.kind === "question" ? "1" : "a"));
      return answer;
    };
    const { activity: show } = tui.transcript as any;
    tui.transcript.activity = (text: string) => (show.call(tui.transcript, text), draw("activity"));
    await tui.process(`los ${EVIL}`);
    draw("answer");
    assert.ok(asked.length >= 4, asked.join());
    tui.transcript.expanded = true;
    draw("details");
    for (const command of COMMANDS) {
      await x.handleInput(command);
      draw(command);
    }
    // menu with the file names, and the search
    await x.files.refresh();
    tui.setInput("@");
    assert.ok(tui.menu.items.length);
    draw("menu");
    tui.setInput(`Text ${EVIL}`);
    draw("input");
    tui.startSearch();
    tui.setInput(EVIL);
    draw("search");
    tui.endSearch(false);
    // side question
    x.aside = async (_q, _s, view) => view.text(`Antwort ${EVIL}`);
    tui.askAside(`Frage ${EVIL}`);
    await new Promise((r) => setImmediate(r));
    draw("aside");
    // and if a place forgets to clean: the last filter
    tui.hint = `Hinweis ${EVIL}`;
    tui.app.agent.provider.label = `KI ${EVIL}`;
    tui.app.agent.opts.model = `m ${EVIL}`;
    tui.closeAside();
    draw("hint");
    // notification of the terminal
    tui.focused = false;
    Object.assign(process.stdout, { write: (s: string) => ((written += s), true) });
    tui.notify(`kodo: ${EVIL}`, 0);
    Object.assign(process.stdout, { write });
    assert.match(written, /^\x07\x1b\]9;kodo: [^\x00-\x1f\x7f-\x9f]*\x07$/);
  } finally {
    clearInterval(tui.spinnerTimer);
    setSink(before);
  }
});

test("the filters: what they let through and what they show", () => {
  assert.equal(onlyColors("\x1b[1;38;5;80mfett\x1b[0m\tund\nweiter"), "\x1b[1;38;5;80mfett\x1b[0m\tund\nweiter");
  assert.equal(onlyColors("a\r\nb"), "a\nb");
  assert.equal(onlyColors("a\x1b[8mb\x1b[1;8mc\x1b[5md\x1b[38;5;8me\x1b[38;2;1;2;3mf"), "abcd\x1b[38;5;8mef"); // hidden and blinking text
  assert.equal(onlyColors("a\x1b]52;c;QQ==\x07b\x1b[2Jc\x1b[?1049hd\x1bce"), "abcdce");
  // put together so that removing one code would leave another
  for (const s of ["\x1b\x1b]0;x\x07[2J", "\x1b\x1b[2J[2J", "\x1b\x00[2J", "\x1b[\x1b[2J2J", "\x1b[2\x07J", "\x1b]52;c;\x1b[2JQQ==\x07", "\x9b2J", "\x1bP+q\x1b\\", "\x1b[>4;2m", "\x1b#8", "\x1b[2 q"]) {
    assert.doesNotMatch(onlyColors(s), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, JSON.stringify(s));
  }
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const parts = ["\x1b", "[", "]", "2", ";", "J", "m", "\x07", "\\", "?", "\x9b", "\x00", "a", "\r", "\n", "52", "c", "\x1b[31m"];
  for (let i = 0; i < 20_000; i++) {
    const s = Array.from({ length: 1 + rnd(12) }, () => parts[rnd(parts.length)]).join("");
    const left = onlyColors(s).replace(OWN, "");
    assert.doesNotMatch(left, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, JSON.stringify(s));
  }
  assert.equal(clean("a\x1b[2Jb\x07"), "a␛[2Jb�");
  assert.equal(cleanLine("a \n  b\tc  d"), "a b c  d"); // spaces in a name stay as they are
});

test("the ways to print all use them", async () => {
  const before = getSink();
  let written = "";
  const seen: string[] = [];
  try {
    setSink({ write: (s) => void (written += s), activity: (s) => void seen.push(s) });
    out(`x${EVIL}y`);
    activity(`a${EVIL}\nb`);
    new MarkdownStream().push(`z${EVIL}`);
    assertHarmless(written + seen.join(""), "ui");
    assert.equal(seen.join("").includes("\n"), false);
  } finally {
    setSink(before);
  }
  const t = new Transcript();
  t.write(`x${EVIL}y`);
  assert.equal(stripAnsi(t.lines.join("")), "x3Jy");
  const files = new FileIndex(await project({ [NAME]: "x" }));
  await files.refresh();
  const [item] = files.suggest("@")!.items;
  assert.equal(item!.value, `@${NAME}`); // still the real file
  assertHarmless(item!.label!, "menu");
});
