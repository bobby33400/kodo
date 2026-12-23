// The steps of the current job: the model's task list by phase, what kodo counts itself, and the sidebar that shows both.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { TASK_MARK, type Agent, type Task } from "../src/agent.ts";
import { App } from "../src/app.ts";
import { Progress } from "../src/agent/progress.ts";
import { byPhase, checkOff, tidyTasks } from "../src/agent/tasks.ts";
import { loadPrefs, savePrefs } from "../src/prefs.ts";
import { displayWidth, lineCount, stripAnsi } from "../src/text.ts";
import { THEMES, paint, setTerminalBackground, setTheme } from "../src/theme.ts";
import { Transcript } from "../src/transcript.ts";
import { Tui } from "../src/tui.ts";
import { sidebar, sidebarWidth } from "../src/tui/sidebar.ts";
import { currentSteps, stepPanel, stepRows, type Steps } from "../src/tui/steps.ts";
import { flowLine, getSink, setSink, theme, toolLine } from "../src/ui.ts";
import { agent, call, lastResult, never, project, resetScreen, say, screen } from "./helpers.ts";

const root = await project();
const plain = (rows: string[]) => rows.map((r) => stripAnsi(r).trimEnd());
const task = (title: string, status: Task["status"] = "pending", phase?: string): Task => ({ title, status, phase });
const JOB = [
  task("Code lesen", "done", "Planung"),
  task("Ansatz festlegen", "done", "Planung"),
  task("Route anlegen", "done", "Umsetzung"),
  task("Token sicher in der Sitzung speichern", "in_progress", "Umsetzung"),
  task("Alte Anmeldung entfernen", "pending", "Umsetzung"),
  task("Tests ausführen", "pending", "Prüfung"),
];

// ------------------------------------------------------------------ the model's list

test("tasks tool: phases, other words for the status, cancelled and long entries", async () => {
  const a = agent(root, [
    call("tasks", {
      tasks: [
        { title: " Lesen ", phase: "Planung:", status: "completed" },
        { title: "Bauen", phase: null, status: "in-progress" },
        { title: "x".repeat(500), phase: "Umsetzung", status: "todo" },
        { title: "Weg", phase: "Umsetzung", status: "cancelled" },
      ],
    }),
    say(),
  ]);
  await a.run("los", never());
  assert.equal(lastResult(a), "ok");
  assert.deepEqual(a.tasks.map((t) => [t.title.slice(0, 5), t.phase, t.status]), [
    ["Lesen", "Planung", "done"],
    ["Bauen", "Planung", "in_progress"], // without a phase it belongs to the one before
    ["xxxxx", "Umsetzung", "pending"],
  ]);
  assert.equal(a.tasks[2]!.title.length, 200);
  // still refused: no title, unknown status
  for (const bad of [{ title: "", status: "done" }, { title: "a", status: "irgendwie" }]) {
    const b = agent(root, [call("tasks", { tasks: [bad] }), say()]);
    await b.run("x", never());
    assert.equal(b.tasks.length, 0);
    assert.notEqual(lastResult(b), "ok");
  }
});

test("a phase in front of the title becomes a heading, but only when all have one", () => {
  const split = tidyTasks([task("Planung: Code lesen"), task("Umsetzung: Route anlegen")]);
  assert.deepEqual(split.map((t) => [t.phase, t.title]), [["Planung", "Code lesen"], ["Umsetzung", "Route anlegen"]]);
  const mixed = tidyTasks([task("Planung: Code lesen"), task("Tests ausführen")]);
  assert.deepEqual(mixed.map((t) => [t.phase, t.title]), [["", "Planung: Code lesen"], ["", "Tests ausführen"]]);
  assert.equal(tidyTasks([task("Fix: Absturz beheben")])[0]!.title, "Fix: Absturz beheben");
  // the same phase twice is one group, also when written differently
  const groups = byPhase([task("a", "done", "Planung"), task("b", "done", "Umsetzung"), task("c", "done", "planung")]);
  assert.deepEqual(groups.map((g) => [g.name, g.tasks.length]), [["Planung", 2], ["Umsetzung", 1]]);
});

