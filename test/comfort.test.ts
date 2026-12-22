/** "Always" with rules, live output, reading at the same time, /doctor and the version. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { execFileSync } from "node:child_process";
import { agent, call, lastResult, never, project, provider, read, resetScreen, say, screen } from "./helpers.ts";
import { Agent } from "../src/agent.ts";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { runDoctor } from "../src/doctor.ts";
import { judge, suggestRule } from "../src/permissions.ts";
import { setActivePolicy, type Policy } from "../src/policy.ts";
import { setLanguage } from "../src/i18n.ts";
import { newSession } from "../src/session.ts";
import { stripAnsi } from "../src/text.ts";
import { ALL_TOOLS } from "../src/tools.ts";
import { Transcript } from "../src/transcript.ts";
import { getSink, liveOutput, setSink, toolLine, toolResultLine } from "../src/ui.ts";
import { VERSION, isNewer, updateNote } from "../src/version.ts";

setLanguage("de");
const home = async () => (process.env.KODO_HOME = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-home-")));
await home();
const policy = (more: Partial<Policy> = {}): Policy => ({ source: "test", system: false, providers: [{ id: "p", name: "P", type: "openai-compatible", baseURL: "http://p1/v1", models: ["m"], contextLimits: {} }], allowSessionStorage: false, allowHistory: false, denyCommands: [], ...more });

test("suggested rules: only for harmless families, never for what the text does not show", () => {
  const yes: Record<string, string> = {
    "npm test": "npm test *", "npm test -- --watch=false": "npm test *", "npm run build": "npm run build *", "npx tsc --noEmit": "npx tsc *", "node --test test/a.test.ts": "node --test *",
    "python3 -m pytest -k x": "python3 -m pytest *", "go test ./...": "go test *", "cargo clippy": "cargo clippy *", "make test": "make test *", "git status": "git status *", "git diff HEAD~1": "git diff *",
    "cd sub/dir && npm test": "npm test *", "./gradlew test --info": "./gradlew test *",
  };
  for (const [command, rule] of Object.entries(yes)) assert.equal(suggestRule(command), rule, command);
  const no = ["rm x", "curl http://x", "node x.js", "npm install left-pad", "npm run deploy", "npm run db:reset", "npm publish", "make release", "git push", "git commit -m x", "git checkout .", "git diff --output=/tmp/x", "git -c core.pager=x status",
    "npm test && rm x", "npm test > out", "npm test | sh", "npm test; id", "npm test $(id)", "npm test &", "FOO=1 npm test", "sudo npm test", "cd .. && rm x", "cat .env", "ls ~/.ssh", "python3 -c 'x'", "bash -c 'npm test'", "npm", "", "docker run x", "find . -delete"];
  for (const command of no) assert.equal(suggestRule(command), null, command);
});

test("a suggested rule never allows more than it says", () => {
  for (const command of ["npm test", "git diff", "make test", "npx tsc"]) {
    const rules = { allow: [suggestRule(command)!], deny: [] };
    assert.equal(judge(`${command} --x y`, rules).kind, "allow");
    for (const trick of [`${command}; id`, `${command} && id`, `${command} | sh`, `${command} > x`, `${command} $(id)`, `${command} \`id\``, `${command}\nid`, `${command} & id`, `${command}x`, `x ${command}`, `cd / && ${command}`, `cd .. && ${command}`, `cd a/../.. && ${command}`, `cd ~ && ${command}`, `cd - && ${command}`, `cd $X && ${command}`, `cd "a b" && ${command}`])
      assert.equal(judge(trick, rules).kind, "ask", trick);
    assert.equal(judge(`cd sub && ${command}`, rules).kind, "allow");
  }
  const git = { allow: ["git *"], deny: [] };
  for (const risky of ["git diff --output=x", "git log --output x", "git -c alias.x=!id x", "git -C / status", "git diff --ext-diff", "git diff --no-index /etc/passwd x", "git diff -Oorder"]) assert.equal(judge(risky, git).kind, "ask", risky);
  assert.equal(judge("git log --oneline", git).kind, "allow");
  assert.equal(judge("cd sub", { allow: ["npm test *"], deny: [] }).kind, "ask"); // changing the folder alone allows nothing
  assert.equal(judge("npm test", { allow: ["npm test *"], deny: ["npm test *"] }).kind, "deny");
});

test("always: covers other arguments for the session; for good: also after a restart", async () => {
  const dir = await home();
  await fs.writeFile(`${dir}/config.json`, '{\n// mein Kommentar\n"model":"p/m","permissions":{"deny":["x *"]}}');
  const root = await project({ Makefile: "test:\n\t@echo lief $(X)\n" });
  const keys: string[] = [];
  const answers = ["a"];
  const make = (x: string) => call("bash", { command: `make test X=${x}` });
  const opts = { autoApprove: false, rules: { allow: [] as string[], deny: [] }, ask: async (_q: string, i: any) => (keys.push(i.options.map((o: any) => `${o.key} ${o.text}`).join(" | ")), answers.shift() ?? "n") };
  const a = agent(root, [make("1"), make("2"), say(), make("3"), say()], opts);
  await a.run("x", never());
  assert.deepEqual(keys, ["y Ja | a Immer: make test * | d Dauerhaft: make test * (auch nach einem Neustart) | n Nein"]);
  assert.match(lastResult(a), /lief 2/);
  assert.deepEqual((await loadConfig(root)).permissions!.allow, []);
  a.reset(); // /clear forgets it
  await a.run("x", never());
  assert.equal(keys.length, 2);

  answers.push("d");
  const b = agent(root, [make("4"), say()], opts);
  await b.run("x", never());
  const saved = await loadConfig(root);
  assert.deepEqual(saved.permissions, { allow: ["make test *"], deny: ["x *"] });
  assert.equal(saved.model, "p/m");
  assert.match((await fs.readFile(`${dir}/config.json.bak`, "utf8")), /mein Kommentar/);
  assert.equal((await fs.stat(`${dir}/config.json`)).mode & 0o777, 0o600);
});

test("commands without a rule keep the exact \"always\"; \"d\" is feedback there", async () => {
  const root = await project();
  const keys: string[] = [];
  const run = (n: string) => call("bash", { command: `echo ${n}` });
  const a = agent(root, [run("1"), run("1"), run("2"), say()], { autoApprove: false, ask: async (_q, i) => (keys.push(i.options.map((o) => o.key).join("")), keys.length === 1 ? "a" : "d") });
  await a.run("x", never());
  assert.deepEqual(keys, ["yan", "yan"]);
  assert.match(lastResult(a), /schreibt: d/);
});

test("saving fails: allowed for the session, and the user is told", async () => {
  process.env.KODO_HOME = "/dev/null/x";
  const root = await project({ Makefile: "test:\n\t@echo ok\n" });
  resetScreen();
  const a = agent(root, [call("bash", { command: "make test" }), call("bash", { command: "make test A=1" }), say()], { autoApprove: false, ask: async () => "d" });
  await a.run("x", never());
  assert.match(screen, /nur für diese Sitzung/);
  assert.match(lastResult(a), /ok/);
  await home();
});

test("live output: grows in its place and is replaced by the result", async () => {
  const before = getSink();
  const t = new Transcript();
  setSink(t);
  const rows = () => t.lines.flatMap((_, i) => t.rows(i, 80, 214)).map((r) => stripAnsi(r).trim()).filter(Boolean);
  try {
    toolLine("bash", "npm test");
    const live = liveOutput();
    live("eins\nzw");
    assert.deepEqual(rows(), ["▸ Bash  npm test", "⎿ eins", "zw"]);
    live("ei\n\x1b[32mdrei\x1b[0m\n10%\r50%\r99%");
    assert.deepEqual(rows(), ["▸ Bash  npm test", "⎿ eins", "zwei", "drei", "99%"]);
    for (let i = 0; i < 50; i++) live(`\nz${i}`);
    assert.deepEqual(rows(), ["▸ Bash  npm test", "⎿ z45", "z46", "z47", "z48", "z49"]);
    toolResultLine("fertig\n[exit 0]", false, "bash");
    assert.deepEqual(rows(), ["▸ Bash  npm test · 1 Zeile", "⎿ fertig"]);
    // with a preview in between it gets its own block
    toolLine("bash", "x");
    t.write("    $ x\n");
    const second = liveOutput();
    second("a\n");
    second("b\n");
    toolResultLine("a\nb\n[exit 1]", false, "bash");
    assert.deepEqual(rows().slice(2), ["▸ Bash  x", "$ x", "⎿ exit 1", "⎿ a", "b"]);
    // aborted without a result: the next call starts fresh
    toolLine("bash", "y");
    liveOutput()("hängt");
    toolLine("read_file", "a.txt");
    toolResultLine("     1\tx", false, "read_file");
    assert.deepEqual(rows().slice(-3), ["▸ Bash  y", "⎿ hängt", "▸ Read  a.txt · 1 Zeile"]);
    t.clear();
    liveOutput()("danach");
    assert.deepEqual(rows(), ["⎿ danach"]);
  } finally {
    setSink(before);
  }
});

test("live output of a real command arrives before it ends", async () => {
  const root = await project();
  const seen: string[] = [];
  const before = getSink();
  setSink({ write() {}, live: (r) => void seen.push(r.lines.join("|")) });
  try {
    await agent(root, [call("bash", { command: "echo eins; sleep 0.2; echo zwei" }), say()]).run("x", never());
  } finally {
    setSink(before);
  }
  assert.deepEqual(seen, ["eins", "eins|zwei"]);
});

test("reads run at the same time, stay in order, and never overtake a change", async () => {
  const root = await project({ "a.txt": "alt", "b.txt": "b", ".env": "K=geheim" });
  const tool = ALL_TOOLS.find((t) => t.name === "read_file")!;
  const original = tool.run;
  let running = 0;
  let most = 0;
  tool.run = async (i, ctx) => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, i.path === "a.txt" ? 40 : 5));
    running--;
    return original(i, ctx);
  };
  const all = (...calls: any[]) => ({ content: calls.flatMap((c) => c.content), stopReason: "tool_use" });
  const r = (path: string) => call("read_file", { path });
  try {
    const asked: string[] = [];
    const a = agent(root, [all(r("a.txt"), r("b.txt"), r("fehlt"), call("write_file", { path: "a.txt", content: "neu" }), r("a.txt"), r(".env"), r("b.txt"), r("../x"), call("read_file", {})), say()], { ask: async (_q, i) => (asked.push(i.label), "n") });
    await a.run("x", never());
    assert.equal(most, 3);
    const got = (a.messages.at(-2) as any).content.map((x: any) => x.content as string);
    const expected = [/alt/, /\tb/, /ENOENT/, /Geschrieben/, /neu/, /abgelehnt/, /\tb/, /außerhalb/, /INVALID_INPUT/];
    expected.forEach((re, i) => assert.match(got[i], re));
    assert.equal(asked.length, 1);
    assert.doesNotMatch(JSON.stringify(a.messages), /geheim/);
  } finally {
    tool.run = original;
  }
});

test("search: same hits in the same order as before, limits and secrets included", async () => {
  const files: Record<string, string> = { ".env": "treffer", "bin.dat": "a\0treffer", "leer.txt": "" };
  for (let i = 0; i < 200; i++) files[`d${i % 7}/f${String(i).padStart(3, "0")}.${i % 2 ? "ts" : "js"}`] = `x\ntreffer ${i}\n`;
  const grep = ALL_TOOLS.find((t) => t.name === "grep")!;
  for (const git of [true, false]) {
    const root = await project(files, git);
    await fs.symlink("/etc/hosts", `${root}/link.txt`);
    const run = (input: object) => grep.run(input, { root, signal: never() });
    const text = await run({ pattern: "treffer \\d+", include: "**/*.ts" });
    const lines = text.split("\n").filter((l) => l && !l.startsWith("["));
    assert.equal(lines.length, 100);
    if (git) assert.deepEqual(lines, [...lines].sort());
    assert.match(lines[0]!, /^d\d\/f\d+\.ts:2: treffer \d+$/);
    assert.match(await run({ pattern: "treffer" }), /\[1 geschützte/);
    assert.equal((await run({ pattern: "." })).split("\n").filter((l) => !l.startsWith("[") && l).length, 300);
    assert.match(await run({ pattern: "gibtesnicht" }), /^Keine Treffer/);
  }
});

