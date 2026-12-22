import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { agent, call, lastResult, never, project, read, resetScreen, say, screen } from "./helpers.ts";
import { App } from "../src/app.ts";
import { expandMentions } from "../src/files.ts";
import { findFormatter } from "../src/format.ts";
import { savePrefs } from "../src/prefs.ts";
import { setLanguage } from "../src/i18n.ts";
import { loadConfig } from "../src/config.ts";

setLanguage("de");
process.env.KODO_HOME = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-home-"));
const seen = (a: any) => a.provider.seen;

test("stepping in: the message follows the tool results, and counts as its own turn", async () => {
  const root = await project({ "a.txt": "0", "n.txt": "notiz" });
  const a = agent(root, [call("write_file", { path: "a.txt", content: "1" }), call("write_file", { path: "b.txt", content: "2" }), say("fertig")]);
  const x = new App(a, root, {});
  const waiting = ["nimm lieber @n.txt", "und beeil dich"];
  x.takeWaiting = () => waiting.shift();
  await x.handleInput("los");
  const second = seen(a)[1].messages.at(-1);
  assert.equal(second.role, "user");
  assert.deepEqual(second.content.map((b: any) => b.type), ["tool_result", "text", "text"]);
  assert.match(second.content[1].text, /nimm lieber[\s\S]*notiz/);
  assert.deepEqual(a.turns.map((t) => t.text), ["los", "nimm lieber @n.txt", "und beeil dich"]);
  assert.ok(a.flows[1]!.items.some((i) => i.label === "Datei n.txt"));
  // back to the second message: only what came after it is undone
  await a.rewind(a.turns[1]!, true);
  assert.deepEqual([await read(root, "a.txt"), await read(root, "b.txt")], ["1", null]);
  assert.equal((a.messages.at(-1) as any).content.at(-1).type, "tool_result");
  await x.handleInput("anders");
  assert.match(JSON.stringify(seen(a).at(-1).messages.at(-1)), /tool_result.*anders/);
});

test("stepping in: nothing is lost when the user aborts", async () => {
  const root = await project();
  const ac = new AbortController();
  const a = agent(root, [call("bash", { command: "true" }), say()], { ask: async () => (ac.abort(), "n"), autoApprove: false });
  let asked = 0;
  a.waiting = async () => (asked++, null);
  await a.run("x", ac.signal);
  assert.equal(asked, 0);
});

test("/btw: answered from the conversation, never kept, also in the middle of a tool call", async () => {
  const root = await project();
  const a = agent(root, [call("bash", { command: "echo 1" }), say("fertig"), say("weil")]);
  let before = "";
  const got: string[] = [];
  const side = async () => {
    before = JSON.stringify(a.messages);
    await a.aside("warum?", never(), { flow: (r) => got.push(r.purpose), text: (d) => got.push(d) });
    assert.equal(JSON.stringify(a.messages), before);
  };
  await a.run("x", never());
  await side();
  assert.deepEqual(got, ["Zwischenfrage", "weil"]);
  assert.match(JSON.stringify(seen(a)[2].messages), /Zwischenfrage: .*warum\?/);
  assert.ok(a.flows.at(-1)!.items.some((i) => i.label === "Zwischenfrage"));
  // open tool call: the copy gets a stand-in result, the conversation does not
  a.messages.push({ role: "assistant", content: [{ type: "tool_use", id: "zz", name: "bash", input: {} }] } as any);
  await assert.doesNotReject(side());
  assert.match(JSON.stringify(seen(a)[3].messages.at(-1)), /"zz".*Läuft noch/);
  // the model wants a tool instead of answering
  const b = agent(root, [call("read_file", { path: "x" })]);
  await assert.rejects(b.aside("?", never(), { flow() {}, text() {} }), /normale Nachricht/);
});