test("steps by phase: headings with their count, long titles wrapped or cut, finished parts folded", () => {
  const steps: Steps = { kind: "tasks", tasks: JOB };
  const all = stepRows(steps, { width: 30, spin: null, wrap: true });
  assert.match(stripAnsi(all.title), /^AUFGABEN ▰▰▰▰▱▱▱▱ 3\/6$/);
  assert.deepEqual(plain(all.rows), [
    "Planung 2/2", " ✓ Code lesen", " ✓ Ansatz festlegen",
    "Umsetzung 1/3", " ✓ Route anlegen", " ◐ Token sicher in der Sitzung", "   speichern", " ○ Alte Anmeldung entfernen",
    "Prüfung 0/1", " ○ Tests ausführen",
  ]);
  assert.equal(all.current, 5);
  const small = stepRows(steps, { width: 30, spin: "⠋", foldDone: true, foldLater: true });
  assert.deepEqual(plain(small.rows), ["✓ Planung 2/2", "Umsetzung 1/3", " ✓ Route anlegen", " ⠋ Token sicher in der Sitzun…", " ○ Alte Anmeldung entfernen", "○ Prüfung 0/1"]);
  // without phases: a plain list, only the numbers of what is folded
  const many = [...Array(6).fill(task("fertig", "done")), task("jetzt", "in_progress"), ...Array(5).fill(task("später"))];
  assert.deepEqual(plain(stepRows({ kind: "tasks", tasks: many }, { width: 30, spin: null, foldDone: true, foldLater: true }).rows), ["✓ 6 erledigt", "◐ jetzt", "○ später", "○ später", "○ 3 weitere"]);
});

test("the last task is checked off with the final answer, unless something is open or failed", async () => {
  assert.deepEqual(checkOff([task("a", "done"), task("b", "in_progress")]).map((t) => t.status), ["done", "done"]);
  assert.deepEqual(checkOff([task("a", "in_progress"), task("b")]).map((t) => t.status), ["in_progress", "pending"]);
  const tasks = call("tasks", { tasks: [{ title: "Testen", phase: "Prüfung", status: "in_progress" }] });
  const result = async (command: string) => {
    const a = agent(root, [structuredClone(tasks), call("bash", { command }), say()]);
    await a.run("x", never());
    return a.tasks[0]!.status;
  };
  assert.equal(await result("true test"), "done");
  assert.equal(await result("false test"), "in_progress");
});

test("the list disappears when it is done, and gives way when it is about something else", async () => {
  const files = await project({ "a.txt": "x" });
  const open = call("tasks", { tasks: [{ title: "Eins", status: "in_progress" }, { title: "Zwei", status: "pending" }] });
  const a = agent(files, [open, say("Pause"), call("read_file", { path: "a.txt" }), say(), call("tasks", { tasks: [{ title: "Neu", status: "in_progress" }] }), say(), say()]);
  await a.run("Auftrag", never());
  assert.equal(currentSteps(a, false)!.kind, "tasks"); // not finished: it stays
  await a.run("etwas anderes", never());
  assert.equal(a.tasks.length, 2);
  assert.equal(currentSteps(a, false)!.kind, "progress"); // the old list is not about this message
  await a.run("dritter Auftrag", never());
  assert.deepEqual(a.tasks.map((t) => [t.title, t.status]), [["Neu", "done"]]);
  assert.equal(currentSteps(a, false)!.kind, "tasks");
  await a.run("Danke", never());
  assert.equal(a.tasks.length, 0);
  assert.equal(currentSteps(a, false), null);
});

