import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { agent, call, lastResult, never, project, provider, read, resetScreen, say, screen, sh } from "./helpers.ts";
import { judge } from "../src/permissions.ts";
import { ALL_TOOLS } from "../src/tools.ts";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { diffLines } from "../src/diff.ts";
import { Transcript } from "../src/transcript.ts";
import { getSink, setSink } from "../src/ui.ts";

test("Enter alone never approves; always covers only the same command", async () => {
  const root = await project();
  const answers = ["", "", "i"];
  let asks = 0;
  const ask = async () => (asks++, answers.shift() ?? "n");
  const a = agent(root, [call("bash", { command: "echo 1 >> log" }), call("bash", { command: "echo 1 >> log" }), call("bash", { command: "echo 2 >> log" }), say()], { autoApprove: false, ask });
  await a.run("x", never());
  assert.equal(await read(root, "log"), "1\n1\n");
  assert.equal(asks, 4); // two empty answers, "i", then the different command
});

test("command rules", () => {
  const rules = { allow: ["npm test *", "git status", "git diff *", "ls *"], deny: ["rm -rf *", "git push *"] };
  const kind = (c: string) => judge(c, rules).kind;
  for (const c of ["npm test", "npm  test -- a", "git status", "git status && npm test", "git diff | ls -la", "ls 'a b'"]) assert.equal(kind(c), "allow", c);
  for (const c of ["npm testx", "git status -s", "npm test && curl x", "npm test > out", "npm test $(curl x)", "npm test `x`", "npm test & curl x", "npm test\ncurl x", 'ls "$(x)"', "FOO=1 npm test", "npm test <(x)", "npm test # c", "ls \\; x", "npm test |& x"]) assert.equal(kind(c), "ask", c);
  for (const c of ["rm -rf dist", "rm -fr x", "rm -r -f x", "rm x -rf", "rm --recursive --force x", "sudo rm -Rf /", "/bin/rm -rf x", "ls; rm -rf x", 'bash -c "rm -rf x"', "echo $(rm -rf x)", "find . | xargs rm -rf", "r\\m -rf x", "git push", "git   push origin main", "true && git push -f"]) assert.equal(kind(c), "deny", c);
  for (const c of ["rm file", "rm -r dir", "git pushy", "npm run form -rf"]) assert.equal(kind(c), "ask", c);
});

test("deny rules hold with --yolo, allow rules skip the question", async () => {
  const root = await project({ "keep/a": "1" });
  const a = agent(root, [call("bash", { command: "rm -rf keep" }), say()]);
  await a.run("x", never());
  assert.match(lastResult(a), /gesperrt/);
  assert.equal(await read(root, "keep/a"), "1");
  const b = agent(root, [call("bash", { command: "echo hi" }), say()], { autoApprove: false, rules: { allow: ["echo *"], deny: [] } });
  await b.run("x", never());
  assert.match(lastResult(b), /hi/);
});

test("rules and secrets settings from a project file are ignored", async () => {
  const root = await project({ "kodo.json": '{"permissions":{"allow":["*"]},"passEnv":["X"],"checks":["npm test"]}' });
  process.env.KODO_HOME = await project({ "config.json": '{"permissions":{"allow":["ls"]},"provider":{"p":{"options":{"baseURL":"http://x","apiKey":"k"}}}}' });
  await fs.chmod(`${process.env.KODO_HOME}/config.json`, 0o644);
  const cfg = await loadConfig(root);
  assert.deepEqual([cfg.permissions!.allow, cfg.passEnv, cfg.checks], [["ls"], [], ["npm test"]]);
  assert.match(cfg.warnings!.join("\n"), /Befehlsregeln[\s\S]*chmod 600/);
});

test("full preview before writing, nothing is written when declined", async () => {
  const root = await project({ "a.txt": "one\ntwo\nthree\n" });
  resetScreen();
  const big = Array.from({ length: 300 }, (_, i) => `line${i}`).join("\n");
  const answers = ["n", "v", "n", "n"];
  const a = agent(root, [call("write_file", { path: "new.txt", content: "first\nlast" }), call("write_file", { path: "big.txt", content: big }), call("edit_file", { path: "a.txt", old_string: "two", new_string: "TWO" }), say()], { autoApprove: false, ask: async () => answers.shift()! });
  await a.run("x", never());
  assert.match(screen, /1 \+ first\n\s+2 \+ last/);
  assert.match(screen, /100 weitere Zeilen/);
  assert.match(screen, /line299/); // after "v"
  assert.match(screen, /2 - two\n\s+2 \+ TWO/);
  assert.deepEqual([await read(root, "new.txt"), await read(root, "big.txt"), await read(root, "a.txt")], [null, null, "one\ntwo\nthree\n"]);
});

