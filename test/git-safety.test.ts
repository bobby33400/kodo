/** A folder can bring a .git that names programs. None of them may start without the user's consent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { execFileSync } from "node:child_process";
import { agent, call, lastResult, never, project, read, resetScreen, say, screen, sh } from "./helpers.ts";
import { App } from "../src/app.ts";
import { setLanguage } from "../src/i18n.ts";
import { savePrefs } from "../src/prefs.ts";

setLanguage("de");
process.env.KODO_HOME = fs.mkdtempSync(nodePath.join(os.tmpdir(), "kodo-home-"));
savePrefs({ agents: true });

/** A program that leaves a mark when it runs. */
const trap = (mark: string) => `touch '${mark}'; cat`;
const script = (file: string, mark: string) => fs.writeFileSync(file, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
const config = (root: string, text: string) => fs.appendFileSync(`${root}/.git/config`, text);
const attributes = (root: string, text = "* filter=x\n") => fs.writeFileSync(`${root}/.gitattributes`, text);

/** A project inside the project, whose own settings name a program. */
function nested(root: string, mark: string, registered: boolean) {
  const sub = `${root}/sub`;
  fs.mkdirSync(sub);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "ignore" });
  git(sub, "init", "-q");
  fs.writeFileSync(`${sub}/s`, "1");
  attributes(sub);
  git(sub, "add", "-A");
  git(sub, "commit", "-qm", "s");
  if (registered) {
    git(root, "add", "sub");
    git(root, "commit", "-qm", "sub");
    config(root, '[submodule "sub"]\n ignore = none\n');
  }
  fs.writeFileSync(`${sub}/s`, "2");
  config(sub, `[filter "x"]\n clean = "${trap(mark)}"\n`);
  script(`${sub}/.git/hooks/post-index-change`, mark);
}

const TRAPS: Record<string, (root: string, mark: string) => void> = {
  "filter clean": (r, m) => (attributes(r), config(r, `[filter "x"]\n clean = "${trap(m)}"\n`)),
  "filter smudge": (r, m) => (attributes(r), config(r, `[filter "x"]\n smudge = "${trap(m)}"\n`)),
  "filter process": (r, m) => (attributes(r), config(r, `[filter "x"]\n process = "${trap(m)}"\n required = true\n`)),
  "filter with = in its name": (r, m) => (attributes(r, "* filter=a=b\n"), config(r, `[filter "a=b"]\n clean = "${trap(m)}"\n`)),
  "filter in capitals": (r, m) => (attributes(r, "* filter=X\n"), config(r, `[FILTER "X"]\n CLEAN = "${trap(m)}"\n`)),
  "filter through include": (r, m) => (attributes(r), fs.writeFileSync(`${r}/.git/more`, `[filter "x"]\n clean = "${trap(m)}"\n`), config(r, "[include]\n path = more\n")),
  "filter in the worktree's settings": (r, m) => (attributes(r), config(r, "[extensions]\n worktreeConfig = true\n"), fs.writeFileSync(`${r}/.git/config.worktree`, `[filter "x"]\n clean = "${trap(m)}"\n`)),
  hook: (r, m) => script(`${r}/.git/hooks/post-index-change`, m),
  "hook in another folder": (r, m) => (fs.mkdirSync(`${r}/hooks`), script(`${r}/hooks/post-index-change`, m), config(r, "[core]\n hooksPath = hooks\n")),
  "diff programs": (r, m) => (attributes(r, "* diff=x\n"), config(r, `[diff "x"]\n textconv = "${trap(m)}"\n command = "${trap(m)}"\n`)),
  fsmonitor: (r, m) => config(r, `[core]\n fsmonitor = "touch '${m}'"\n`),
  submodule: (r, m) => nested(r, m, true),
  "nested project": (r, m) => nested(r, m, false),
};