test("steps of an approved plan become the list; a rejected plan leaves it alone", async () => {
  const steps = [{ title: "Route anlegen", phase: "Umsetzung" }, { title: "Testen", phase: "Prüfung" }];
  const plan = async (answers: string[]) => {
    const seenAt: string[] = [];
    const a: Agent = agent(root, [
      call("tasks", { tasks: [{ title: "Code lesen", phase: "Planung", status: "in_progress" }, { title: "Nie begonnen", phase: "Planung", status: "pending" }] }),
      call("present_plan", { plan: "# Plan", steps }),
      say("ok"),
    ], { autoApprove: false, ask: async () => answers.shift() ?? "n" });
    a.mode = "plan";
    await a.run("x", never());
    seenAt.push(...a.tasks.map((t) => `${TASK_MARK[t.status]} ${t.phase}/${t.title}`));
    return { a, list: seenAt };
  };
  const yes = await plan(["y"]);
  assert.equal(yes.a.mode, "build");
  assert.deepEqual(yes.list, ["✓ Planung/Code lesen", "◐ Umsetzung/Route anlegen", "○ Prüfung/Testen"]);
  assert.match(lastResult(yes.a), /approved.*task list/s);
  const no = await plan(["anders bitte"]);
  assert.deepEqual(no.list, ["◐ Planung/Code lesen", "○ Planung/Nie begonnen"]);
  // models that leave the steps out still work
  const old = agent(root, [call("present_plan", { plan: "# Plan" }), say()], { autoApprove: false, ask: async () => "y" });
  old.mode = "plan";
  await old.run("x", never());
  assert.equal(old.mode, "build");
  assert.equal(old.tasks.length, 0);
});

test("line-by-line view: the whole list once, afterwards only what changed", async () => {
  resetScreen();
  const list = (a: string, b: string) => call("tasks", { tasks: [{ title: "Lesen", phase: "Planung", status: a }, { title: "Bauen", phase: "Umsetzung", status: b }] });
  await agent(root, [list("in_progress", "pending"), list("done", "in_progress"), list("done", "in_progress"), say()]).run("x", never());
  const shown = screen.split("\n").map((l) => l.trim()).filter((l) => /Lesen|Bauen|Planung|Umsetzung|^\d\/\d$/.test(l) && !l.startsWith("↗"));
  assert.deepEqual(shown, ["Planung", "◐ Lesen", "Umsetzung", "○ Bauen", "✓ Lesen", "◐ Bauen", "1/2"]);
});

// ------------------------------------------------------------------ counted by kodo

const states = (p: Progress, busy = false) => p.phases(busy).map((x) => `${x.name}:${x.state}:${x.details.join("+")}`);

test("progress: only what really happened, and a check only counts after the latest change", () => {
  const p = new Progress();
  assert.deepEqual(states(p, true), []);
  p.exploring("a.ts"), p.exploring("a.ts"), p.exploring("b.ts"), p.exploring();
  assert.deepEqual(states(p, true), ["Analyse:running:2 Dateien+1 Suche"]);
  p.fileChanged("a.ts");
  assert.deepEqual(states(p, true), ["Analyse:done:2 Dateien+1 Suche", "Umsetzung:running:1 Datei", "Prüfung:open:noch keine"]);
  p.commandStarted("ls -la")(true); // not a check
  assert.match(states(p).at(-1)!, /open:noch keine/);
  const done = p.commandStarted("npm test");
  assert.equal(states(p, true).at(-1), "Prüfung:running:npm test");
  assert.equal(states(p, false).at(-1), "Prüfung:open:nicht aktuell"); // stopped half way
  done(false);
  assert.equal(states(p).at(-1), "Prüfung:failed:npm test");
  assert.equal(p.checkFailed, true);
  p.fileChanged("a.ts");
  assert.equal(states(p).at(-1), "Prüfung:open:nicht aktuell");
  const build = p.commandStarted("make build");
  p.fileChanged("dist/a.js", true); // written by the check itself
  build(true);
  assert.equal(states(p).at(-1), "Prüfung:done:make build");
  assert.equal(p.checkFailed, false);
  p.reset();
  assert.deepEqual(states(p), []);
});

