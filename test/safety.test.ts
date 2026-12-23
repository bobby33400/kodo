import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { agent, call, lastResult, never, project, provider, read, resetScreen, say, screen, server, until } from "./helpers.ts";
import { ALL_TOOLS } from "../src/tools.ts";
import { PolicyError, directFetch, guardedFetch, policyExists } from "../src/policy.ts";
import { OpenAIProvider } from "../src/providers/openai.ts";
import { AnthropicProvider } from "../src/providers/anthropic.ts";
import { isSensitive, clean } from "../src/safety.ts";
import { runCommand } from "../src/exec.ts";
import { expandMentions } from "../src/files.ts";

const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name)!;

test("an admin policy that cannot be read is never taken for none", async () => {
  const dir = await project({ "ok/policy.json": "{}", "leer/x": "", datei: "" });
  const at = (folder: string) => policyExists(`${dir}/${folder}/policy.json`);
  assert.deepEqual([at("ok"), at("leer"), at("fehlt")], [true, false, false]);
  // links to a drive that is not there, for the folder or the file
  await fs.symlink("/gibt/es/nicht", `${dir}/ordnerlink`);
  await fs.symlink("/gibt/es/nicht.json", `${dir}/leer/policy.json`);
  // "cp policy.json /etc/kodo" without creating the folder first
  for (const broken of ["ordnerlink", "leer", "datei"]) assert.throws(() => at(broken), PolicyError, broken);
  if (process.getuid!() === 0) return; // root may read everything
  await fs.chmod(`${dir}/ok`, 0o600);
  assert.throws(() => at("ok"), /kann nicht gelesen werden: EACCES.*kodo startet nicht/);
  await fs.chmod(`${dir}/ok`, 0o700);
});

test("redirects never carry the prompt to another server", async () => {
  let leaked = "";
  const other = await server((q, r) => { q.on("data", (d) => (leaked += d)); q.on("end", () => r.end("{}")); });
  for (const code of [301, 302, 303, 307, 308]) {
    const ok = await server((q, r) => { q.resume(); r.writeHead(code, { location: other.url + "/x" }); r.end(); });
    for (const f of [guardedFetch(ok.url + "/v1"), directFetch]) {
      await assert.rejects(f(ok.url + "/v1/chat", { method: "POST", body: "CODE" }), /weiterleiten/);
    }
    // through the real SDK clients as well
    const args = { model: "m", effort: "low", effortExplicit: false, system: "s", tools: [], messages: [{ role: "user", content: [{ type: "text", text: "CODE" }] }] } as any;
    const ui = { thinkingStart() {}, thinking() {}, textStart() {}, text() {}, toolStart() {}, notice() {} };
    if (code === 307) {
      await assert.rejects(new OpenAIProvider({ baseURL: ok.url + "/v1", apiKey: "k" }).complete(args, ui, never()));
      await assert.rejects(new AnthropicProvider({ baseURL: ok.url, apiKey: "k" }).complete(args, ui, never()));
    }
    ok.close();
  }
  other.close();
  assert.equal(leaked, "");
});

test("symlinks cannot leave the project", async () => {
  const outside = await project({ "secret.txt": "OUT" });
  const root = await project({ "a.txt": "in" });
  await fs.symlink(outside, `${root}/link`);
  await fs.symlink(`${outside}/missing.txt`, `${root}/dangling`);
  await fs.symlink(`${root}/a.txt`, `${root}/inner`);
  const ctx = { root, signal: never() };
  for (const [name, input] of [
    ["read_file", { path: "link/secret.txt" }], ["list_dir", { path: "link" }], ["grep", { pattern: "O", path: "link" }], ["glob", { pattern: "*", path: "link" }],
    ["write_file", { path: "link/new/x.txt", content: "x" }], ["write_file", { path: "dangling", content: "x" }], ["edit_file", { path: "link/secret.txt", old_string: "OUT", new_string: "x" }],
  ] as const) await assert.rejects(tool(name).run(input, ctx), /Projekt|Leere/, `${name} ${JSON.stringify(input)}`);
  assert.deepEqual(await fs.readdir(outside), ["secret.txt"]);
  assert.match(await tool("read_file").run({ path: "inner" }, ctx), /in/);
  assert.deepEqual((await expandMentions(root, "see @link/secret.txt")).attached, []);
});

test("secret files need explicit approval, even with --yolo", async () => {
  const root = await project({ ".env": "PW=1", "a.txt": "PW here" });
  await fs.symlink(`${root}/.env`, `${root}/harmless.txt`);
  for (const path of [".env", "harmless.txt"]) {
    const a = agent(root, [call("read_file", { path }), say()]);
    await a.run("x", never());
    assert.match(lastResult(a), /Nicht erlaubt/);
  }
  let asked = "";
  const b = agent(root, [call("read_file", { path: ".env" }), say()], { ask: async (_q, i) => ((asked = i.label), "j") });
  await b.run("x", never());
  assert.match(asked, /Geheime Datei/);
  assert.match(lastResult(b), /PW=1/);
  const hits = await tool("grep").run({ pattern: "PW" }, { root, signal: never() });
  assert.match(hits, /a\.txt/);
  assert.doesNotMatch(hits, /PW=1/);
  assert.match(hits, /geschützte Datei/);
  for (const f of [".env.local", "certs/server.key", "home/.ssh/config", ".git/config", ".npmrc", "x/ID_RSA"]) assert.ok(isSensitive(f), f);
  for (const f of [".env.example", "src/keyboard.ts", "tokens.ts", ".gitignore", ".kodo/commands/a.md"]) assert.ok(!isSensitive(f), f);
});