test("/redo brings back what /undo took, and respects later edits", async () => {
  const root = await project({ "a.txt": "0" });
  const a = agent(root, [call("write_file", { path: "a.txt", content: "1" }), call("write_file", { path: "neu.txt", content: "n" }), say(), call("write_file", { path: "a.txt", content: "9" }), say()]);
  const x = new App(a, root, {});
  await x.handleInput("los");
  await x.command("/undo");
  assert.deepEqual([await read(root, "a.txt"), await read(root, "neu.txt")], ["0", null]);
  assert.equal((a as any).pending.length, 1);
  await x.command("/redo");
  assert.deepEqual([await read(root, "a.txt"), await read(root, "neu.txt")], ["1", "n"]);
  assert.equal((a as any).pending.length, 0); // the model never heard of the undo
  resetScreen();
  await x.command("/redo");
  assert.match(screen, /kein \/undo/);
  // once more, with an edit of the user in between
  await x.command("/undo");
  await fs.writeFile(`${root}/a.txt`, "von mir");
  await x.command("/redo");
  assert.deepEqual([await read(root, "a.txt"), await read(root, "neu.txt")], ["von mir", "n"]);
  assert.match(screen, /Nicht angetastet.*a\.txt/);
  assert.equal(a.redoAvailable, 1);
  await x.handleInput("weiter"); // new changes: nothing to redo any more
  assert.equal(a.redoAvailable, 0);
});

test("/undo force can be taken back with everything that was there", async () => {
  const root = await project({ "a.txt": "0" });
  const a = agent(root, [call("write_file", { path: "a.txt", content: "1" }), say()]);
  await a.run("x", never());
  await fs.writeFile(`${root}/a.txt`, "von mir");
  await a.undo(true);
  assert.equal(await read(root, "a.txt"), "0");
  await a.redo();
  assert.equal(await read(root, "a.txt"), "von mir");
});

test("line ranges: only these lines, checked limits, real names win, secrets still warn", async () => {
  const root = await project({ "a.ts": Array.from({ length: 30 }, (_, i) => `z${i + 1}`).join("\n") + "\n", "b#2": "echt", ".env": "A=1\nB=2" });
  const r = await expandMentions(root, "schau @a.ts#5-7, @a.ts#L29-L99 @a.ts#3. @b#2 @a.ts#40 @a.ts#9-4 @fehlt#1 @../x#1");
  assert.match(r.text, /<file path="a\.ts" lines="5-7">\n5\tz5\n6\tz6\n7\tz7\n<\/file>/);
  assert.match(r.text, /lines="29-30"/);
  assert.match(r.text, /lines="3-3">\n3\tz3\n/);
  assert.match(r.text, /<file path="b#2">\necht/);
  assert.deepEqual(r.missing, ["a.ts#40 (die Datei hat 30 Zeilen)", "a.ts#9-4 (die Datei hat 30 Zeilen)", "fehlt#1", "../x#1"]);
  assert.deepEqual((await expandMentions(root, "@.env#1")).secret, [".env"]);
  assert.deepEqual((await expandMentions(root, "@.env#1", false)).attached, []);
  const a = agent(root, [say()]);
  await new App(a, root, {}).handleInput("@a.ts#5-7");
  assert.equal(a.flows[0]!.items.find((i) => i.short?.startsWith("a.ts"))?.label, "Datei a.ts, Zeile 5-7");
});

/** stands in for prettier: "formatted" means two spaces are one; "KAPUTT" is a syntax error */
const FAKE = `#!/bin/sh
for f; do :; done
grep -q KAPUTT "$f" && { echo "SyntaxError in $f"; exit 2; }
case "$1" in --check) ! grep -q '  ' "$f";; *) sed -i.bak 's/  */ /g' "$f" && rm "$f.bak";; esac
`;
const js = async (files: Record<string, string> = {}) => {
  const root = await project({ "package.json": '{"devDependencies":{"prettier":"3"}}', "node_modules/.bin/prettier": FAKE, ...files });
  await fs.chmod(`${root}/node_modules/.bin/prettier`, 0o755);
  return root;
};