test("which commands count as a check", () => {
  const isCheck = (command: string) => {
    const p = new Progress();
    p.commandStarted(command)(true);
    return p.phases(false).length > 0;
  };
  for (const yes of ["npm test", "npm run lint", "npx tsc --noEmit", "node --test", "make test", "pytest -q", "cargo clippy", "go vet ./...", "./gradlew build", "mvn verify", "npm run test:unit"]) assert.ok(isCheck(yes), yes);
  for (const no of ["ls", "git status", "cat latest.txt", "echo contest", "git checkout -b x", "rm -rf attest", "npm install"]) assert.ok(!isCheck(no), no);
});

test("progress follows the tools, and starts again with a message, /undo and /rewind", async () => {
  const files = await project({ "a.txt": "alt", Makefile: "test:\n\t@echo ok\nkaputt:\n\t@exit 1\n" });
  const work = () => [call("read_file", { path: "a.txt" }), call("grep", { pattern: "alt" }), call("edit_file", { path: "a.txt", old_string: "alt", new_string: "neu" }), call("bash", { command: "make test" }), say()];
  const a = agent(files, [...work(), say("nur eine Antwort"), call("write_file", { path: "b.txt", content: "1\n" }), call("bash", { command: "make kaputt # test" }), say()]);
  const now = () => a.progress.phases(false).map((p) => `${p.name}:${p.state}`);
  await a.run("x", never());
  assert.deepEqual(now(), ["Analyse:done", "Umsetzung:done", "Prüfung:done"]);
  await a.run("Frage", never());
  assert.deepEqual(now(), []);
  await a.run("y", never());
  assert.deepEqual(now(), ["Umsetzung:done", "Prüfung:failed"]);
  await a.undo();
  assert.deepEqual(now(), []);
  a.progress.fileChanged("x");
  await a.rewind(a.turns[0]!, false);
  assert.deepEqual(now(), []);
});

// ------------------------------------------------------------------ sidebar

/** Agents in every state the sidebar can show. */
function variants(): Record<string, Agent> {
  const make = (prepare: (a: Agent) => void) => {
    const a = agent(root, []);
    a.session.title = "OAuth-Anmeldung einbauen und die alte Anmeldung entfernen, mit Tests";
    a.messages.push({ role: "user", content: "x" });
    a.contextTokens = 46_000;
    (a as any).provider.contextLimit = () => 200_000;
    a.usage.input = 170_000;
    prepare(a);
    return a;
  };
  const files = (a: Agent, n: number) => {
    for (let i = 0; i < n; i++) a.changes.record({ path: `src/sehr/langer/pfad/zur/datei-${i}.ts`, before: i % 2 ? null : Buffer.from("a"), after: Buffer.from("b") });
  };
  return {
    empty: agent(root, []),
    tasks: make((a) => ((a.tasks = JOB), (a.tasksUpdated = true))),
    plain: make((a) => ((a.tasks = [...Array(3).fill(task("Erledigt", "done")), task("Aktuelle Aufgabe", "in_progress"), ...Array(15).fill(task("Noch offen mit einem längeren Titel"))]), (a.tasksUpdated = true))),
    everything: make((a) => {
      a.tasks = Array.from({ length: 40 }, (_, i) => task(`Aufgabe ${i} mit einem Titel, der umbrechen muss`, i < 25 ? "done" : i === 25 ? "in_progress" : "pending", `Phase ${Math.floor(i / 6)}`));
      a.tasksUpdated = true;
      files(a, 20);
      a.opts.autoApprove = false;
      a.approvals.remember("files");
      a.approvals.remember("cmd:npm run build -- --mode production");
    }),
    progress: make((a) => {
      for (let i = 0; i < 12; i++) a.progress.exploring(`f${i}`), a.progress.exploring();
      a.progress.fileChanged("a"), files(a, 3);
      a.progress.commandStarted("npm run test -- --reporter=dot --watch=false")(true);
    }),
  };
}

