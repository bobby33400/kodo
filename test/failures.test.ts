// What happens when something goes wrong: servers, patterns, files, settings, and kodo itself.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import type { ServerResponse } from "node:http";
import os from "node:os";
import nodePath from "node:path";
import { Agent } from "../src/agent.ts";
import { App } from "../src/app.ts";
import { codeBlocks } from "../src/commands.ts";
import { setLanguage } from "../src/i18n.ts";
import { TookTooLong, limited } from "../src/limited.ts";
import { renderInline } from "../src/markdown.ts";
import { loadPrefs, savePrefs } from "../src/prefs.ts";
import { OpenAIProvider } from "../src/providers/openai.ts";
import { cleanLine, isPersonalFolder, isSensitive } from "../src/safety.ts";
import { newSession } from "../src/session.ts";
import { noProvider } from "../src/setup.ts";
import { stripAnsi } from "../src/text.ts";
import { Tui } from "../src/tui.ts";
import { getSink, setSink } from "../src/ui.ts";
import { plainText } from "../src/youtrack.ts";
import { agent, call, lastResult, never, project, provider, resetScreen, say, screen, server, until } from "./helpers.ts";

setLanguage("de");
const root = await project({ "a.txt": "eins\n" });
beforeEach(resetScreen);

// ------------------------------------------------------------------ the AI server

const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const DONE = "data: [DONE]\n\n";
/** Agent that talks to a real HTTP server, which answers as `behave` says; n = number of the request. */
async function against(behave: (res: ServerResponse, n: number) => void) {
  let n = 0;
  const s = await server((req, res) => {
    req.resume();
    req.on("end", () => behave(res, ++n));
  });
  const a = new Agent(newSession(root, "m"), { provider: new OpenAIProvider({ label: "Firmen-KI", baseURL: `${s.url}/v1`, apiKey: "x", ignoreEnv: true }), model: "m", effort: "high", autoApprove: true });
  return { a, s, app: new App(a, root, {}), requests: () => n };
}
const stream = (res: ServerResponse, ...parts: string[]) => (res.writeHead(200, { "content-type": "text/event-stream" }), res.end(parts.join("") + DONE));
const fine = (res: ServerResponse) => stream(res, chunk({ content: "Alles gut." }), chunk({}, "stop"));

test("a server that stays silent: a note, then a clear end, and the conversation goes on", async (t) => {
  // the test turns the clock, so the speed of the computer does not matter
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const seconds = (n: number) => t.mock.timers.tick(n * 1000);
  const start = (r: ServerResponse) => r.writeHead(200, { "content-type": "text/event-stream" });
  for (const first of ["", "Anfang"]) {
    resetScreen();
    const x = await against((r, n) => void (n > 1 ? fine(r) : first && start(r).write(chunk({ content: first }))));
    const answer = x.app.handleInput("hallo");
    await until(() => x.requests() === 1 && screen.includes(first));
    seconds(29);
    assert.doesNotMatch(screen, /braucht lange/);
    seconds(2);
    assert.match(screen, /Firmen-KI braucht lange, noch nichts angekommen/);
    seconds(10 * 60);
    await answer;
    assert.match(screen, /✖ Modell nicht verfügbar[\s\S]*Firmen-KI hat 10 Minuten lang nichts geschickt/);
    await x.app.handleInput("noch da?");
    assert.match(screen, /Alles gut/);
    x.s.close();
  }
  // slow but alive is fine, even if it takes longer than a silent server would get
  resetScreen();
  let res: ServerResponse | undefined;
  const slow = await against((r) => (res = start(r)));
  const answer = slow.app.handleInput("hallo");
  await until(() => !!res);
  for (let n = 1; n <= 30; n++) {
    seconds(25);
    res!.write(chunk({ content: `Wort${n} ` }));
    await until(() => screen.includes(`Wort${n} `));
  }
  res!.end(chunk({}, "stop") + DONE);
  await answer;
  assert.doesNotMatch(screen, /braucht lange|✖/);
  slow.s.close();
});

