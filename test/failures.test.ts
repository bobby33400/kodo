// What happens when something goes wrong: servers, patterns, files, settings, and kodo itself.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import type { ServerResponse } from "node:http";
import os from "node:os";
import { Agent } from "../src/agent.ts";
import { Requests } from "../src/agent/requests.ts";
import { App } from "../src/app.ts";
import { codeBlocks } from "../src/commands.ts";
import { setLanguage } from "../src/i18n.ts";
import { TookTooLong, limited } from "../src/limited.ts";
import { renderInline } from "../src/markdown.ts";
import { loadPrefs, savePrefs } from "../src/prefs.ts";
import { OpenAIProvider } from "../src/providers/openai.ts";
import { cleanLine, isPersonalFolder, isSensitive } from "../src/safety.ts";
import { newSession } from "../src/session.ts";
import { stripAnsi } from "../src/text.ts";
import { Tui } from "../src/tui.ts";
import { getSink, setSink } from "../src/ui.ts";
import { plainText } from "../src/youtrack.ts";
import { agent, call, lastResult, never, project, provider, resetScreen, say, screen, server } from "./helpers.ts";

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

test("a server that stays silent: a note, then a clear end, and the conversation goes on", async () => {
  const before = { ...Requests.times };
  Object.assign(Requests.times, { note: 40, stop: 160 });
  try {
    for (const hang of [(_: ServerResponse) => {}, (r: ServerResponse) => (r.writeHead(200, { "content-type": "text/event-stream" }), void r.write(chunk({ content: "Anfang" })))]) {
      resetScreen();
      const x = await against((r, n) => (n === 1 ? hang(r) : fine(r)));
      await x.app.handleInput("hallo");
      assert.match(screen, /Firmen-KI braucht lange, noch nichts angekommen/);
      assert.match(screen, /✖ Modell nicht verfügbar[\s\S]*Firmen-KI hat 0 Minuten lang nichts geschickt/);
      await x.app.handleInput("noch da?");
      assert.match(screen, /Alles gut/);
      x.s.close();
    }
    // slow but alive is fine
    resetScreen();
    const slow = await against((r) => {
      r.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const timer = setInterval(() => (++n < 12 ? r.write(chunk({ content: "Wort " })) : (clearInterval(timer), r.end(chunk({}, "stop") + DONE))), 25);
    });
    await slow.app.handleInput("hallo");
    assert.doesNotMatch(screen, /braucht lange|✖/);
    slow.s.close();
  } finally {
    Object.assign(Requests.times, before);
  }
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
  assert.ok(Date.now() - start < 6000);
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
    assert.ok(performance.now() - start < 400, `${name}: ${Math.round(performance.now() - start)} ms`);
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
  for (const yes of [home, `${home}/`, "/", "/Users", `${home}/Documents`, `${home}/Downloads`]) assert.ok(isPersonalFolder(yes.replace(/(.)\/$/, "$1")), yes);
  for (const no of [`${home}/projekt`, `${home}/Documents/projekt`, "/tmp/x", root]) assert.ok(!isPersonalFolder(no), no);
  const mine = await project({ "privat.txt": "x" });
  const { HOME } = process.env;
  process.env.HOME = mine; // os.homedir() follows it
  try {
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
    const p = spawn(process.execPath, [...(opts.node ?? []), new URL("../src/index.ts", import.meta.url).pathname, ...args], { cwd: opts.cwd ?? root, env: { ...process.env, KODO_LANG: "de", NO_COLOR: "1", ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

test("the program: faults, missing folders and broken settings end with a message and an error code", async () => {
  const s = await server(() => {}); // never answers
  const config = JSON.stringify({ model: "f/m", provider: { f: { options: { baseURL: `${s.url}/v1`, apiKey: "sk-geheim" }, models: { m: {} } } } });
  const home = await project({ "config.json": config });
  const broken = await project({ "config.json": "{" });
  const mine = await project();
  const [crash, folder, settings, personal] = await Promise.all([
    kodo(["run", "hallo"], { env: { KODO_HOME: home }, node: ["--import", "data:text/javascript,setTimeout(()=>{throw new Error('kaputt \\x1b[2J')},1200)"] }),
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

test("colleagues get the libraries this was tested with", async () => {
  const read = async (p: string) => JSON.parse(await fs.readFile(new URL(`../${p}`, import.meta.url), "utf8"));
  const pkg = await read("package.json");
  assert.deepEqual(pkg.bundleDependencies.toSorted(), Object.keys(pkg.dependencies).toSorted());
  for (const [name, version] of Object.entries(pkg.dependencies)) assert.equal((await read(`node_modules/${name}/package.json`)).version, version, name);
});

test("the note about a slow server gives way to what goes on", async () => {
  const shown: string[] = [];
  const before = getSink();
  setSink({ write() {}, activity: (t) => void shown.push(t) });
  const times = { ...Requests.times };
  Object.assign(Requests.times, { note: 20, stop: 5000 });
  try {
    const slow = provider([], { label: "Firmen-KI", complete: async (_a: unknown, ui: any, _s: unknown, alive: () => void) => {
      await new Promise((r) => setTimeout(r, 70));
      alive();
      ui.textStart();
      return { ...say("ok"), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
    } });
    await agent(root, [], { provider: slow }).run("x", never());
    assert.deepEqual(shown.slice(0, 4), ["wartet auf Antwort", "Firmen-KI braucht lange, noch nichts angekommen", "wartet auf Antwort", "schreibt"]);
  } finally {
    Object.assign(Requests.times, times);
    setSink(before);
  }
});
