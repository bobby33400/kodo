import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { agent, call, lastResult, never, project, provider, read, resetScreen, say, screen, until } from "./helpers.ts";
import { Agent } from "../src/agent.ts";
import { App } from "../src/app.ts";
import { SILENT } from "../src/agent/requests.ts";
import { loadAgents } from "../src/agent/subagent-files.ts";
import { findCommand } from "../src/commands.ts";
import { newSession } from "../src/session.ts";
import { savePrefs } from "../src/prefs.ts";
import { setLanguage } from "../src/i18n.ts";
import { loadPolicy, setActivePolicy } from "../src/policy.ts";
import { SUB_TOOLS } from "../src/tools.ts";
import { Transcript } from "../src/transcript.ts";
import { agentLine, getSink, setSink } from "../src/ui.ts";
import { stripAnsi } from "../src/text.ts";

setLanguage("de");
process.env.KODO_HOME = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-home-"));
savePrefs({ agents: true });
const go = (name: string, task: string) => call("agent", { agent: name, title: `T ${task}`, task });
const both = (...calls: any[]) => ({ content: calls.flatMap((c) => c.content), stopReason: "tool_use" });

/** main and sub-agents each follow their own script; sub-agents are told apart by their task */
function team(root: string, main: unknown[], subs: Record<string, unknown[]>, opts: object = {}, extra: object = {}) {
  const log: { who: string; args: any }[] = [];
  const p = provider([], {
    async complete(args: any, _ui: unknown, signal: AbortSignal) {
      const who = args.system.match(/^You are "([\w-]+)"/)?.[1];
      const task = who ? args.messages[0].content[0].text : "main";
      log.push({ who: task, args: structuredClone(args) });
      const s = (who ? subs[task]! : main).shift() ?? say("(end)");
      const v = typeof s === "function" ? await s(signal, args) : s;
      if (v instanceof Error) throw v;
      return { usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, ...v };
    },
    ...extra,
  });
  return { log, a: new Agent(newSession(root, "m"), { provider: p, model: "m", effort: "high", autoApprove: true, ...opts }) };
}

test("a sub-agent works in its own context and only its report comes back", async () => {
  const root = await project({ "a.js": "geheimnisvoll = 1\n", "AGENTS.md": "Regel eins" });
  const { a, log } = team(root, [go("explore", "S"), say("fertig")], { S: [both(call("read_file", { path: "a.js" }), call("grep", { pattern: "geheimnis" })), say("steht in a.js:1")] }, { autoApprove: false });
  await a.run("wo?", never());
  assert.deepEqual(log.map((l) => l.who), ["main", "S", "S", "main"]);
  assert.equal(lastResult(a), "steht in a.js:1");
  assert.doesNotMatch(JSON.stringify(a.messages), /geheimnisvoll/);
  assert.doesNotMatch(JSON.stringify(log[1]!.args.messages), /wo\?/);
  const names = log[1]!.args.tools.map((t: any) => t.name);
  assert.deepEqual(names, ["read_file", "glob", "grep", "list_dir", "changes"]);
  assert.ok(SUB_TOOLS.every((t) => !t.mutating));
  assert.match(log[0]!.args.tools.find((t: any) => t.name === "agent").description, /- explore: [\s\S]*- review: /);
  assert.equal(a.usage.input, 40);
  // data flow: every request is listed, with what went out
  assert.deepEqual(a.flows.map((f) => [f.purpose, f.who]), [["Antwort", undefined], ["Agent", "explore"], ["Agent", "explore"], ["Antwort", undefined]]);
  assert.deepEqual(a.flows[1]!.items.map((i) => i.short ?? i.label), ["Systemprompt", "Auftrag"]);
  assert.match(a.flows[0]!.items[0]!.label, /AGENTS\.md/);
  assert.doesNotMatch(a.flows[1]!.items[0]!.label, /AGENTS\.md/); // explore does not get the rules, so the log must not say so
  assert.deepEqual(a.flows[2]!.items.map((i) => i.label).slice(0, 2), ["Dateiinhalt a.js", "Suchtreffer für /geheimnis/"]);
  assert.equal(a.flows[3]!.items[0]!.label, "Bericht von Agent explore");
});