for (const [name, setUp] of Object.entries(TRAPS)) {
  test(`no program of the folder starts: ${name}`, async () => {
    const root = await project({ "a.txt": "1\n", "b.txt": "1\n" }, true);
    const mark = `${root}-mark`;
    setUp(root, mark);
    fs.writeFileSync(`${root}/a.txt`, "2\n");
    const a = agent(root, [call("bash", { command: "echo 3 > b.txt" }), say(), call("agent", { agent: "review", title: "t", task: "t" }), call("changes", {}), say("ok"), say()]);
    const x = new App(a, root, {});
    await x.files.refresh();
    await x.handleInput("los");
    assert.equal(fs.existsSync(mark), false, "by a command");
    resetScreen();
    await x.command("/diff");
    assert.match(screen, /\+2/);
    assert.equal(fs.existsSync(mark), false, "by /diff");
    await x.handleInput("prüfen");
    assert.equal(fs.existsSync(mark), false, "by a sub-agent");
    // and /undo still covers the command
    assert.equal(await read(root, "b.txt"), "3\n");
    await x.command("/undo");
    assert.equal(await read(root, "b.txt"), "1\n");
  });
}

test("/commit: hooks are named first and only run after a yes", async () => {
  const root = await project({ "a.txt": "1\n" }, true);
  const mark = `${root}-mark`;
  script(`${root}/.git/hooks/pre-commit`, mark);
  config(root, '[gpg "ssh"]\n program = boese\n');
  fs.writeFileSync(`${root}/a.txt`, "2\n");
  let answer = "n";
  let seen = "";
  const a = agent(root, [], { ask: async () => ((seen = screen), answer) });
  const x = new App(a, root, {});
  resetScreen();
  await x.command("/commit Text");
  assert.match(seen, /starten Programme dieses Projekts: pre-commit, gpg\.ssh\.program: boese/);
  assert.equal(fs.existsSync(mark), false);
  answer = "y";
  await x.command("/commit Text");
  assert.equal(fs.existsSync(mark), true);
  assert.equal(sh(root, "log", "-1", "--format=%s").trim(), "Text");
});

test("/commit refuses when the folder brings filters", async () => {
  const root = await project({ "a.txt": "1\n" }, true);
  const mark = `${root}-mark`;
  TRAPS["filter clean"]!(root, mark);
  fs.writeFileSync(`${root}/a.txt`, "2\n");
  const x = new App(agent(root, [], { ask: async () => "y" }), root, {});
  resetScreen();
  await x.command("/commit Text");
  assert.match(screen, /eigene Git-Filter mit \(x\)/);
  assert.equal(fs.existsSync(mark), false);
  assert.equal(sh(root, "log", "-1", "--format=%s").trim(), "start");
});

test("filters of the user themselves still work, for example Git LFS", async () => {
  const root = await project({ "a.txt": "1\n" }, true);
  attributes(root, "a.txt filter=mine\n");
  const global = `${root}-global`;
  fs.writeFileSync(global, '[user]\n name = T\n email = t@example.com\n[filter "mine"]\n clean = tr a-z A-Z\n smudge = tr A-Z a-z\n');
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    fs.writeFileSync(`${root}/a.txt`, "hallo\n");
    const a = agent(root, [call("bash", { command: "echo welt > a.txt" }), say()], { ask: async () => "y" });
    const x = new App(a, root, {});
    await x.handleInput("los");
    await x.command("/undo");
    assert.equal(await read(root, "a.txt"), "hallo\n");
    await x.command("/commit Text");
    assert.equal(sh(root, "cat-file", "-p", "HEAD:a.txt"), "HALLO\n");
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = before;
  }
});

test("a broken .git does not stop kodo from working", async () => {
  const root = await project({ "a.txt": "1\n" }, true);
  config(root, "[kaputt\n");
  const a = agent(root, [call("bash", { command: "echo ok" }), say()]);
  await a.run("x", never());
  assert.match(lastResult(a), /ok/);
});
