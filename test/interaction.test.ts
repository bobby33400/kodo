import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { agent, call, lastResult, never, project, provider, read, resetScreen, say, screen, server } from "./helpers.ts";
import { App } from "../src/app.ts";
import type { AskInfo } from "../src/agent.ts";
import { codeBlocks } from "../src/commands.ts";
import { cleanURL, discover, runSetup } from "../src/setup.ts";
import { droppedImage, editText, editorCommand } from "../src/external.ts";
import { toOpenAIMessages } from "../src/providers/openai.ts";
import { setLanguage } from "../src/i18n.ts";
import { loadConfig } from "../src/config.ts";
import { setActivePolicy } from "../src/policy.ts";
import type { AnthropicProvider } from "../src/providers/anthropic.ts";

setLanguage("de");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const seen = (a: any) => a.provider.seen;
/** answers questions in order and keeps them */
const asker = (answers: string[], log: AskInfo[] = []) => ({ log, ask: async (_q: string, i: AskInfo) => (log.push(i), answers.shift() ?? "") });

test("rewind: conversation back, files optional, text returns for editing", async () => {
  const root = await project({ "a.txt": "0" });
  const { ask, log } = asker(["j", "j", "2", "2"]);
  const a = agent(root, [say("r1"), call("write_file", { path: "a.txt", content: "1" }), say("r2"), call("write_file", { path: "b.txt", content: "2" }), say("r3"), say("neu")], { autoApprove: false, ask });
  const x = new App(a, root, {});
  let edited = "";
  x.onEditInput = (t) => (edited = t);
  for (const m of ["eins", "zwei", "drei"]) await x.handleInput(m);
  await x.handleInput("/rewind"); // second newest = "zwei", with files
  assert.match(log[2]!.options[1]!.text, /^zwei {2}\(danach Dateien/);
  assert.match(log[2]!.options[2]!.text, /^eins/);
  assert.equal(edited, "zwei");
  assert.deepEqual([await read(root, "a.txt"), await read(root, "b.txt")], ["0", null]);
  await x.handleInput("anders");
  const last = JSON.stringify(seen(a).at(-1).messages);
  assert.match(last, /eins.*r1.*anders/);
  assert.doesNotMatch(last, /zwei|drei|r2|r3/);
  assert.equal(a.turns.length, 2);
});

test("rewind keeps files on request, survives summaries, and can be cancelled", async () => {
  const root = await project();
  const { ask } = asker(["", "1", "1"]);
  const a = agent(root, [say("r1"), say("ZUSAMMENFASSUNG"), call("write_file", { path: "a.txt", content: "1" }), say("r2")], { ask });
  const x = new App(a, root, {});
  await x.handleInput("eins");
  await a.compact(never());
  a.addContext("ausgabe");
  await x.handleInput("zwei");
  await x.handleInput("/rewind");
  assert.equal(a.turns.length, 2); // cancelled
  await x.handleInput("/rewind");
  assert.equal(await read(root, "a.txt"), "1");
  assert.match(JSON.stringify(a.messages), /ZUSAMMENFASSUNG/);
  assert.doesNotMatch(JSON.stringify(a.messages), /zwei/);
  assert.deepEqual((a as any).pending, ["ausgabe"]); // shell output is attached again next time
});

test("plan: approval switches to build mode and the work starts", async () => {
  const root = await project();
  const { ask, log } = asker(["bitte mit Tests", "i"]);
  const a = agent(root, [call("write_file", { path: "x", content: "1" }), call("present_plan", { plan: "# Plan\n1. bauen" }), call("present_plan", { plan: "# Plan 2" }), call("write_file", { path: "x", content: "1" }), say("fertig"), say()], { autoApprove: false, ask });
  a.mode = "plan";
  resetScreen();
  await a.run("bau was", never());
  assert.match(screen, /# Plan\n1\. bauen/);
  assert.match(JSON.stringify(seen(a)[2].messages.at(-1)), /bitte mit Tests/);
  assert.equal(a.mode, "build");
  assert.match(JSON.stringify(seen(a)[3].messages.at(-1)), /Mode: build/);
  assert.equal(await read(root, "x"), "1"); // "i" also covers file changes
  assert.equal(log.length, 2);
  assert.deepEqual(a.flows.map((f) => f.items.at(-1)?.label).slice(2, 4), ["Deine Antwort zum Plan", "Deine Antwort zum Plan"]);
});

test("plan: declining waits, build mode refuses the tool, /go starts it", async () => {
  const root = await project();
  const a = agent(root, [call("present_plan", { plan: "P" }), say("ok"), say("los")], { ask: asker(["n"]).ask });
  a.mode = "plan";
  await a.run("x", never());
  assert.equal(a.mode, "plan");
  assert.match(lastResult(a), /Stop here/);
  const x = new App(a, root, {});
  await x.command("/go");
  assert.equal(a.mode, "build");
  assert.match(JSON.stringify(seen(a).at(-1).messages), /Setze den Plan jetzt um/);
  const b = agent(root, [call("present_plan", { plan: "P" }), say()]);
  await b.run("x", never());
  assert.match(lastResult(b), /Not in plan mode/);
});

test("questions: number, own text, aborted, nobody there", async () => {
  const q = { question: "Welche Datenbank?", options: ["Postgres", "SQLite\x1b[2J"] };
  const root = await project();
  const run = async (opts: object, signal = never()) => {
    const a = agent(root, [call("ask_user", q), say()], opts);
    await a.run("x", signal);
    return lastResult(a);
  };
  const { ask, log } = asker(["", "2"]);
  assert.match(await run({ ask }), /answered: SQLite/);
  assert.equal(log.length, 2); // empty answers are asked again
  assert.doesNotMatch(log[0]!.options[1]!.text, /\x1b/);
  assert.match(await run({ ask: asker(["MySQL"]).ask }), /answered: MySQL/);
  assert.match(await run({}), /Decide sensibly/);
  const ac = new AbortController();
  assert.match(await run({ ask: async () => (ac.abort(), "n") }, ac.signal), /Aborted/);
});

test("task list: kept while open, cleared when done, invalid ones refused", async () => {
  const root = await project();
  const t = (...s: string[]) => call("tasks", { tasks: s.map((status, i) => ({ title: `Schritt ${i}`, status })) });
  const a = agent(root, [t("in_progress", "pending"), say(), t("done", "done"), say(), say(), t("kaputt"), say()]);
  await a.run("1", never());
  assert.deepEqual(a.tasks.map((x) => x.status), ["in_progress", "pending"]);
  await a.run("2", never());
  assert.equal(a.tasks.length, 2);
  await a.run("3", never());
  assert.equal(a.tasks.length, 0);
  await a.run("4", never());
  assert.match(lastResult(a), /INVALID_INPUT/);
});

test("pictures: sent in both formats, shown in the data flow, removed when refused", async () => {
  const root = await project({ "text.png": "kein bild", "bin.dat": "a\0b" });
  await fs.writeFile(`${root}/bild.png`, PNG);
  const a = agent(root, [say(), call("read_file", { path: "bild.png" }), say()]);
  const x = new App(a, root, {});
  x.pictures.set("[Bild 1: b.png]", `${root}/bild.png`);
  await x.handleInput("was ist das? @bild.png [Bild 1: b.png]");
  const content = seen(a)[0].messages[0].content;
  assert.deepEqual(content.map((b: any) => b.type), ["text", "image", "image"]);
  assert.equal(content[1].source.data, PNG.toString("base64"));
  assert.deepEqual(a.flows[0]!.items.map((i) => i.label).slice(1), ["Nachricht", "Bild", "Bild"]);
  const oa = toOpenAIMessages("s", a.messages)[1] as any;
  assert.deepEqual(oa.content.map((p: any) => p.type), ["text", "image_url", "image_url"]);
  assert.match(oa.content[1].image_url.url, /^data:image\/png;base64,iVBOR/);
  await x.handleInput("weiter");
  assert.match(lastResult(a), /keine Textdatei/);
  resetScreen();
  await x.handleInput("@text.png");
  assert.match(screen, /kein lesbares Bild/);
  // a model without vision: clear message, and the next message works again
  const b = agent(root, []);
  b.provider = provider([Object.assign(new Error("image input not supported"), { status: 400 }), say()]);
  const y = new App(b, root, {});
  resetScreen();
  await y.handleInput("schau @bild.png");
  assert.match(screen, /versteht m keine Bilder/);
  await y.handleInput("ohne Bild");
  assert.doesNotMatch(JSON.stringify(seen(b).at(-1).messages), /"image"/);
});

test("code blocks: nested fences, indentation, language", () => {
  const b = codeBlocks("a\n```ts\nconst x = 1;\n```\n````md\n```\ninner\n```\n````\n- liste\n  ```sh\n  ls\n    -l\n  ```\nend `x`");
  assert.deepEqual(b, [{ lang: "ts", text: "const x = 1;" }, { lang: "md", text: "```\ninner\n```" }, { lang: "sh", text: "ls\n  -l" }]);
});

test("own editor: waits, private file, deleted afterwards", async () => {
  assert.equal(editorCommand({ EDITOR: "code -n" }), "code -n --wait");
  assert.equal(editorCommand({ VISUAL: "/usr/local/bin/subl -w", EDITOR: "vi" }), "/usr/local/bin/subl -w");
  assert.equal(editorCommand({}), "vi");
  const dir = await project({ "ed.sh": '#!/bin/sh\nstat -f %Lp "$1" > "$0.mode" 2>/dev/null || stat -c %a "$1" > "$0.mode"\necho "$1" > "$0.path"\necho "neu" >> "$1"\n' });
  await fs.chmod(`${dir}/ed.sh`, 0o755);
  delete process.env.VISUAL;
  process.env.EDITOR = `${dir}/ed.sh`;
  assert.equal(await editText("alt\n"), "alt\nneu");
  assert.equal((await read(dir, "ed.sh.mode"))!.trim(), "600");
  await assert.rejects(fs.stat((await read(dir, "ed.sh.path"))!.trim()));
  process.env.EDITOR = "/gibt/es/nicht";
  assert.equal(await editText("x"), null);
});

test("dropped files: only real pictures", async () => {
  const root = await project({ "mein bild (1).png": "x", "a.txt": "x" });
  assert.equal(droppedImage(`${root}/mein\\ bild\\ \\(1\\).png `), `${root}/mein bild (1).png`);
  assert.equal(droppedImage(`'${root}/mein bild (1).png'`), `${root}/mein bild (1).png`);
  for (const t of [`${root}/a.txt`, `${root}/fehlt.png`, "bild.png", "schau /a.png an", ""]) assert.equal(droppedImage(t), null);
});

// ------------------------------------------------------------------ setup

async function modelServer(o: { key?: string; models?: object[] | null; prefix?: string; tools?: boolean } = {}) {
  const log: { url: string; auth?: string; body: string }[] = [];
  const s = await server((q, r) => {
    let body = "";
    q.on("data", (d) => (body += d));
    q.on("end", () => {
      log.push({ url: q.url!, auth: q.headers.authorization, body });
      const json = (code: number, x: object) => (r.writeHead(code, { "content-type": "application/json" }), r.end(JSON.stringify(x)));
      if (!q.url!.startsWith(o.prefix ?? "/v1")) return json(404, {});
      if (o.key && q.headers.authorization !== `Bearer ${o.key}`) return json(401, {});
      if (q.url!.endsWith("/models")) return o.models === null ? json(404, {}) : json(200, { data: o.models ?? [{ id: "gross", context_length: 128000 }, { id: "klein" }] });
      if (o.tools === false) return json(400, { error: { message: "tools are not supported" } });
      r.writeHead(200, { "content-type": "text/event-stream" });
      r.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  return { ...s, log };
}
async function setup(answers: string[], config = "") {
  process.env.KODO_HOME = await project(config ? { "config.json": config } : {});
  const root = await project();
  const q = asker(answers);
  const a = agent(root, [], { ask: q.ask });
  const cfg = await loadConfig(root);
  resetScreen();
  const ok = await runSetup(a, root, cfg);
  const file = `${process.env.KODO_HOME}/config.json`;
  return { ok, a, log: q.log, file, saved: JSON.parse((await fs.readFile(file, "utf8").catch(() => "null"))), text: screen };
}

test("setup: finds /v1, lists models, tests, saves privately and is used at once", async () => {
  const s = await modelServer({ key: "geheim" });
  const r = await setup(["Firmen-KI", "5", "1", "Firmen KI!", `${s.url}/chat/completions`, "falsch", s.url, "geheim", "gross"], '// Notiz\n{"permissions":{"allow":["ls"]},"provider":{"alt":{"options":{"baseURL":"https://x","apiKey":"a"},"models":{"m":{}}}}}');
  assert.ok(r.ok);
  assert.equal(r.text.match(/Bitte mit ↑ ↓ wählen oder eine Nummer von 1 bis 4 tippen/g)!.length, 2); // asked again instead of giving up
  assert.match(r.text, /Key abgelehnt[\s\S]*gross antwortet/);
  assert.doesNotMatch(r.text, /geheim|falsch/); // keys never appear on screen
  assert.ok(r.log.filter((i) => /API-Key/.test(i.label)).every((i) => i.secret));
  assert.deepEqual(r.saved.provider["firmen-ki"], { name: "Firmen KI!", options: { baseURL: `${s.url}/v1`, apiKey: "geheim" }, models: { gross: { limit: { context: 128000 } } } });
  assert.deepEqual([r.saved.model, r.saved.permissions, !!r.saved.provider.alt], ["firmen-ki/gross", { allow: ["ls"] }, true]);
  assert.equal((await fs.stat(r.file)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(`${r.file}.bak`)).mode & 0o777, 0o600);
  assert.deepEqual([r.a.provider.endpoint, r.a.opts.model], [`${s.url}/v1`, "gross"]);
  s.close();
});

test("setup: server without model list, model without tools, cancelling, unencrypted address", async () => {
  const s = await modelServer({ models: null, tools: false, prefix: "/api" });
  let r = await setup(["1", "X", `${s.url}/api`, "k", "mein-modell", "1"]);
  assert.equal(r.ok, false);
  assert.match(r.text, /verrät seine Modelle nicht[\s\S]*keine Tools/);
  assert.equal(r.saved, null);
  r = await setup(["1", "X", `${s.url}/api`, "k", "mein-modell", "2"]);
  assert.equal(r.saved.model, "x/mein-modell");
  s.close();
  for (const answers of [[""], ["1", ""], ["1", "X", ""], ["1", "X", "https://a.example", ""]]) assert.deepEqual([(await setup(answers)).ok, (await setup(answers)).saved], [false, null]);
  r = await setup(["1", "X", "http://ki.intern/v1", "1", ""]);
  assert.match(r.text, /unverschlüsselt/);
  assert.equal(r.saved, null);
});

test("setup: key from an environment variable is stored by name only", async () => {
  const s = await modelServer({ key: "aus-env" });
  process.env.MEIN_TESTKEY = "aus-env";
  const r = await setup(["1", "X", `${s.url}/v1`, "env:GIBTSNICHT", `${s.url}/v1`, "env:MEIN_TESTKEY", "klein"]);
  assert.equal(r.saved.provider.x.options.apiKey, "{env:MEIN_TESTKEY}");
  assert.ok(r.ok);
  s.close();
});

test("setup under an admin policy only asks for the key", async () => {
  const s = await modelServer({ key: "k" });
  setActivePolicy({ source: "x", system: true, allowSessionStorage: false, allowHistory: false, denyCommands: [], providers: [{ id: "firma", name: "Firma", type: "openai-compatible", baseURL: `${s.url}/v1`, models: ["klein"], contextLimits: {} }] });
  const r = await setup(["k"]);
  setActivePolicy(null);
  assert.ok(r.ok);
  assert.equal(r.log.length, 1);
  assert.deepEqual(r.saved, { provider: { firma: { options: { apiKey: "k" } } } });
  s.close();
});

test("setup: Claude keeps its own interface; addresses are cleaned; redirects get no key", async () => {
  process.env.KODO_HOME = await project({ "config.json": '{"model":"claude/c","provider":{"claude":{"type":"anthropic","options":{"baseURL":"https://api.anthropic.com","apiKey":"k"},"models":{"c":{}}}}}' });
  const { resolveProvider } = await import("../src/providers/resolve.ts");
  const p = resolveProvider(undefined, undefined, await loadConfig(await project())).provider as AnthropicProvider;
  assert.deepEqual([p.name, p.endpoint], ["anthropic", "https://api.anthropic.com"]);
  assert.equal(cleanURL(" ki.example.com/v1/chat/completions/?x=1 "), "https://ki.example.com/v1");
  assert.throws(() => cleanURL("https://u:p@x.de"), /Zugangsdaten/);
  assert.throws(() => cleanURL("https://"), /gültige/);
  let got = "";
  const other = await server((q, r) => ((got = q.headers.authorization ?? "-"), r.end("{}")));
  const s = await server((_q, r) => (r.writeHead(302, { location: other.url }), r.end()));
  assert.ok("error" in (await discover(s.url, "geheim")));
  assert.equal(got, "");
  s.close();
  other.close();
});