test("sidebar: fills every window exactly, cuts nothing off, and always shows the current step", () => {
  for (const [name, a] of Object.entries(variants())) {
    for (const width of [30, 34, 39, 44]) {
      for (let height = 1; height <= 70; height++) {
        const rows = sidebar({ agent: a, root, width, height, busy: true, spin: "⠋" });
        const at = `${name} ${width}x${height}`;
        assert.equal(rows.length, height, at);
        for (const r of rows) assert.equal(displayWidth(r), width, `${at}: ${stripAnsi(r)}`);
        if (height < 5) continue; // no room for anything
        const text = plain(rows).map((r) => r.slice(3));
        assert.ok(text.at(-1), at); // the folder
        if (a.tasks.length) assert.ok(text.some((r) => r.includes("⠋")), `${at}\n${text.join("\n")}`);
        // a heading never stands alone, and there are never two empty rows between sections
        const body = text.slice(0, text.findLastIndex((r, i) => r && i < height - 1) + 1);
        body.forEach((r, i) => {
          if (/^[A-ZÄÖÜ]{5,}/.test(r)) assert.ok(body[i + 1], `${at}: ${r}\n${text.join("\n")}`);
          if (!r) assert.ok(body[i + 1], `${at}: two empty rows\n${text.join("\n")}`);
        });
        // every changed file is shown or counted
        const heading = body.findIndex((r) => r.startsWith("GEÄNDERT"));
        if (heading >= 0) {
          const section = body.slice(heading + 1, body.indexOf("", heading) < 0 ? undefined : body.indexOf("", heading));
          const hidden = Number(section[0]!.match(/… (\d+) weitere/)?.[1] ?? 0);
          assert.equal(section.filter((r) => /^[+~] /.test(r)).length + hidden, a.changedFiles().length, at);
        }
      }
    }
  }
});

test("sidebar: enough room shows everything, nothing is shortened that has a row of its own", () => {
  const { tasks, progress } = variants();
  const rows = (a: Agent, width: number) => plain(sidebar({ agent: a, root, width, height: 60, busy: false, spin: null })).map((r) => r.slice(3));
  const text = rows(tasks!, 44).join("\n");
  for (const s of ["SITZUNG", "1 Nachricht", "AUFGABEN", "Token sicher in der Sitzung", "MODELL", "MODUS", "KONTEXT", "46k/200k", "DATENSCHUTZ", "gespeichert: nichts"]) assert.ok(text.includes(s), s);
  assert.doesNotMatch(text, /FORTSCHRITT|GEÄNDERT/);
  // details that do not fit are left out as a whole
  assert.ok(rows(progress!, 44).includes("✓ Analyse    12 Dateien, 12 Suchen"));
  assert.ok(rows(progress!, 30).includes("✓ Analyse    12 Dateien"));
  tasks!.flows.push({} as any);
  assert.ok(rows(tasks!, 30).includes("gesendet: 1 Anfrage"));
});

test("sidebar: what runs without asking is always visible", () => {
  const a = agent(root, [], { autoApprove: false });
  const mode = () => plain(sidebar({ agent: a, root, width: 34, height: 40, busy: false, spin: null })).map((r) => r.slice(3)).join("\n").match(/MODUS\n([\s\S]*?)\n\n/)![1]!;
  assert.equal(mode(), "● build ändern & ausführen");
  a.approvals.remember("files");
  a.approvals.rules.push("npm test *");
  assert.match(mode(), /ohne Rückfrage: Dateien, npm\ntest \*/);
  a.opts.autoApprove = true;
  assert.match(mode(), /⚠ ohne Rückfrage · \/yolo/);
  a.mode = "plan"; // only reads anyway
  assert.equal(mode(), "● plan nur lesen");
});