test("cut and empty answers are named, broken connections explained", async () => {
  const cut = await against((r, n) => (n === 1 ? stream(r, chunk({ content: "Halber Satz" }), chunk({}, "length")) : fine(r)));
  await cut.app.handleInput("hallo");
  assert.match(screen, /Halber Satz[\s\S]*⚠ Die Antwort ist am Limit des Servers abgeschnitten/);
  await cut.app.handleInput("weiter");
  assert.match(screen, /Alles gut/);
  cut.s.close();

  resetScreen();
  const empty = await against((r, n) => (n === 1 ? stream(r, chunk({}, "stop")) : fine(r)));
  await empty.app.handleInput("hallo");
  assert.match(screen, /⚠ Firmen-KI hat nichts geantwortet/);
  await empty.app.handleInput("noch mal");
  assert.match(screen, /Alles gut/);
  empty.s.close();

  // what is not JSON must not be printed by the library either: it would destroy the full screen
  const printed: unknown[] = [];
  const { error } = console;
  console.error = (...x) => void printed.push(x);
  for (const broken of [(r: ServerResponse) => (r.writeHead(200, { "content-type": "text/event-stream" }), r.write(chunk({ content: "Halb" })), setTimeout(() => r.destroy(), 20)), (r: ServerResponse) => stream(r, "data: {kaputt\n\n"), (r: ServerResponse) => (r.writeHead(200, { "content-type": "text/html" }), r.end("<html>Anmeldung</html>"))]) {
    resetScreen();
    const x = await against((r, n) => void (n <= 3 ? broken(r) : fine(r)));
    await x.app.handleInput("hallo");
    assert.match(screen, /✖ Die Verbindung zu Firmen-KI bricht immer wieder ab[\s\S]*„weiter“/);
    await x.app.handleInput("weiter");
    assert.match(screen, /Alles gut/);
    x.s.close();
  }
  console.error = error;
  assert.deepEqual(printed, []);
});

test("overloaded or restarting servers are tried again, wrong keys are not", async () => {
  const status = (r: ServerResponse, code: number) => (r.writeHead(code, { "content-type": "application/json", "retry-after-ms": "5" }), r.end('{"error":{"message":"x"}}'));
  for (const [code, tries, want] of [[429, 3, /Rate-Limit/], [503, 3, /Modell nicht verfügbar/], [401, 1, /Key für Firmen-KI ungültig/]] as const) {
    resetScreen();
    const x = await against((r) => status(r, code));
    await x.app.handleInput("hallo");
    assert.match(screen, want);
    assert.equal(x.requests(), tries);
    x.s.close();
  }
  resetScreen();
  const back = await against((r, n) => (n < 3 ? status(r, 503) : fine(r)));
  await back.app.handleInput("hallo");
  assert.match(screen, /Alles gut/);
  assert.doesNotMatch(screen, /✖/);
  back.s.close();
});

// ------------------------------------------------------------------ things that could take forever

test("a runaway search pattern is stopped, and the model hears why", async () => {
  assert.throws(() => limited(() => /^(a+)+$/.test("a".repeat(40) + "!"), 50), TookTooLong);
  assert.equal(limited(() => 7, 50), 7);
  assert.throws(() => limited(() => assert.fail("eigener Fehler"), 50), /eigener Fehler/);
  const files = await project({ "a.txt": "eine ganz normale Zeile Text ohne Semikolon am Ende und noch ein paar Worte\n", [`${"a".repeat(120)}.txt`]: "x" });
  const start = Date.now();
  const a = agent(files, [
    call("grep", { pattern: "^(\\w+\\s*)+;$" }), say(),
    call("glob", { pattern: `${"*a".repeat(14)}b` }), say(),
    call("grep", { pattern: "x", include: `${"*a".repeat(14)}b` }), say(),
    call("grep", { pattern: "normale" }), say(),
  ]);
  for (let i = 0; i < 3; i++) {
    await a.run("x", never());
    assert.match(lastResult(a), /Suchmuster ist zu aufwendig.*einfacher formulieren/, `${i}`);
  }
  await a.run("x", never());
  assert.match(lastResult(a), /a\.txt:1: eine ganz normale/);
  assert.ok(Date.now() - start < 20_000);
});

test("no text can make kodo's own functions slow", () => {
  const long = (s: string) => s.repeat(Math.ceil(200_000 / s.length));
  const work: Record<string, () => unknown> = {
    spaces: () => cleanLine(long(" ")), "lines of spaces": () => cleanLine(long("  \n")), tabs: () => cleanLine(long("\t")),
    links: () => plainText('<div class="wiki text">' + long('<a href="')), pre: () => plainText('<div class="wiki text">' + long("<pre")), "closed tags": () => plainText('<div class="wiki text">' + long('<a href="x">y</a><pre>')), entities: () => plainText('<div class="wiki text">' + long("&#")),
    stars: () => renderInline(long("**")), brackets: () => renderInline(long("[a](")), tildes: () => codeBlocks(long("~")),
  };
  for (const [name, f] of Object.entries(work)) {
    const start = performance.now();
    f();
    assert.ok(performance.now() - start < 2000, `${name}: ${Math.round(performance.now() - start)} ms`);
  }
  assert.equal(cleanLine("a \n\n  b\tc  d\n"), "a b c  d");
});

