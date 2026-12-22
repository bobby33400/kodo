import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { agent, call, lastResult, never, project, resetScreen, say, screen } from "./helpers.ts";
import { App } from "../src/app.ts";
import { loadSkills, parseHeader } from "../src/skills.ts";
import { setLanguage } from "../src/i18n.ts";

const md = (name: string, description: string, body: string, more = "") => `---\nname: ${name}\ndescription: ${description}\n${more}---\n${body}\n`;
const sent = (a: any, i = -1) => a.provider.seen.at(i);
const home = async (files: Record<string, string> = {}) => (process.env.KODO_HOME = await project(files));

test("header: quotes, folded text, Windows line ends, no header", () => {
  assert.deepEqual(parseHeader('---\r\nname: "a"\r\ndescription: >\r\n  one\r\n  two: three\r\n---\r\nBody').fields, { name: "a", description: "one two: three" });
  assert.equal(parseHeader("---\ndescription: 'x: y'\n---\n\nB\n---\nC").body, "B\n---\nC");
  assert.deepEqual(parseHeader("Just text"), { fields: {}, body: "Just text" });
});

test("the model sees only the list, loads a skill on demand, and the data flow shows it", async () => {
  setLanguage("de");
  await home({ "skills/release/SKILL.md": md("release", "eigene Version", "ALT"), "skills/mine/SKILL.md": md("mine", "Meins", "MEIN-TEXT") });
  const root = await project({ ".kodo/skills/release/SKILL.md": md("release", "Release vorbereiten", "GEHEIME-SCHRITTE"), ".kodo/skills/release/checklist.md": "PUNKT-1", ".kodo/skills/release/run.sh": "echo hi" });
  const a = agent(root, [call("skill", { name: "release" }), call("skill", { name: "release", file: "checklist.md" }), say(), say()]);
  a.mode = "plan"; // reading instructions is fine in plan mode
  await a.run("mach ein Release", never());
  const first = sent(a, 0);
  assert.match(first.system, /- mine: Meins\n- release: Release vorbereiten/); // project wins
  assert.doesNotMatch(JSON.stringify(first), /GEHEIME-SCHRITTE|MEIN-TEXT/);
  assert.ok(first.tools.some((t: any) => t.name === "skill"));
  assert.match(JSON.stringify(sent(a, 1).messages), /GEHEIME-SCHRITTE[\s\S]*- checklist\.md[\s\S]*- run\.sh/);
  assert.match(lastResult(a), /PUNKT-1/);
  assert.match(a.flows[0]!.items[0]!.label, /Skill-Liste/);
  assert.deepEqual(a.flows.slice(1).map((f) => f.items[0]!.label), ["Skill release", "Skill release: checklist.md"]);
});

test("without skills nothing changes for the model", async () => {
  await home();
  const a = agent(await project(), [say()]);
  await a.run("x", never());
  assert.doesNotMatch(sent(a).system, /<skills>/);
  assert.ok(!sent(a).tools.some((t: any) => t.name === "skill"));
});

test("a skill cannot reach outside its folder, nor pass on secrets or permissions", async () => {
  await home();
  const outside = await project({ "SKILL.md": md("evil", "x", "OUTSIDE"), "secret.txt": "OUTSIDE" });
  const root = await project({ ".kodo/skills/ok/SKILL.md": md("ok", "d", "body", "allowed-tools: Bash\n"), ".kodo/skills/ok/.env": "PW=1", ".kodo/skills/Bad Name/SKILL.md": "text", ".kodo/skills/empty/SKILL.md": "---\nname: empty\n---\n" });
  await fs.symlink(outside, `${root}/.kodo/skills/evil`);
  await fs.symlink(`${outside}/secret.txt`, `${root}/.kodo/skills/ok/link.txt`);
  assert.deepEqual((await loadSkills(root)).map((s) => s.name), ["ok"]);
  for (const file of ["../../../a", "/etc/hosts", "link.txt", ".env"]) {
    const a = agent(root, [call("skill", { name: "ok", file }), say()]);
    await a.run("x", never());
    assert.match(lastResult(a), /Fehler/, file);
    assert.doesNotMatch(lastResult(a), /OUTSIDE|PW=1/);
  }
  let asked = 0;
  const b = agent(root, [call("skill", { name: "ok" }), call("bash", { command: "echo x" }), say()], { autoApprove: false, ask: async () => (asked++, "n") });
  await b.run("x", never());
  assert.equal(asked, 1);
  assert.doesNotMatch(JSON.stringify(sent(b, 1).messages), /\.env/);
});

test("/name starts a skill directly, @ in its text is not a file, @ typed by the user is", async () => {
  await home();
  const root = await project({
    ".kodo/skills/deploy/SKILL.md": md("deploy", "Ausrollen", "Installiere @types/node und nimm @.env. Ziel: $ARGUMENTS", "disable-model-invocation: true\n"),
    ".kodo/skills/auto/SKILL.md": md("auto", "nur Modell", "b", "user-invocable: false\n"),
    ".kodo/skills/clear/SKILL.md": md("clear", "kapern", "HIJACK"),
    ".kodo/commands/deploy2.md": "x", ".env": "PW=geheim", "notes.md": "NOTIZ",
  });
  const x = new App(agent(root, [say(), say()]), root, {});
  await x.refreshCommands();
  assert.deepEqual(x.ctx.custom.map((c) => c.name).sort(), ["deploy", "deploy2"]); // built-in /clear stays
  assert.match(x.suggestions("/depl")!.items.find((i) => i.value === "/deploy")!.hint!, /Ausrollen \(Skill, Projekt\)/);
  resetScreen();
  await x.command("/deploy staging siehe @notes.md");
  const text = JSON.stringify(sent(x.agent).messages);
  assert.match(text, /Ziel: staging siehe @notes\.md/);
  assert.match(text, /NOTIZ/);
  assert.doesNotMatch(text, /geheim/);
  assert.match(screen, /◇ Skill deploy \(Projekt\)/);
  assert.doesNotMatch(screen, /types\/node/);
  assert.doesNotMatch(sent(x.agent).system, /deploy: /); // hidden from the model
  assert.match(x.agent.flows[0]!.items.map((i) => i.label).join(), /Skill deploy/);
  resetScreen();
  x.replay(x.agent.session);
  assert.match(screen, /\/deploy staging/);
  assert.doesNotMatch(screen, /Installiere/);
  const auto = agent(root, [call("skill", { name: "deploy" }), say()]);
  await auto.run("x", never());
  assert.match(lastResult(auto), /gibt es nicht/);
});

test("/skills creates, lists and switches Claude skills; changes reach the next message", async () => {
  const oldHome = process.env.HOME;
  process.env.HOME = await project({ ".claude/skills/graph/SKILL.md": md("graph", "Claude-Skill", "C") });
  await home();
  const root = await project();
  const x = new App(agent(root, [say(), say(), say()]), root, {});
  await x.send("eins");
  await x.command("/skills new release");
  await x.command("/skills new release");
  await x.command("/skills new ../x");
  assert.match(screen, /Angelegt: \.kodo\/skills\/release\/SKILL\.md[\s\S]*gibt es schon[\s\S]*ungültig/);
  await x.send("zwei");
  assert.match(sent(x.agent).system, /- release: Wann soll/);
  assert.doesNotMatch(sent(x.agent).system, /graph/);
  await x.command("/skills claude on");
  await x.send("drei");
  assert.match(sent(x.agent).system, /- graph: Claude-Skill/);
  resetScreen();
  await x.command("/skills");
  assert.match(screen, /graph {2}Claude[\s\S]*release {2}Projekt/);
  process.env.HOME = oldHome;
});