// ------------------------------------------------------------------ in the full-screen view

/** Runs `work` with a window of this size; nothing is drawn on the real terminal. */
function sized<T>(cols: number, rows: number, work: () => T): T {
  const { write } = process.stdout;
  const old = [process.stdout.columns, process.stdout.rows];
  Object.assign(process.stdout, { columns: cols, rows, write: () => true });
  try {
    return work();
  } finally {
    Object.assign(process.stdout, { columns: old[0], rows: old[1], write });
  }
}

const screenOf = (a: Agent) => {
  const tui = new Tui(new App(a, root, {}), []) as any;
  tui.scheduleRender = () => {};
  const view = (cols: number, rows = 40) => sized(cols, rows, () => (tui.render(), tui.terminal.shown.map((r: string) => r.split("\0").map(stripAnsi)) as [string, string][]));
  return { tui, view, hasSide: (cols: number) => !!view(cols)[0]![1], press: (cols: number, name: string) => sized(cols, 40, () => tui.onKey("", { ctrl: true, name })) };
};

test("the sidebar comes with a job, stays until /clear, and Ctrl+B switches it", async () => {
  savePrefs({ sidebar: "auto" });
  const a = agent(root, []);
  a.messages.push({ role: "user", content: "x" });
  const s = screenOf(a);
  assert.deepEqual([79, 92, 119, 120].map(s.hasSide), [false, false, false, true]);
  a.tasks = JOB;
  assert.deepEqual([79, 91, 92, 120].map(s.hasSide), [false, false, true, true]);
  a.tasks = []; // done: the text must not jump back
  assert.equal(s.hasSide(100), true);
  a.reset();
  assert.equal(s.hasSide(100), false);

  s.press(100, "b"); // asked for: also in smaller windows, and kept
  assert.deepEqual([79, 80, 100].map(s.hasSide), [false, true, true]);
  assert.equal(loadPrefs().sidebar, "on");
  s.press(100, "b");
  assert.deepEqual([100, 200].map(s.hasSide), [false, false]);
  assert.equal(loadPrefs().sidebar, "off");
  assert.match(s.tui.hint, /Seitenleiste aus/);
  s.press(200, "b"); // automatic is enough here
  assert.equal(loadPrefs().sidebar, "auto");
  s.press(70, "b");
  assert.match(s.tui.hint, /mindestens 80 Spalten/);
  assert.equal(loadPrefs().sidebar, "auto");
  s.tui.note("kurz", 1); // goes away by itself, but never takes a newer one with it
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.tui.hint, "");
  s.tui.note("alt", 1), s.tui.note("neu", 60_000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.tui.hint, "neu");
});

test("/sidebar sets, saves and explains; the next start uses it", async () => {
  const a = agent(root, []);
  const s = screenOf(a);
  const lines = () => plain(s.tui.transcript.lines).filter(Boolean).slice(-1)[0];
  const before = getSink();
  s.tui.connect();
  try {
    await s.tui.app.handleInput("/sidebar off");
    assert.equal(lines(), "Seitenleiste: aus");
    assert.equal(s.hasSide(160), false);
    assert.equal(screenOf(a).hasSide(160), false);
    await s.tui.app.handleInput("/seitenleiste auto");
    assert.equal(s.hasSide(160), true);
    await s.tui.app.handleInput("/sidebar quatsch");
    assert.match(lines()!, /\/sidebar auto/);
    assert.equal(loadPrefs().sidebar, "auto");
  } finally {
    setSink(before);
  }
  resetScreen();
  await new App(a, root, {}).handleInput("/sidebar");
  assert.match(screen, /automatisch[\s\S]*nur in der Vollbild-Ansicht/);
});