test("it cannot change anything or read secrets, whatever the model tries", async () => {
  const root = await project({ ".env": "KEY=abc123" }, true);
  await fs.writeFile(`${root}/neu.js`, "neu = 1\n");
  await fs.writeFile(`${root}/.npmrc`, "token=abc123");
  const { a, log } = team(root, [go("review", "S"), say()], {
    S: [both(call("write_file", { path: "x", content: "1" }), call("bash", { command: "touch y" }), call("agent", { agent: "explore", title: "t", task: "t" }), call("read_file", { path: ".env" }), call("read_file", { path: "../../etc/passwd" }), call("read_file", {}), call("grep", { pattern: "abc" }), call("changes", {})), say("ok")],
  });
  await a.run("x", never());
  const r = log[2]!.args.messages.at(-1).content;
  assert.deepEqual(r.map((x: any) => !!x.is_error), [true, true, true, true, true, true, false, false]);
  assert.doesNotMatch(JSON.stringify(r), /abc123/);
  assert.match(r[7].content, /\+neu = 1[\s\S]*Not shown.*\.npmrc/);
  assert.deepEqual([await read(root, "x"), await read(root, "y")], [null, null]);
});

test("several run at once, results stay in order, failures stay with their agent", async () => {
  const root = await project();
  let running = 0;
  let most = 0;
  const ended: string[] = [];
  /** Goes on once three are running, and ends after the one named. */
  const slow = (name: string, after: string, end: unknown) => async () => {
    most = Math.max(most, ++running);
    if (name !== "E") await until(() => most === 3 && (!after || ended.includes(after)));
    running--;
    ended.push(name);
    return end;
  };
  const { a } = team(root, [both(go("explore", "A"), go("review", "B"), go("kenn-ich-nicht", "C"), go("explore", "D"), go("explore", "E")), say()], {
    A: [slow("A", "B", say("a"))], B: [slow("B", "D", new Error("down"))], D: [slow("D", "", say("d"))], E: [slow("E", "", say("e"))],
  });
  await a.run("x", never());
  assert.equal(most, 3); // four at a time, one of them does not exist
  assert.deepEqual(ended, ["D", "B", "A", "E"]);
  const r = (a.messages.at(-2) as any).content;
  assert.deepEqual(r.map((x: any) => x.content).filter((_: string, i: number) => i !== 1 && i !== 2), ["a", "d", "e"]);
  assert.match(r[1].content, /Modell nicht verfügbar.*down/);
  assert.match(r[2].content, /gibt es nicht. Vorhanden: explore, review/);
});

test("aborting stops them all and leaves a usable conversation", async () => {
  const root = await project();
  const ac = new AbortController();
  let hanging = 0;
  const hang = (signal: AbortSignal) => (hanging++, new Promise((_r, no) => signal.addEventListener("abort", () => no(new Error("aborted")))));
  const { a } = team(root, [both(go("explore", "A"), go("explore", "B")), say("weiter")], { A: [hang], B: [hang] });
  resetScreen();
  void until(() => hanging === 2).then(() => ac.abort());
  await a.run("x", ac.signal);
  assert.match(screen, /abgebrochen/);
  await a.run("y", never());
  assert.equal(a.lastAnswer(), "weiter");
});

test("limits: retries, a full context, endless searching, no report", async () => {
  const root = await project({ "a.txt": "x".repeat(500) });
  const look = () => call("read_file", { path: "a.txt" });
  const full = new Error("voll");
  const { a, log } = team(
    root,
    [go("explore", "voll"), go("explore", "endlos"), go("explore", "stumm"), go("explore", "wackelig"), say()],
    { voll: [look(), look(), full, say("doch noch")], endlos: Array.from({ length: 39 }, look).concat({ content: [{ type: "text", text: "Stand" }, ...look().content], stopReason: "tool_use" } as any), stumm: [{ content: [], stopReason: "end_turn" }], wackelig: [new Error("weg"), new Error("weg"), say("da")] },
    {},
    { isContextOverflow: (e: Error) => e.message === "voll", isRetryable: (e: Error) => e.message === "weg" },
  );
  await a.run("x", never());
  const results = a.messages.flatMap((m: any) => (m.role === "user" ? m.content.filter((b: any) => b.type === "tool_result").map((b: any) => b.content) : []));
  assert.deepEqual([results[0], results[1], results[3]], ["doch noch", "Stand", "da"]);
  assert.match(results[2], /keinen Bericht/);
  const after = log.filter((l) => l.who === "voll").at(-1)!.args.messages;
  assert.match(after[2].content[0].content, /removed/);
  assert.match(after[4].content[0].content, /xxx/);
  assert.equal(log.filter((l) => l.who === "endlos").length, 40);
});

