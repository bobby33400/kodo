import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { Tui } from "../src/tui.ts";
import { App } from "../src/app.ts";
import { MarkdownStream } from "../src/markdown.ts";
import { displayWidth, stripAnsi } from "../src/text.ts";
import { cut, invert, tidy, wordAt } from "../src/select.ts";
import { setSink, getSink, toolLine } from "../src/ui.ts";
import { clipboardImage, clipboardProgram, toClipboard } from "../src/external.ts";
import { sidebarWidth } from "../src/tui/sidebar.ts";
import { agent, project, until } from "./helpers.ts";

const root = await project();
// stands in for the clipboard; the real one stays untouched
const bin = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-bin-"));
for (const name of ["pbcopy", "xclip", "wl-copy"]) await fs.writeFile(`${bin}/${name}`, `#!/bin/sh\ncat > "${bin}/clip"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
for (const name of ["SSH_CONNECTION", "WAYLAND_DISPLAY"]) delete process.env[name];
process.env.DISPLAY = ":0"; // for Linux
const clip = () => fs.readFile(`${bin}/clip`, "utf8").catch(() => "");

const TEXT = "Ein langer Absatz mit Umlauten: äöü, 日本語 und 🚀, der in einem schmalen Fenster ganz sicher mehrfach umbrechen muss.";
const CODE = 'if (x) {\n    ruf("eine lange Zeile Code, die auch umbrechen wird", x);\n}';

class Screen {
  tui: any;
  cols: number;
  rows: number;
  constructor(cols = 60, rows = 40) {
    this.cols = cols;
    this.rows = rows;
    this.tui = new Tui(new App(agent(root, []), root, {}), []);
    this.tui.scheduleRender = () => {};
  }
  write(kind: "user" | "answer", text: string) {
    const before = getSink();
    setSink(this.tui.transcript);
    if (kind === "user") this.tui.echo(text);
    else {
      this.tui.transcript.section("assistant");
      const md = new MarkdownStream((s) => this.tui.transcript.write(s), true, this.tui.transcript);
      md.push(text + "\n");
      md.flush();
      this.tui.transcript.section("plain");
    }
    setSink(before);
    return this;
  }
  async size<T>(work: () => T | Promise<T>): Promise<T> {
    const { write } = process.stdout;
    const old = [process.stdout.columns, process.stdout.rows];
    Object.assign(process.stdout, { columns: this.cols, rows: this.rows, write: () => true });
    try {
      return await work();
    } finally {
      Object.assign(process.stdout, { columns: old[0], rows: old[1], write });
    }
  }
  /** screen rows as text */
  async view(): Promise<string[]> {
    return this.size(() => (this.tui.render(), this.tui.terminal.shown.map((r: string) => stripAnsi(r.split("\0")[0]!.padEnd(0)))));
  }
  mouse(code: number, x: number, y: number, end = "M") {
    this.tui.handleData(Buffer.from(`\x1b[<${code};${x + 1};${y + 1}${end}`));
  }
  /** column and row where a text stands */
  async find(text: string, nth = 0): Promise<{ x: number; y: number; end: number }> {
    const hits = (await this.view()).flatMap((r, y) => (r.includes(text) ? [{ x: displayWidth(r.slice(0, r.indexOf(text))), y }] : []));
    assert.ok(hits[nth], `"${text}" not on screen:\n${(await this.view()).join("\n")}`);
    return { ...hits[nth]!, end: hits[nth]!.x + displayWidth(text) - 1 };
  }
  async drag(a: { x: number; y: number }, b: { x: number; y: number }): Promise<string> {
    await fs.rm(`${bin}/clip`, { force: true });
    await this.size(async () => {
      this.tui.render();
      this.mouse(0, a.x, a.y);
      this.mouse(32, Math.round((a.x + b.x) / 2), a.y);
      this.mouse(32, b.x, b.y);
      this.tui.render();
      this.mouse(0, b.x, b.y, "m");
      await this.tui.mouse.copying;
    });
    return clip();
  }
  async click(p: { x: number; y: number }, n: number): Promise<string> {
    this.tui.mouse.clicks.n = this.tui.mouse.clicks.time = 0; // a pause since the last click
    await fs.rm(`${bin}/clip`, { force: true });
    await this.size(async () => {
      this.tui.render();
      for (let i = 0; i < n; i++) this.mouse(0, p.x, p.y), this.mouse(0, p.x, p.y, "m");
      await this.tui.mouse.copying;
    });
    return clip();
  }
}

test("answers: wrapped lines come back whole, forwards and backwards", async () => {
  for (const cols of [34, 60, 130]) {
    const s = new Screen(cols).write("answer", TEXT);
    const a = await s.find("Ein langer");
    const b = await s.find("muss.");
    assert.equal(await s.drag(a, { x: b.end, y: b.y }), TEXT, `${cols}`);
    assert.equal(await s.drag({ x: b.end, y: b.y }, a), TEXT);
    // far past the text and into the margin: still only the text
    assert.equal(await s.drag({ x: 0, y: a.y }, { x: cols < 120 ? cols - 1 : 90, y: b.y }), TEXT);
  }
});

test("part of a line, wide characters included", async () => {
  const s = new Screen(130).write("answer", TEXT);
  const a = await s.find("äöü");
  const b = await s.find("🚀");
  assert.equal(await s.drag(a, { x: b.end, y: b.y }), "äöü, 日本語 und 🚀");
  const j = await s.find("本");
  assert.equal(await s.drag({ x: j.x + 1, y: j.y }, { x: j.x + 1, y: j.y + 0 }), ""); // no movement: nothing is copied
});

test("code comes without its frame and keeps its indentation", async () => {
  for (const cols of [40, 100]) {
    const s = new Screen(cols).write("answer", "Vorher\n\n```ts\n" + CODE + "\n```\n\nNachher");
    const a = await s.find("Vorher");
    const b = await s.find("Nachher");
    assert.equal(await s.drag(a, { x: b.end, y: b.y }), `Vorher\n\n${CODE}\n\nNachher`);
    const top = await s.find("if (x)");
    const end = await s.find("│ }");
    assert.equal(await s.drag({ x: 0, y: top.y }, { x: 30, y: end.y }), CODE);
  }
});

test("own messages, tables and tool lines", async () => {
  const s = new Screen(70).write("user", "Meine Frage\nzweite Zeile").write("answer", "Los\n\n| a | b |\n|---|---|\n| eins | zwei |\n\nEnde");
  const q = await s.find("Meine");
  const z = await s.find("zweite Zeile");
  assert.equal(await s.drag({ x: 0, y: q.y }, { x: 60, y: z.y }), "Meine Frage\nzweite Zeile");
  const [a, b] = [await s.find("Los"), await s.find("Ende")];
  assert.equal(await s.drag(a, { x: b.end, y: b.y }), "Los\n\n| a | b |\n|---|---|\n| eins | zwei |\n\nEnde");
  const before = getSink();
  setSink(s.tui.transcript);
  toolLine("bash", "npm test");
  setSink(before);
  const t = await s.find("npm test");
  assert.equal(await s.drag(t, { x: t.end, y: t.y }), "npm test");
});

test("double click takes a word or path, triple click the whole line", async () => {
  const s = new Screen(40).write("answer", `Siehe src/app.ts:12. ${TEXT}`);
  const p = await s.find("app.ts");
  assert.equal(await s.click(p, 2), "src/app.ts:12");
  assert.equal(await s.click(p, 3), `Siehe src/app.ts:12. ${TEXT}`);
  assert.equal(await s.click(p, 1), "");
});

test("input box: marking copies what was typed, a click sets the cursor", async () => {
  const s = new Screen(40);
  const typed = "das habe ich geschrieben und es ist lang genug für zwei Zeilen\nund noch eine";
  s.tui.setInput(typed);
  const a = await s.find("das habe");
  const b = await s.find("noch eine");
  assert.equal(await s.drag(a, { x: b.end + 5, y: b.y }), typed);
  const w = await s.find("ich");
  assert.equal(await s.drag(w, { x: w.end, y: w.y }), "ich");
  assert.equal(await s.click(w, 2), "ich");
  assert.equal(await s.click(w, 3), typed);
  assert.equal(s.tui.input.cursor, typed.length); // still where the user was typing
  await s.click(w, 1);
  assert.equal(s.tui.input.cursor, typed.indexOf("ich"));
  // long pastes are copied in full, keys never
  s.tui.setInput(s.tui.input.collapse("x\n".repeat(30)));
  const e = await s.find("[Einf");
  assert.equal(await s.drag(e, { x: 38, y: e.y }), "x\n".repeat(30));
  void s.tui.ask({ label: "Key", kind: "input", secret: true, options: [], other: "" });
  s.tui.setInput("sk-geheim");
  const k = await s.find("••••");
  assert.equal(await s.drag(k, { x: 30, y: k.y }), "");
});

test("start screen and sidebar can be copied as well, each on its own", async () => {
  const s = new Screen(140);
  const side = 140 - sidebarWidth(140);
  const a = await s.find("Tipp:");
  assert.match(await s.drag({ x: a.x, y: a.y }, { x: side + 5, y: a.y }), /^Tipp: \/init[^│]*$/);
  s.write("answer", "links");
  const text = await s.drag({ x: side + 3, y: 2 }, { x: 139, y: 4 });
  assert.match(text, /SITZUNG/);
  assert.doesNotMatch(text, /│|links/);
});

test("marked while dragging; after copying the mark goes and a tick appears", async () => {
  const s = new Screen(60).write("answer", "eins zwei drei");
  s.tui.app.agent.messages.push({ role: "user", content: "x" });
  const z = await s.find("zwei");
  const row = () => s.tui.terminal.shown.find((r: string) => r.includes("eins"));
  s.mouse(0, z.x, z.y);
  s.mouse(32, z.end, z.y);
  await s.view();
  assert.match(row(), /eins \x1b\[7mzwei\x1b\[27m drei/);
  s.mouse(0, z.end, z.y, "m");
  await s.tui.mouse.copying;
  assert.equal(await clip(), "zwei");
  assert.match((await s.view()).at(-1)!, /^ ✓ (Kopiert|Copied)/);
  assert.doesNotMatch(row(), /\x1b\[7m/);
  assert.equal(s.tui.mouse.selection, null);
  // Ctrl+C out of habit does nothing, the next one works as always
  s.tui.onKey("\x03", { ctrl: true, name: "c" });
  assert.equal(s.tui.quitArmed, 0);
  s.tui.onKey("\x03", { ctrl: true, name: "c" });
  assert.ok(s.tui.quitArmed > 0);
  // a new mark begun while copying is left alone
  s.tui.quitArmed = 0;
  await s.view();
  s.mouse(0, z.x, z.y), s.mouse(32, z.end, z.y), s.mouse(0, z.end, z.y, "m");
  s.mouse(0, z.x - 5, z.y), s.mouse(32, z.x, z.y);
  await s.tui.mouse.copying;
  assert.ok(s.tui.mouse.selection);
});

test("scrolling: the selection stays with its text and grows past the edge", async () => {
  const s = new Screen(60, 16);
  for (let i = 1; i <= 40; i++) s.write("answer", `Zeile ${i}.`);
  const b = await s.find("Zeile 40.");
  await s.size(async () => {
    s.mouse(0, b.end, b.y);
    s.mouse(32, 2, 0);
    await until(() => s.tui.conversation.scroll >= 10); // held at the upper edge
    s.mouse(0, 2, 0, "m");
    await s.tui.mouse.copying;
  });
  const lines = (await clip()).split("\n").filter(Boolean);
  assert.equal(lines.at(-1), "Zeile 40.");
  assert.ok(lines.length > 12, `${lines.length}`);
  assert.equal(s.tui.mouse.edgeTimer, null);
  assert.ok(s.tui.conversation.scroll > 0);
});

test("mouse reports cut in two never end up as text; the wheel still scrolls", () => {
  const s = new Screen();
  const typed: string[] = [];
  s.tui.keyStream.on("data", (d: Buffer) => typed.push(d.toString()));
  s.tui.handleData(Buffer.from("a\x1b[<32;1"));
  s.tui.handleData(Buffer.from("0;5Mb"));
  s.tui.conversation.total = 500;
  s.mouse(64, 3, 3);
  assert.equal(s.tui.conversation.scroll, 3);
  assert.equal(typed.join(""), "ab");
});

test("helpers", () => {
  assert.equal(cut("a日b", 1, 2), "日");
  assert.equal(cut("a日b", 2, 3), "日b");
  assert.equal(invert("\x1b[31mab\x1b[0mcd", 1, 2), "\x1b[31ma\x1b[7mb\x1b[0m\x1b[7mc\x1b[27md");
  assert.deepEqual(wordAt("so (src/ä.ts), ja", 6), [4, 11]);
  assert.equal(wordAt("a b", 1), null);
  assert.equal(tidy([]), "");
  assert.equal(tidy(["  eins ", "    zwei", "      drei", "  "]), "eins\nzwei\n  drei");
});

test("the clipboard: xclip or wl-clipboard on Linux, otherwise the terminal is asked; pictures only if they are some", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const { PATH } = process.env;
  const programs = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-bin-"));
  const install = (name: string, script: string) => fs.writeFile(`${programs}/${name}`, `#!/bin/sh\necho "${name} $*" >> "${programs}/log"\n${script}\n`, { mode: 0o755 });
  const log = async () => (await fs.readFile(`${programs}/log`, "utf8").catch(() => "")).trim().split("\n").at(-1);
  const before = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const { write } = process.stdout;
  let sent = "";
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    process.env.PATH = `${programs}:/bin:/usr/bin`;
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    process.stdout.write = ((x: string) => ((sent += x), true)) as never;
    const copy = async () => ((sent = ""), [await toClipboard("äöü"), sent]);
    const asked = ["asked", `\x1b]52;c;${Buffer.from("äöü").toString("base64")}\x07`];
    // nothing installed, no desktop at all, over SSH
    assert.deepEqual([clipboardProgram(), await copy()], [{ name: "xclip", installed: false }, asked]);
    assert.equal(clipboardProgram({ PATH: programs }), null);
    // like the real one: whatever is in the clipboard comes out, picture or not
    await install("xclip", `case "$*" in *-out) cat "${programs}/clip";; *) cat > "${programs}/clip";; esac`);
    assert.equal(clipboardProgram({ PATH: programs, DISPLAY: ":0", SSH_CONNECTION: "x" }), null);
    // X11
    assert.deepEqual([await copy(), await fs.readFile(`${programs}/clip`, "utf8"), await log()], [["copied", ""], "äöü", "xclip -selection clipboard"]);
    assert.equal(await clipboardImage(), null); // text is no picture
    const png = Buffer.from("\x89PNG\r\n\x1a\nBild", "latin1");
    await fs.writeFile(`${programs}/clip`, png);
    assert.deepEqual([await fs.readFile((await clipboardImage())!), await log()], [png, "xclip -selection clipboard -target image/png -out"]);
    // Wayland; with xclip only, that is used
    process.env.WAYLAND_DISPLAY = "wayland-0";
    assert.deepEqual(clipboardProgram(), { name: "xclip", installed: true });
    await install("wl-copy", `cat > "${programs}/clip"`);
    await install("wl-paste", "exit 1"); // no picture in it
    assert.deepEqual([await copy(), await log(), await clipboardImage(), await log()], [["copied", ""], "wl-copy", null, "wl-paste --type image/png"]);
    // a Mac: osascript writes the picture into the file named last
    Object.defineProperty(process, "platform", { value: "darwin" });
    await install("pbcopy", "");
    await install("osascript", `for file; do :; done; cp "${programs}/clip.png" "$file"`);
    assert.equal(await clipboardImage(), null);
    await fs.writeFile(`${programs}/clip.png`, png);
    assert.deepEqual(await fs.readFile((await clipboardImage())!), png);
    Object.defineProperty(process, "platform", { value: "linux" });
    // installed but failing, e.g. without permission: the terminal is asked
    await install("wl-copy", "exit 1");
    assert.deepEqual(await copy(), asked);
  } finally {
    process.stdout.write = write;
    if (before) Object.defineProperty(process.stdout, "isTTY", before);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
    Object.defineProperty(process, "platform", platform);
    process.env.PATH = PATH;
    delete process.env.WAYLAND_DISPLAY;
  }
});

test("umlauts survive without a UTF-8 locale", { skip: process.platform !== "darwin" }, async () => {
  // the real programs, but on a clipboard nobody uses
  await fs.writeFile(`${bin}/pbcopy`, "#!/bin/sh\nexec /usr/bin/pbcopy -pboard ruler\n");
  const old = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
  delete process.env.LANG;
  process.env.LC_ALL = "C";
  assert.equal(await toClipboard("äöü 日本 🚀"), "copied");
  const { execFileSync } = await import("node:child_process");
  assert.equal(execFileSync("/usr/bin/pbpaste", ["-pboard", "ruler"], { env: { LC_ALL: "en_US.UTF-8" }, encoding: "utf8" }), "äöü 日本 🚀");
  for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