test("huge files are not loaded", async () => {
  const files = await project({ "klein.txt": "nadel\n" });
  const big = await fs.open(`${files}/riesig.log`, "w");
  await big.truncate(150_000_000);
  await big.close();
  const a = agent(files, [call("read_file", { path: "riesig.log" }), say(), call("grep", { pattern: "nadel" }), say()]);
  await a.run("x", never());
  assert.match(lastResult(a), /riesig\.log ist mit 150 MB zu groß/);
  await a.run("x", never());
  assert.match(lastResult(a), /klein\.txt:1: nadel\n\[1 zu große Datei nicht durchsucht\]/);
});

// ------------------------------------------------------------------ settings, keys, folders

test("settings that cannot be saved hold for the session and do not end kodo", async () => {
  const home = process.env.KODO_HOME;
  process.env.KODO_HOME = "/dev/null/x";
  const tui = new Tui(new App(agent(root, []), root, {}), []) as any;
  const before = getSink();
  const size = [process.stdout.columns, process.stdout.rows];
  Object.assign(process.stdout, { columns: 100, rows: 30 });
  tui.scheduleRender = () => {};
  try {
    tui.connect();
    tui.onKey("", { ctrl: true, name: "b" });
    assert.equal(tui.hasSidebar, true);
    assert.equal(loadPrefs().sidebar, "on");
    assert.match(stripAnsi(tui.transcript.lines.join("\n")), /⚠ Gilt nur bis zum Beenden, Speichern ging nicht: ENOTDIR/);
    // a fault in one key is reported instead of ending everything
    tui.toggleSidebar = () => assert.fail("kaputte Taste");
    tui.onKey("", { ctrl: true, name: "b" });
    assert.match(stripAnsi(tui.transcript.lines.join("\n")), /✖ Interner Fehler, bitte melden: kaputte Taste/);
  } finally {
    setSink(before);
    Object.assign(process.stdout, { columns: size[0], rows: size[1] });
    process.env.KODO_HOME = home;
    savePrefs({ sidebar: "auto" }); // saved again: nothing is left in memory
  }
  assert.equal(JSON.parse(await fs.readFile(`${home}/ui.json`, "utf8")).sidebar, "auto");
});

test("files with passwords and keys are recognized by their names", () => {
  for (const yes of [".env", ".env.local", ".envrc", "a/.git-credentials", "prod.tfvars", "prod.auto.tfvars.json", "terraform.tfstate", "terraform.tfstate.backup", "kubeconfig", "kubeconfig.yaml", "dev.kubeconfig", ".kube/config", ".docker/config.json", "x/.docker/config.json", "service-account.json", "serviceAccountKey.json", "gcp-credentials.json", "wp-config.php", ".vault-token", "server.p8", "putty.ppk", "vpn.ovpn", "id_ed25519"]) assert.ok(isSensitive(yes), yes);
  for (const no of ["env.ts", "src/environment.ts", ".env.example", "terraform.tfvars.example", "main.tf", "variables.tf", ".docker/Dockerfile", "docker/config.json", "config.json", "kube.ts", "src/credentials/index.ts", "keyboard.ts", "account.json", "tsconfig.json"]) assert.ok(!isSensitive(no), no);
});