const doctor = async (extra: object, script: unknown[] = [say("OK")], p: Policy | null = null) => {
  const root = await project({ "a.txt": "1" }, true);
  const model = provider(script, { ...extra });
  const a = new Agent(newSession(root, "m"), { provider: model, model: "m", effort: "high", autoApprove: false });
  setActivePolicy(p);
  resetScreen();
  try {
    return { fine: await runDoctor(a, await loadConfig(root), root, never()), text: screen, a, model };
  } finally {
    setActivePolicy(null);
  }
};

test("/doctor: all fine, and the request holds none of the user's data", async () => {
  const { fine, text, a, model } = await doctor({});
  assert.equal(fine, true);
  assert.match(text, new RegExp(`KODO ${VERSION.replaceAll(".", "\\.")}`));
  assert.match(text, /✓ Modell antwortet nach [\d.]+ s: P1 · m · http:\/\/p1\/v1/);
  assert.match(text, /✓ Git-Projekt/);
  assert.equal(JSON.stringify(model.seen[0].messages), '[{"role":"user","content":[{"type":"text","text":"Reply with OK. Do not call a tool."}]}]');
  assert.equal(a.flows[0]!.purpose, "Test");
  assert.equal(a.messages.length, 0);
});

test("/doctor: names the problem and what to do", async () => {
  let r = await doctor({ describeError: () => "Key ungültig" }, [new Error("401")]);
  assert.equal(r.fine, false);
  assert.match(r.text, /✗ Modell antwortet nicht[\s\S]*→ Key ungültig[\s\S]*kodo setup[\s\S]*1 Problem/);
  r = await doctor({}, [new Error("down")]);
  assert.match(r.text, /→ down/);
  r = await doctor({}, [say("OK")], policy({ providers: [{ ...policy().providers[0]!, models: ["anderes"] }] }));
  assert.match(r.text, /✗[\s\S]*nicht freigegeben/);
  assert.equal(r.model.seen.length, 0); // the policy also holds for the test
  resetScreen();
  assert.equal(await runDoctor(null, {}, await project(), never(), "Key fehlt"), false);
  assert.match(screen, /✗ Key fehlt[\s\S]*kodo setup[\s\S]*⚠ Kein Git-Projekt/);
});

test("version: --version, comparison, and a note only the admin can trigger", async () => {
  assert.equal(execFileSync("node", ["bin/kodo.js", "--version"], { encoding: "utf8" }).trim(), VERSION);
  assert.equal(execFileSync("node", ["bin/kodo.js", "-v"], { encoding: "utf8" }).trim(), VERSION);
  assert.deepEqual([isNewer("0.10.0", "0.9.9"), isNewer("1.0.0", "1.0.0"), isNewer("0.9.0", "0.10.0"), isNewer("1.0", "0.9.9")], [true, false, false, true]);
  assert.equal(updateNote(null), null);
  assert.equal(updateNote(policy({ latestVersion: VERSION })), null);
  assert.match(updateNote(policy({ latestVersion: "99.0.0", updateInfo: "Paket im Teamordner" }))!, /KODO 99\.0\.0 ist verfügbar, du hast .*\. Paket im Teamordner$/);
});

test("the new entries are in the menus of both languages", async () => {
  const x = new App(agent(await project(), []), await project(), {});
  assert.equal(x.suggestions("/doc")!.items[0]!.value, "/doctor");
  assert.equal(await read(process.env.KODO_HOME!, "config.json"), null);
});