test("without a sidebar the steps stand above the input box, in short windows on one row", () => {
  savePrefs({ sidebar: "off" });
  const a = agent(root, []);
  a.tasks = JOB;
  a.tasksUpdated = true;
  const s = screenOf(a);
  const main = (cols: number, rows: number) => s.view(cols, rows).map((r) => r[0].trimEnd());
  const tall = main(100, 30);
  assert.ok(tall.some((r) => /^ {2}Aufgaben 3\/6 · Umsetzung · ⌃B zeigt alle rechts$/.test(r)), tall.join("\n"));
  assert.ok(tall.some((r) => /◐ Token sicher/.test(r)));
  assert.ok(main(60, 30).some((r) => r === "  Aufgaben 3/6 · Umsetzung")); // too narrow for a sidebar: no such hint
  assert.equal(main(100, 14).filter((r) => /Token|Aufgaben|Route/.test(r)).length, 1);
  assert.equal(main(100, 9).filter((r) => /Token|Aufgaben|Route/.test(r)).length, 0);
  // finished: one row, the answer is what matters now
  a.tasks = JOB.map((t) => ({ ...t, status: "done" }));
  assert.deepEqual(main(100, 30).filter((r) => /Aufgaben|Route/.test(r)), ["  ✓ Aufgaben 6/6 · ⌃B zeigt alle rechts"]);
  assert.deepEqual(stepPanel({ kind: "progress", phases: [] }, 80, 40, null, true), []);
  savePrefs({ sidebar: "auto" });
});

test("/yolo is visible in every window, and off means asking about everything again", async () => {
  const a = agent(root, [], { autoApprove: false, rules: { allow: ["git status"], deny: [] } });
  const s = screenOf(a);
  const box = (cols: number) => s.view(cols, 24).map((r) => r[0]).find((r) => r.startsWith("╭─"))!;
  assert.doesNotMatch(box(100), /YOLO|OHNE/);
  resetScreen();
  await s.tui.app.handleInput("/yolo");
  for (const cols of [30, 45, 59, 60, 80, 120, 200]) assert.match(box(cols), /YOLO|OHNE RÜCKFRAGE/, String(cols));
  a.mode = "plan";
  assert.match(box(100), /PLAN/); // changes nothing anyway
  a.mode = "build";
  a.approvals.remember("files");
  a.approvals.rules.push("npm test *");
  await s.tui.app.handleInput("/yolo off");
  assert.equal(a.opts.autoApprove, false);
  assert.match(screen, /Zurückgenommen: Dateien, npm test \*/);
  assert.deepEqual(a.approvals.granted, []);
  assert.deepEqual(a.opts.rules!.allow, ["git status"]); // what is set up for good stays
  await s.tui.app.handleInput("/yolo off");
  assert.equal(a.opts.autoApprove, false); // not a switch when the state is named
  await s.tui.app.handleInput("/yolo vielleicht");
  assert.match(screen, /\/yolo on · \/yolo off/);
  assert.equal(a.opts.autoApprove, false);
});

test("\"for good\" survives /yolo off, \"always\" does not", async () => {
  const files = await project({ Makefile: "test:\n\t@echo ok\nlint:\n\t@echo ok\n" });
  const answers = ["d", "a"];
  const a = agent(files, [call("bash", { command: "make test" }), call("bash", { command: "make lint" }), say()], { autoApprove: false, ask: async () => answers.shift() ?? "n" });
  await a.run("x", never());
  assert.deepEqual(a.approvals.granted, ["make lint *"]);
  assert.deepEqual(a.opts.rules!.allow, ["make test *"]);
  a.approvals.forget();
  assert.deepEqual(a.opts.rules!.allow, ["make test *"]);
});

// ------------------------------------------------------------------ details of the conversation