test("formatter: new and tidy files are formatted, the model learns the result, others stay", async () => {
  savePrefs({ format: true });
  const root = await js({ "tidy.js": "a = 1\n", "wild.js": "a  =  1\n" });
  const a = agent(root, [
    call("write_file", { path: "it's neu.js", content: "x  =  1\n" }),
    call("edit_file", { path: "tidy.js", old_string: "1", new_string: "2  +  3" }),
    call("edit_file", { path: "wild.js", old_string: "1", new_string: "2" }),
    call("write_file", { path: "kaputt.js", content: "KAPUTT  (" }),
    call("write_file", { path: "notiz.txt", content: "a  b" }),
    say(),
  ]);
  resetScreen();
  await a.run("x", never());
  assert.equal(await read(root, "it's neu.js"), "x = 1\n");
  assert.match(JSON.stringify(seen(a)[1].messages.at(-1)), /Mit prettier formatiert\. In der Datei steht jetzt:\\n-x {2}= {2}1\\n\+x = 1/);
  assert.equal(await read(root, "tidy.js"), "a = 2 + 3\n");
  assert.equal(await read(root, "wild.js"), "a  =  2\n");
  assert.match(screen, /wild\.js folgt bisher nicht prettier/);
  assert.match(JSON.stringify(seen(a)[4].messages.at(-1)), /nicht formatieren.*SyntaxError/);
  assert.equal(await read(root, "notiz.txt"), "a  b");
  // undo and redo know the formatted text
  assert.deepEqual((await a.undo()).conflicts, []);
  assert.equal(await read(root, "tidy.js"), "a = 1\n");
  await a.redo();
  assert.equal(await read(root, "it's neu.js"), "x = 1\n");
});

test("formatter: asks once, a no lasts for the session, off means off, deny rules hold", async () => {
  savePrefs({ format: true });
  const w = (p: string) => call("write_file", { path: p, content: "x  =  1\n" });
  const run = async (answers: string[], opts = {}) => {
    const root = await js();
    const labels: string[] = [];
    const a = agent(root, [w("a.js"), w("b.js"), say()], { autoApprove: false, ask: async (_q, i) => (labels.push(i.label), answers.shift() ?? "?"), ...opts });
    await a.run("x", never());
    return { labels, a: await read(root, "a.js"), b: await read(root, "b.js") };
  };
  let r = await run(["i", "i"]);
  assert.deepEqual(r.labels, ["Write a.js?", "Formatierer prettier ausführen?"]);
  assert.deepEqual([r.a, r.b], ["x = 1\n", "x = 1\n"]);
  r = await run(["i", "n"]);
  assert.equal(r.labels.length, 2);
  assert.deepEqual([r.a, r.b], ["x  =  1\n", "x  =  1\n"]);
  r = await run(["i"], { rules: { allow: [], deny: ["*prettier*"] } });
  assert.deepEqual([r.labels.length, r.a], [1, "x  =  1\n"]);
  savePrefs({ format: false });
  r = await run(["i"], { formatters: { "*.js": "false" } });
  assert.deepEqual([r.labels.length, r.a], [1, "x  =  1\n"]);
});

test("formatter: own commands from the user's config only", async () => {
  await fs.writeFile(`${process.env.KODO_HOME}/config.json`, JSON.stringify({ formatters: { "*.sql, *.ddl": "tr a b < $FILE" } }));
  const root = await project({ "kodo.json": '{"formatters":{"*":"rm $FILE"}}' });
  const cfg = await loadConfig(root);
  assert.deepEqual(Object.keys(cfg.formatters!), ["*.sql, *.ddl"]);
  assert.match(cfg.warnings!.join(), /kodo\.json/);
  assert.equal((await findFormatter(root, `${root}/x/it's.ddl`, cfg.formatters!, false))?.write, `tr a b < 'x/it'\\''s.ddl'`);
  assert.equal(await findFormatter(root, `${root}/x.js`, cfg.formatters!, false), null);
  await fs.writeFile(`${process.env.KODO_HOME}/config.json`, '{"formatters":["x"]}');
  await assert.rejects(loadConfig(root), /formatters/);
});