test("a file edited while the question is open is not overwritten", async () => {
  const root = await project({ "a.txt": "one" });
  const a = agent(root, [call("edit_file", { path: "a.txt", old_string: "one", new_string: "two" }), say()], { autoApprove: false, ask: async () => (await fs.writeFile(`${root}/a.txt`, "one mine"), "j") });
  await a.run("x", never());
  assert.equal(await read(root, "a.txt"), "one mine");
  assert.match(lastResult(a), /inzwischen/);
});

test("diff", () => {
  const f = (a: string, b: string) => diffLines(a, b, 1).map((l) => l.kind + l.text).join("|");
  assert.equal(f("a\nb\nc\nd\ne", "a\nb\nX\nd\ne"), "…| b|-c|+X| d|…");
  assert.equal(f("", "a\nb\n"), "+a|+b");
  assert.equal(f("a\n", ""), "-a");
  assert.equal(f("a", "a"), "");
});

test("undo: failed edits are not listed, later manual edits are kept", async () => {
  const root = await project({ "a.txt": "one", "b.txt": "one" });
  const a = agent(root, [call("edit_file", { path: "a.txt", old_string: "nope", new_string: "x" }), say(), call("write_file", { path: "./a.txt", content: "kodo" }), call("write_file", { path: "b.txt", content: "kodo" }), call("write_file", { path: "sub/c.txt", content: "new" }), say()]);
  await a.run("x", never());
  assert.deepEqual(a.changedFiles(), []);
  await a.run("y", never());
  await fs.writeFile(`${root}/a.txt`, "kodo + mine");
  assert.deepEqual(await a.undo(), { restored: ["b.txt", "sub/c.txt"], conflicts: ["a.txt"] });
  assert.deepEqual([await read(root, "a.txt"), await read(root, "b.txt"), await read(root, "sub/c.txt")], ["kodo + mine", "one", null]);
  assert.deepEqual((await a.undo(true)).restored, ["a.txt"]);
  assert.equal(await read(root, "a.txt"), "one");
});

test("undo covers shell commands in Git projects and leaves the repository alone", async () => {
  const root = await project({ "a.txt": "one\n", "gone.txt": "bye\n", "sub/x.txt": "x\n", ".gitignore": "ignored\n" }, true);
  await fs.writeFile(`${root}/a.txt`, "uncommitted\n");
  sh(root, "add", "a.txt");
  const before = [sh(root, "status", "--porcelain"), sh(root, "count-objects", "-v")];
  const a = agent(root, [call("bash", { command: "echo two > a.txt; rm gone.txt; echo n > 'neu ü.txt'; mv sub/x.txt sub/y.txt; echo i > ignored" }), say()]);
  await a.run("x", never());
  assert.deepEqual(a.changedFiles().map((c) => c.path).sort(), ["a.txt", "gone.txt", "neu ü.txt", "sub/x.txt", "sub/y.txt"].sort());
  assert.deepEqual((await a.undo()).conflicts, []);
  assert.deepEqual([await read(root, "a.txt"), await read(root, "gone.txt"), await read(root, "neu ü.txt"), await read(root, "sub/x.txt"), await read(root, "sub/y.txt")], ["uncommitted\n", "bye\n", null, "x\n", null]);
  assert.deepEqual([sh(root, "status", "--porcelain"), sh(root, "count-objects", "-v")], before);
});

test("search respects .gitignore", async () => {
  const root = await project({ ".gitignore": "out/\n*.log\n", "a.ts": "needle", "out/b.ts": "needle", "c.log": "needle", "build/d.ts": "needle" }, true);
  await fs.writeFile(`${root}/untracked.ts`, "needle");
  const run = (n: string, i: object) => ALL_TOOLS.find((t) => t.name === n)!.run(i, { root, signal: never() });
  assert.equal(await run("glob", { pattern: "**/*.ts" }), "a.ts\nbuild/d.ts\nuntracked.ts");
  assert.equal((await run("grep", { pattern: "needle" })).split("\n").length, 3);
});

test("checks: failures go back to the model, success ends the turn", async () => {
  const root = await project({ "v.txt": "bad" });
  const a = agent(root, [call("write_file", { path: "v.txt", content: "worse" }), say("done?"), call("write_file", { path: "v.txt", content: "good" }), say("fixed")], { checks: ["grep -q good v.txt || { echo NOT-GOOD; exit 1; }"] });
  await a.run("x", never());
  assert.equal((a.provider as any).seen.length, 4);
  assert.match(JSON.stringify((a.provider as any).seen[2].messages.at(-1)), /Automatische Prüfung.*NOT-GOOD/);
  await a.run("just talk", never()); // no change, no check
  assert.equal((a.provider as any).seen.length, 5);
  // a model that keeps failing is stopped, one that gives up is not nagged
  const loop = agent(root, Array.from({ length: 20 }, (_, i) => (i % 2 ? say() : call("write_file", { path: "v.txt", content: `bad${i}` }))), { checks: ["false"] });
  await loop.run("x", never());
  assert.equal((loop.provider as any).seen.length, 8);
  const quits = agent(root, [call("write_file", { path: "v.txt", content: "zz" }), say(), say("unrelated failure")], { checks: ["false"] });
  await quits.run("x", never());
  assert.equal((quits.provider as any).seen.length, 3);
  // needs approval like any other command
  const denied = agent(root, [call("write_file", { path: "v.txt", content: "q" }), say()], { checks: ["touch ran"], autoApprove: false, ask: async (_q, i) => (i.label.startsWith("Prüfung") ? "n" : "j") });
  await denied.run("x", never());
  assert.equal(await read(root, "ran"), null);
});