test("in the user's own folder kodo asks before the first message", async () => {
  const home = os.homedir();
  for (const yes of [home, `${home}/`, "/", nodePath.dirname(home), `${home}/Documents`, `${home}/Downloads`]) assert.ok(isPersonalFolder(yes.replace(/(.)\/$/, "$1")), yes);
  for (const no of [`${home}/projekt`, `${home}/Documents/projekt`, "/tmp/x", root]) assert.ok(!isPersonalFolder(no), no);
  // Windows folders as WSL shows them
  for (const yes of ["/mnt/c", "/mnt/c/Users", "/mnt/c/Users/Max Muster", "/mnt/c/Users/max/Documents", "/mnt/d/Users/max/OneDrive - Firma/Desktop", "/mnt/c/Users/max/OneDrive"]) assert.ok(isPersonalFolder(yes), yes);
  for (const no of ["/mnt/daten", "/mnt/c/projekte", "/mnt/c/Users/max/source/app", "/mnt/c/Users/max/Documents/app", "/mnt/c/Users/max/OneDrive - Firma/app"]) assert.ok(!isPersonalFolder(no), no);
  const mine = await project({
    "privat.txt": "x",
    ".config/user-dirs.dirs": '# Linux in German\nXDG_DESKTOP_DIR="$HOME/Schreibtisch"\nXDG_DOCUMENTS_DIR="$HOME/Dokumente"\nXDG_PROJECTS_DIR="$HOME/Projekte"\n',
  });
  delete process.env.XDG_CONFIG_HOME;
  const { HOME } = process.env;
  process.env.HOME = mine; // os.homedir() follows it
  try {
    for (const yes of ["Schreibtisch", "Dokumente", "Videos"]) assert.ok(isPersonalFolder(`${mine}/${yes}`), yes);
    for (const no of ["Projekte", "Dokumente/app", "Musik"]) assert.ok(!isPersonalFolder(`${mine}/${no}`), no);
    const answers = ["", "y"];
    const labels: string[] = [];
    const a = agent(mine, [say("Hallo")], { ask: async (_q, i) => (labels.push(i.label), answers.shift() ?? "n") });
    const x = new App(a, mine, {});
    assert.equal(x.suggestions("@priv"), null); // not even listed
    await x.handleInput("hallo"); // Enter alone is no yes
    assert.match(screen, /⚠ ~ ist kein Projekt, sondern dein persönlicher Ordner[\s\S]*Nichts gesendet/);
    assert.equal(a.messages.length, 0);
    await x.handleInput("hallo");
    assert.equal((a as any).provider.seen.length, 1);
    await x.handleInput("und weiter");
    assert.deepEqual(labels, ["Hier arbeiten?", "Hier arbeiten?"]); // a yes is enough
    const link = `${root}/link`;
    await fs.symlink(mine, link);
    process.env.HOME = link;
    assert.ok(isPersonalFolder(mine) && isPersonalFolder(link));
    const named = agent(mine, [say("ok")], { anyFolder: true, ask: async () => assert.fail("no question") });
    await new App(named, mine, {}).handleInput("hallo");
    assert.equal(named.messages.length > 0, true);
  } finally {
    process.env.HOME = HOME;
  }
});

// ------------------------------------------------------------------ the program as a whole