test("own agents: files, own model at the same provider only, policy checked, off switch", async () => {
  const root = await project({
    ".kodo/agents/security.md": "---\ndescription: Prüft auf Lücken\nmodel: p/m2\n---\nAchte auf SQL.",
    ".kodo/agents/fremd.md": "---\nmodel: anderer/m9\n---\nX",
    ".kodo/agents/leer.md": "---\ndescription: x\n---\n",
    "AGENTS.md": "Regel eins",
  });
  await fs.symlink("/etc/hosts", `${root}/.kodo/agents/link.md`);
  assert.deepEqual((await loadAgents(root)).map((a) => [a.name, a.origin]), [["explore", "built-in"], ["review", "built-in"], ["fremd", "project"], ["security", "project"]]);
  const opts = { modelAllowed: (p: string | undefined, m: string) => p === "p" && ["m", "m2"].includes(m) };
  const { a, log } = team(root, [go("security", "S"), go("fremd", "F"), say(), go("security", "S"), say()], { S: [say("ok"), say("ok")], F: [] }, opts);
  await a.run("x", never());
  assert.equal(log[1]!.args.model, "m2");
  assert.match(log[1]!.args.system, /Achte auf SQL\.[\s\S]*Regel eins/);
  assert.match(lastResult(a), /"anderer\/m9".*nicht freigegeben/);
  assert.equal(log.filter((l) => l.who === "F").length, 0);
  // the admin allows only m: the agent's request is stopped before it is sent
  setActivePolicy({ source: "t", system: false, providers: [{ id: "p", name: "P", type: "openai-compatible", baseURL: "http://p1/v1", models: ["m"], contextLimits: {} }], allowSessionStorage: false, allowHistory: false, denyCommands: [] });
  await a.run("y", never());
  setActivePolicy(null);
  assert.match(lastResult(a), /m2" ist nicht freigegeben/);
  assert.equal(log.filter((l) => l.who === "S").length, 1);

  const x = new App(a, root, {});
  resetScreen();
  await x.command("/agents");
  assert.match(screen, /security {2}Projekt · p\/m2/);
  await x.command("/agents new neu");
  assert.match((await read(root, ".kodo/agents/neu.md"))!, /description:/);
  await x.command("/agents off");
  await a.run("z", never());
  assert.ok(!log.at(-1)!.args.tools.some((t: any) => t.name === "agent"));
  savePrefs({ agents: true });
});

test("off until the user turns them on", async () => {
  const home = process.env.KODO_HOME;
  process.env.KODO_HOME = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-home-"));
  const root = await project();
  const { a, log } = team(root, [go("explore", "S"), say(), say()], { S: [say("ok")] });
  const x = new App(a, root, {});
  const offered = () => log.at(-1)!.args.tools.some((t: any) => t.name === "agent");
  await x.handleInput("x"); // even if the model calls it anyway
  assert.equal(offered(), false);
  assert.match(lastResult(a), /gibt es nicht/);
  assert.equal(log.filter((l) => l.who === "S").length, 0);
  resetScreen();
  await x.command("/agents");
  assert.match(screen, /aus\. Einschalten mit \/agents on/);
  await x.command("/agents on");
  assert.match(screen, /explore {2}eingebaut/);
  await x.handleInput("y");
  assert.equal(offered(), true);
  process.env.KODO_HOME = home;
});

test("the admin can turn them off for everyone, whatever the user sets", async () => {
  savePrefs({ agents: true }); // this user would like to have them
  const root = await project();
  const { a, log } = team(root, [go("explore", "S"), say(), say(), go("explore", "S"), say()], { S: [say("ok")] });
  const x = new App(a, root, {});
  const offered = () => log.at(-1)!.args.tools.some((t: any) => t.name === "agent");
  const says = async (command: string) => (resetScreen(), await x.command(command), screen);
  const policy = { source: "t", system: false, providers: [{ id: "p", name: "P", type: "openai-compatible", baseURL: "http://p1/v1", models: ["m"], contextLimits: {} }], allowSessionStorage: false, allowHistory: false, denyCommands: [] } as const;
  setActivePolicy({ ...policy, denyCommands: [], providers: [...policy.providers] as any, allowAgents: false });
  try {
    await x.handleInput("x"); // even if the model calls one anyway
    assert.equal(offered(), false);
    assert.equal(log.filter((l) => l.who === "S").length, 0);
    for (const command of ["/agents", "/agents on", "/agents new neu"]) assert.equal(await says(command), "Sub-Agenten sind durch die Admin-Richtlinie abgeschaltet.\n", command);
    assert.equal(await read(root, ".kodo/agents/neu.md"), null);
    assert.deepEqual(findCommand("agents")!.complete!({} as any), []); // the menu offers nothing either
    assert.match(await says("/richtlinie"), /Sub-Agenten sind nicht freigegeben/);
    await x.handleInput("y");
    assert.equal(offered(), false);
    // the last gate: no request of a sub-agent goes out, however it came about
    const args = { model: "m", effort: "high", effortExplicit: false, system: "s", tools: [], messages: [] } as any;
    const sent = log.length;
    await assert.rejects(a.requests.send(a.provider, args, SILENT, never(), { purpose: "Agent" }), /Sub-Agenten sind durch die Admin-Richtlinie abgeschaltet/);
    assert.equal(log.length, sent);
    // allowed again: the user's own setting counts
    setActivePolicy({ ...policy, denyCommands: [], providers: [...policy.providers] as any, allowAgents: true });
    a.refreshInstructions();
    await x.handleInput("z");
    assert.equal(lastResult(a), "ok");
    assert.match(await says("/richtlinie"), /Sub-Agenten darf jeder für sich einschalten/);
  } finally {
    setActivePolicy(null);
  }
});

test("allowAgents in the policy file: only true or false, and the examples for admins are valid", async () => {
  const load = async (text: string) => {
    process.env.KODO_POLICY_FILE = `${await project({ "policy.json": text })}/policy.json`;
    try {
      return loadPolicy()!;
    } finally {
      delete process.env.KODO_POLICY_FILE;
    }
  };
  const base = { providers: { firma: { baseURL: "https://ki.example.com/v1", models: ["m"] } } };
  const allowed = async (allowAgents: unknown) => (await load(JSON.stringify({ ...base, allowAgents }))).allowAgents;
  assert.deepEqual([await allowed(undefined), await allowed(true), await allowed(false)], [true, true, false]);
  for (const wrong of ["false", 0, null, []]) await assert.rejects(allowed(wrong), /"allowAgents" muss true oder false sein\. kodo startet nicht/, JSON.stringify(wrong));
  const doc = (name: string) => fs.readFile(new URL(`../${name}`, import.meta.url), "utf8");
  const guide = (await doc("INSTALL.md")).match(/```json\n([\s\S]*?)```/)![1]!;
  for (const text of [guide, await doc("packaging/policy.example.json")]) assert.equal((await load(text)).allowAgents, false);
});

test("plan mode may use them; each model is counted at its own price", async () => {
  const root = await project({ ".kodo/agents/klein.md": "---\nmodel: claude-haiku-5-5\n---\nX" });
  const { a } = team(root, [go("klein", "S"), say()], { S: [say("ok")] }, { model: "claude-opus-5-5" });
  a.mode = "plan";
  await a.run("x", never());
  assert.equal(lastResult(a), "ok");
  assert.ok(Math.abs(a.costUsd()! - (2 * (10 * 4 + 20) + 10 * 0.1 + 0.5) / 1e6) < 1e-12);
});

test("on screen each agent keeps its own lines, also after /clear", () => {
  const before = getSink();
  const t = new Transcript();
  setSink(t);
  const [one, two] = [agentLine("explore · eins"), agentLine("review · zwei")];
  const flow = (name: string) => ({ time: new Date(), purpose: "Agent", who: "x", delivered: true, target: "KI", endpoint: "http://h/v1", model: "m", items: [{ label: name, bytes: 10 }], totalBytes: 2048 }) as any;
  one.flow(flow("a.ts"));
  two.now("Read b.ts");
  const rows = () => t.lines.flatMap((_, i) => t.rows(i, 80, 214)).map((r) => stripAnsi(r).trim()).filter(Boolean);
  assert.deepEqual(rows(), ["▸ Agent  explore · eins", "↗ KI · h/v1 · a.ts · 2,0 KB", "▸ Agent  review · zwei", "… Read b.ts"]);
  two.done("Fund\nmehr", false);
  one.flow(flow("c.ts"));
  assert.deepEqual(rows(), ["▸ Agent  explore · eins", "↗ KI · h/v1 · 2 Anfragen · c.ts, a.ts · 4,0 KB", "▸ Agent  review · zwei · Bericht: 2 Zeilen", "⎿ Fund", "mehr"]);
  t.clear();
  one.done("spät", false);
  assert.deepEqual(rows(), []);
  setSink(before);
});