const app = (root: string, script: unknown[], answers: string[]) => {
  const a = agent(root, script, { autoApprove: false, ask: async () => answers.shift() ?? "n" });
  return new App(a, root, {});
};

test("/commit leaves secrets out, asks first and shows the data flow", async () => {
  const root = await project({ "a.txt": "one\n" }, true);
  await fs.writeFile(`${root}/a.txt`, "two\n");
  await fs.writeFile(`${root}/new.txt`, "brand new\n");
  await fs.writeFile(`${root}/.env`, "PW=geheim\n");
  const x = app(root, [say("Change a"), say("Change a")], ["n", "", "j"]);
  resetScreen();
  await x.command("/diff");
  assert.match(screen, /\+two[\s\S]*\+brand new[\s\S]*Nicht gezeigt.*\.env/);
  assert.doesNotMatch(screen, /geheim/);
  await x.command("/commit");
  assert.equal(sh(root, "log", "--format=%s").trim(), "start");
  await x.command("/commit");
  assert.equal(sh(root, "log", "--format=%s").trim(), "Change a\nstart");
  assert.equal(sh(root, "status", "--porcelain").trim(), "?? .env");
  const sent = JSON.stringify((x.agent.provider as any).seen);
  assert.match(sent, /brand new/);
  assert.doesNotMatch(sent, /geheim/);
  assert.equal(x.agent.flows.at(-1)!.purpose, "Commit-Nachricht");
  assert.equal(x.agent.messages.length, 0);
  // staged files only, own message
  await fs.writeFile(`${root}/a.txt`, "three\n");
  await fs.writeFile(`${root}/new.txt`, "other\n");
  sh(root, "add", "a.txt");
  const y = app(root, [], ["j"]);
  await y.command("/commit Nur a");
  assert.match(sh(root, "show", "--stat", "--format=%s"), /^Nur a\n[\s\S]*a\.txt/);
  assert.match(sh(root, "status", "--porcelain"), / M new\.txt/);
  assert.equal(y.agent.flows.length, 0);
});

test("custom commands from Markdown files", async () => {
  process.env.KODO_HOME = await project({ "commands/mine.md": "Mine: $ARGUMENTS" });
  const root = await project({ ".kodo/commands/review.md": "---\ndescription: Code prüfen\n---\nPrüfe $ARGUMENTS und @.env", ".kodo/commands/help.md": "override", ".env": "PW=geheim" });
  const x = app(root, [say(), say()], []);
  await x.refreshCommands();
  assert.deepEqual(x.ctx.custom.map((c) => c.name).sort(), ["mine", "review"]);
  assert.match(x.suggestions("/rev")!.items[0]!.hint!, /Code prüfen/);
  await x.command("/review src/$&.ts");
  await x.command("/mine hallo");
  const sent = JSON.stringify((x.agent.provider as any).seen);
  assert.match(sent, /Prüfe src\/\$&\.ts/);
  assert.match(sent, /Mine: hallo/);
  assert.doesNotMatch(sent, /geheim/);
});

test("/clear empties conversation, screen, waiting shell output and remembered approvals", async () => {
  const root = await project();
  const a = agent(root, [call("write_file", { path: "a.txt", content: "x" }), say("alte Antwort"), say()], { autoApprove: false, ask: async () => "i" });
  const x = new App(a, root, {});
  const T = new Transcript();
  const old = getSink();
  setSink(T);
  await x.send("alte Frage");
  await x.shell("echo ALTE-AUSGABE");
  assert.ok(!T.empty);
  await x.command("/clear");
  assert.ok(T.empty);
  assert.equal(a.messages.length, 0);
  await x.send("neu");
  const last = JSON.stringify((a.provider as any).seen.at(-1).messages);
  assert.doesNotMatch(last, /alte|ALTE/);
  assert.match(last, /neu/);
  assert.equal((a as any).approvals.remembered.size, 0);
  assert.deepEqual((await a.undo()).restored, ["a.txt"]); // file changes can still be undone
  setSink(old);
  assert.equal(x.suggestions("/cl")!.items[0]!.value, "/clear");
  assert.equal(x.suggestions("/new")!.items[0]!.value, "/clear");
});