/** Runs kodo itself. */
function kodo(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; node?: string[] } = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [...(opts.node ?? []), new URL("../bin/kodo.js", import.meta.url).pathname, ...args], { cwd: opts.cwd ?? root, env: { ...process.env, KODO_LANG: "de", NO_COLOR: "1", ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

test("the program: faults, missing folders and broken settings end with a message and an error code", async () => {
  const asked = `${await project()}/gefragt`;
  const s = await server(() => void fs.writeFile(asked, "")); // never answers
  // a fault while kodo waits for the model
  const fault = `import fs from "node:fs"; setInterval(() => { if (fs.existsSync(${JSON.stringify(asked)})) throw new Error("kaputt \\x1b[2J"); }, 20)`;
  const config = JSON.stringify({ model: "f/m", provider: { f: { options: { baseURL: `${s.url}/v1`, apiKey: "sk-geheim" }, models: { m: {} } } } });
  const home = await project({ "config.json": config });
  const broken = await project({ "config.json": "{" });
  const mine = await project();
  const [crash, folder, settings, personal] = await Promise.all([
    kodo(["run", "hallo"], { env: { KODO_HOME: home }, node: ["--import", `data:text/javascript,${encodeURIComponent(fault)}`] }),
    kodo(["run", "-d", "/gibt/es/nicht", "hallo"], { env: { KODO_HOME: home } }),
    kodo(["run", "hallo"], { env: { KODO_HOME: broken } }),
    kodo(["run", "hallo"], { env: { KODO_HOME: home, HOME: mine }, cwd: mine }),
  ]);
  s.close();
  assert.equal(crash.code, 1);
  assert.match(crash.err, /✖ kodo ist abgestürzt: kaputt ␛\[2J\n {2}KODO \d+\.\d+\.\d+, Node \d+[\s\S]*Deine Dateien sind nicht betroffen/);
  assert.doesNotMatch(crash.err + crash.out, /geheim/);
  assert.match(folder.out, /✖ Ordner nicht gefunden: \/gibt\/es\/nicht/);
  assert.match(settings.out, /kein gültiges JSON/);
  assert.match(personal.out, /dein persönlicher Ordner, kein Projekt/);
  assert.deepEqual([folder.code, settings.code, personal.code], [1, 1, 1]);
});

test("closing the window in the middle of a command leaves no copy of the code behind", async () => {
  const command = JSON.stringify({ command: "touch laeuft; sleep 30" });
  const s = await server((req, res) => {
    req.resume();
    req.on("end", () => stream(res, chunk({ tool_calls: [{ index: 0, id: "x", type: "function", function: { name: "bash", arguments: command } }] }), chunk({}, "tool_calls")));
  });
  const code = await project({ "a.txt": "alt\n" }, true);
  await fs.writeFile(`${code}/a.txt`, "noch nicht committet\n");
  const home = await project({ "config.json": JSON.stringify({ model: "f/m", provider: { f: { options: { baseURL: `${s.url}/v1`, apiKey: "x" }, models: { m: {} } } } }) });
  const TMPDIR = await project();
  const p = spawn(process.execPath, [new URL("../bin/kodo.js", import.meta.url).pathname, "run", "--yolo", "los"], { cwd: code, env: { ...process.env, KODO_HOME: home, TMPDIR }, stdio: "ignore" });
  const ended = new Promise((resolve) => p.on("close", resolve));
  await until(() => existsSync(`${code}/laeuft`));
  const during = await fs.readdir(TMPDIR);
  p.kill("SIGHUP");
  assert.equal(await ended, 1);
  assert.match(during.join(), /^kodo-cp-\w+$/); // the copy /undo needs
  assert.deepEqual(await fs.readdir(TMPDIR), []);
  s.close();
});

test("colleagues get the libraries this was tested with", async () => {
  const read = async (p: string) => JSON.parse(await fs.readFile(new URL(`../${p}`, import.meta.url), "utf8"));
  const pkg = await read("package.json");
  assert.deepEqual(pkg.bundleDependencies.toSorted(), Object.keys(pkg.dependencies).toSorted());
  for (const [name, version] of Object.entries(pkg.dependencies)) assert.equal((await read(`node_modules/${name}/package.json`)).version, version, name);
});

test("the note about a slow server gives way to what goes on", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const shown: string[] = [];
  const before = getSink();
  setSink({ write() {}, activity: (text) => void shown.push(text) });
  try {
    const slow = provider([], { label: "Firmen-KI", complete: async (_a: unknown, ui: any, _s: unknown, alive: () => void) => {
      t.mock.timers.tick(31_000);
      alive();
      ui.textStart();
      return { ...say("ok"), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
    } });
    await agent(root, [], { provider: slow }).run("x", never());
    assert.deepEqual(shown.slice(0, 4), ["wartet auf Antwort", "Firmen-KI braucht lange, noch nichts angekommen", "wartet auf Antwort", "schreibt"]);
  } finally {
    setSink(before);
  }
});

test("without a model nothing looks as if it had been sent", async () => {
  const a = agent(root, [], { provider: noProvider() });
  await new App(a, root, {}).handleInput("hallo");
  assert.match(screen, /✖ Noch kein Modell eingerichtet\. \/setup führt dich durch die Einrichtung/);
  assert.doesNotMatch(screen, /↗/);
  assert.deepEqual(a.requests.log, []);
});

test("a Node that is too old gets a sentence, not a syntax error", async () => {
  const file = new URL("../bin/kodo.js", import.meta.url);
  const start = (version: string) =>
    new Promise<{ code: number | null; err: string }>((resolve) => {
      const p = spawn(process.execPath, ["--import", `data:text/javascript,Object.defineProperty(process,"versions",{value:{...process.versions,node:"${version}"}})`, file.pathname, "--version"]);
      let err = "";
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => resolve({ code, err }));
    });
  for (const old of ["10.19.0", "18.19.1", "20.2.0"]) {
    const { code, err } = await start(old);
    assert.equal(code, 1);
    assert.ok(err.startsWith(`✖ KODO braucht Node ab Version 20.3, hier läuft ${old}.`), err);
  }
  assert.deepEqual(await start("20.3.0"), { code: 0, err: "" });
  // Node 10 has to be able to read the file: nothing it does not know
  const code = (await fs.readFile(file, "utf8")).replace(/^(#!|\s*\/\/|\/\*\*).*$/gm, "");
  assert.doesNotMatch(code, /\b(const|let|await|async|class)\b|=>|`|\?\?|\?\.|^import /m);
  const { engines } = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(engines.node, `>=${code.match(/OLDEST_NODE = \[(\d+), (\d+)\]/)!.slice(1).join(".")}`);
});