test("command files cannot attach secrets, typed mentions can", async () => {
  const root = await project({ ".env": "PW=1" });
  assert.doesNotMatch((await expandMentions(root, "use @.env", false)).text, /PW=1/);
  assert.match((await expandMentions(root, "use @.env")).text, /PW=1/);
});

test("commands do not see keys from the environment", async () => {
  process.env.FAKE_API_KEY = "sk-1"; process.env.CUSTOM_VAR = "hidden"; process.env.GH_TOKEN_X = "pass"; process.env.PLAIN = "ok";
  const root = await project();
  const a = agent(root, [call("bash", { command: 'echo "[$FAKE_API_KEY|$CUSTOM_VAR|$GH_TOKEN_X|$PLAIN|${PATH:+path}]"' }), say()], { hiddenEnv: ["CUSTOM_VAR"], passEnv: ["GH_TOKEN_X"] });
  await a.run("x", never());
  assert.match(lastResult(a), /\[\|\|pass\|ok\|path\]/);
});

test("timeouts and aborts end the whole process tree", async () => {
  const root = await project();
  let t = Date.now();
  const r = await runCommand("(sleep 3; echo late > late.txt) ; echo done", { cwd: root, signal: never(), timeoutMs: 300 });
  assert.ok(r.timedOut && Date.now() - t < 2800);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  t = Date.now();
  assert.ok((await runCommand("(sleep 3; echo late > late.txt); echo x", { cwd: root, signal: ac.signal })).aborted && Date.now() - t < 2800);
  t = Date.now();
  const bg = await runCommand("sleep 5 & echo started", { cwd: root, signal: never(), timeoutMs: 4000 });
  assert.ok(bg.background && bg.code === 0 && Date.now() - t < 4500);
  await new Promise((r) => setTimeout(r, 3200));
  assert.equal(await read(root, "late.txt"), null);
});

test("long output keeps its end, umlauts survive", async () => {
  const root = await project();
  const a = agent(root, [call("bash", { command: "for i in $(seq 1 20000); do echo zeile-ü-$i; done; echo LETZTE; exit 3" }), say()]);
  await a.run("x", never());
  assert.match(lastResult(a), /LETZTE\n\[exit 3\]$/);
  assert.doesNotMatch(lastResult(a), /\ufffd/);
});

test("data flow lists everything a destination has not received yet", async () => {
  const root = await project();
  const file = (n: string) => `q\n\n<file path="${n}">\ncode\n</file>`;
  const labels = (a: any) => a.flows.at(-1).items.map((i: any) => i.label).join(", ");
  const a = agent(root, [new Error("down"), say(), say()]);
  await assert.rejects(a.run(file("one.ts"), never()));
  assert.equal(a.flows[0]!.delivered, false);
  await a.run(file("two.ts"), never());
  assert.match(labels(a), /one\.ts/); // not delivered the first time
  assert.match(labels(a), /two\.ts/);
  await a.run("next", never());
  assert.equal(labels(a), "Nachricht");
  a.provider = provider([say(), say()], { label: "P2", endpoint: "http://p2/v1" });
  await a.run("go", never());
  assert.match(labels(a), /Systemprompt.*one\.ts.*two\.ts.*bisherige KI-Antworten/);
  // a failed summary must not hide later content
  a.provider = provider([new Error("down"), say()], { label: "P2", endpoint: "http://p2/v1" });
  await assert.rejects(a.compact(never()));
  await a.run(file("three.ts"), never());
  assert.match(labels(a), /three\.ts/);
});

test("control characters cannot disguise what is being approved", async () => {
  assert.doesNotMatch(clean("a\x1b[2Kb\rc\u202Ed"), /[\x1b\r\u202e]/);
  const root = await project();
  resetScreen();
  const long = "echo " + "a".repeat(200) + " && touch END-OF-COMMAND";
  await agent(root, [call("bash", { command: long }), say()], { autoApprove: false, ask: async () => "n" }).run("x", never());
  assert.match(screen, /END-OF-COMMAND/); // the whole command is visible before the answer
});

test("an aborted answer is marked and its unfinished tool calls never run; a cut connection is noticed", async () => {
  const root = await project();
  let mode = "hang";
  const s = await server((q, r) => {
    q.resume();
    r.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object) => r.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    send({ content: "Anfang" });
    send({ tool_calls: [{ index: 0, id: "x", function: { name: "bash", arguments: '{"command":"touch ran"}' } }] });
    if (mode === "cut") r.end();
  });
  const p = new OpenAIProvider({ baseURL: s.url + "/v1", apiKey: "k" });
  const a = agent(root, [], { provider: p });
  const ac = new AbortController();
  resetScreen();
  void until(() => /Anfang[\s\S]*Bash/.test(screen)).then(() => ac.abort());
  await a.run("x", ac.signal);
  assert.match(screen, /abgebrochen/);
  assert.equal(await read(root, "ran"), null);
  assert.deepEqual((a.messages.at(-1)!.content as any[]).map((b) => b.type), ["text"]);
  mode = "cut";
  await assert.rejects(agent(root, [], { provider: p }).run("x", never()), /mitten in der Antwort/);
  assert.equal(await read(root, "ran"), null);
  s.close();
});