test("requests with nothing in between share a line; each one still counts", () => {
  const before = getSink();
  const t = new Transcript();
  setSink(t);
  const flow = (...names: string[]) => flowLine({ time: new Date(), purpose: "Antwort", delivered: true, target: "KI", endpoint: "http://h/v1", model: "m", items: names.map((label) => ({ label, bytes: 10 })), totalBytes: 1024 });
  const rows = (width = 90) => plain(t.lines.flatMap((_, i) => t.rows(i, width, 214))).filter(Boolean);
  try {
    flow("a.ts");
    flow("Aufgabenliste"), flow("Aufgabenliste"), flow("Aufgabenliste");
    assert.deepEqual(rows(), ["↗ KI · h/v1 · 4 Anfragen · Aufgabenliste ×3, a.ts · 4,0 KB"]);
    assert.deepEqual(rows(42), ["↗ KI · h/v1 · 4 Anfragen · 4 neu · 4,0 KB"]);
    assert.deepEqual(rows(40), ["↗ KI · h/v1 · 4 Anfragen · 4,0 KB"]); // left out as a whole
    assert.deepEqual(rows(28), ["↗ KI · h/v1 · 4 Anfragen"]);
    toolLine("bash", "ls");
    flow("b.ts");
    assert.deepEqual(rows().slice(1), ["  ▸ Bash  ls", "↗ KI · h/v1 · b.ts · 1,0 KB"]);
    t.expanded = true; // Ctrl+O still lists every one
    assert.equal(rows().filter((r) => /Aufgabenliste 10 B/.test(r)).length, 3);
  } finally {
    setSink(before);
  }
});

test("line counts and changes are told as they are", async () => {
  assert.deepEqual(["", "a", "a\n", "a\nb", "a\nb\n", "\n"].map(lineCount), [0, 1, 1, 2, 2, 1]);
  const files = await project({ "a.txt": "eins\nzwei\n" });
  resetScreen();
  await agent(files, [
    call("write_file", { path: "neu.txt", content: "x\n" }),
    call("edit_file", { path: "a.txt", old_string: "zwei", new_string: "2" }),
    call("edit_file", { path: "a.txt", old_string: "eins\n", new_string: "" }),
    say(),
  ]).run("x", never());
  assert.match(screen, /neu\.txt \(1 Zeile\)/);
  assert.match(screen, /Neue Datei: \+1 Zeile\n/);
  assert.match(screen, /Änderung: \+1 −1 Zeilen\n/);
  assert.match(screen, /Änderung: −1 Zeile\n/);
  assert.match(screen, /\(1 Ersetzung\)/);
  await fs.rm(files, { recursive: true });
});

// ------------------------------------------------------------------ colors

/** Relative luminance of a color of the 256-color palette. */
function luminance(n: number): number {
  const level = (v: number) => (v ? 55 + v * 40 : 0);
  const rgb = n >= 232 ? Array(3).fill(8 + (n - 232) * 10) : [Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(level);
  const [r, g, b] = rgb.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: number, b: number) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

test("every text can be read in every theme", () => {
  const color = (kind: 38 | 48, n: number) => Number(paint(`\x1b[${kind};5;${n}m`).match(/5;(\d+)m/)![1]);
  /** `terminal`: background of the terminal, for the theme that has none of its own */
  const check = (name: string, terminal: number) => {
    setTheme(name);
    const page = THEMES.find((t) => t.name === name)!.base?.bg ?? terminal;
    const atLeast = (min: number, n: number, bg: number) => assert.ok(contrast(color(38, n), bg) >= min, `${name}: ${n} on ${bg} has ${contrast(color(38, n), bg).toFixed(1)}`);
    for (const bg of [page, color(48, 234), color(48, theme.panel)]) atLeast(7, theme.text, bg), atLeast(4.5, theme.muted, bg), atLeast(3, theme.faint, bg);
    for (const bg of [page, color(48, 234)]) for (const n of [theme.amber, theme.coral, theme.violet, theme.teal, theme.green, theme.red]) atLeast(3, n, bg);
  };
  try {
    for (const t of THEMES) check(t.name, 234);
    setTerminalBackground("rgb:ffff/ffff/ffff");
    check("auto", 231);
  } finally {
    setTerminalBackground("rgb:0000/0000/0000");
    setTheme("auto");
  }
});
