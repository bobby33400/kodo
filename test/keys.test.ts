import { test } from "node:test";
import assert from "node:assert/strict";
import type { AskInfo } from "../src/agent.ts";
import { Tui } from "../src/tui.ts";
import { setLanguage } from "../src/i18n.ts";
import { agent, call, never, project, read, say } from "./helpers.ts";

/** The input box without a terminal: nothing is drawn. */
function box(app: object = {}) {
  const tui = new Tui({ busy: false, agent: { turns: [{}], messages: [{}] }, ...app } as never, []) as unknown as {
    ask(info: AskInfo): Promise<string>;
    onKey(str: string | undefined, key: object): void;
    scheduleRender(): void;
    updateMenu(): void;
    process(text: string): Promise<void>;
    input: { text: string };
    setAside: string;
    question: object | null;
  };
  tui.scheduleRender = () => {};
  tui.updateMenu = () => {};
  const type = (text: string) => [...text].forEach((ch) => tui.onKey(ch, { name: ch, sequence: ch }));
  const press = (name: string, more: object = {}) => tui.onKey(undefined, { name, ...more });
  return { tui, type, press };
}

test("an API key typed right after the previous answer never ends up in the message box", async () => {
  const { tui, type, press } = box();
  type("x"); // a key was pressed a moment ago
  const answer = tui.ask({ label: "Key", kind: "input", secret: true, options: [], other: "" });
  type("sk-test");
  assert.equal(tui.setAside, "x");
  press("return");
  assert.equal(await answer, "sk-test");
  assert.equal(tui.input.text, "x");
});

test("a sentence still being typed cannot answer the agent's question", async () => {
  const { tui, type } = box({ busy: true });
  type("ja");
  void tui.ask({ label: "Erlauben?", options: [{ key: "j", text: "Ja" }], other: "" });
  type("j");
  assert.equal(tui.input.text, "");
  assert.equal(tui.setAside, "jaj");
});

test("approving in a row: a key pressed twice answers nothing unseen and leaves nothing behind", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  const allow = { label: "Erlauben?", options: [{ key: "y", text: "Ja" }], other: "" };
  for (const draft of ["", "angefangen"]) {
    const { tui, type, press } = box({ busy: true });
    type(draft);
    t.mock.timers.tick(5000);
    const first = tui.ask(allow);
    type("y");
    press("return");
    assert.equal(await first, "y");
    const second = tui.ask(allow); // appears at once
    t.mock.timers.tick(100);
    type("y");
    press("return");
    assert.equal(tui.input.text, "");
    t.mock.timers.tick(250); // now the user can have seen it
    type("y");
    press("return");
    assert.equal(tui.question, null);
    assert.equal(await second, "y");
    assert.equal(tui.input.text, draft);
  }
  // pasted text is never taken apart, and needs its own Enter
  const { tui, type, press } = box({ busy: true });
  press("return");
  void tui.ask(allow);
  press("paste-start");
  type("lieber\r");
  press("paste-end");
  press("return");
  assert.equal(tui.input.text, "lieber\n");
});

test("filtered choices: the selected entry counts, an exact name is preselected", async () => {
  const options = ["m-30", "m-3", "m-31"].map((k) => ({ key: k, text: k }));
  const { tui, type, press } = box();
  const ask = () => tui.ask({ label: "Modell", kind: "input", filter: true, options, other: "" });
  let answer = ask();
  type("m-3");
  press("return");
  assert.equal(await answer, "m-3");
  answer = ask();
  type("m-3");
  press("down");
  press("return");
  assert.equal(await answer, "m-31");
  answer = ask();
  type("anderes");
  press("return");
  assert.equal(await answer, "anderes");
});

test("Esc Esc opens the earlier messages, pressed quickly or slowly", () => {
  const { tui, press } = box();
  const ran: string[] = [];
  tui.process = async (t) => void ran.push(t);
  press("escape", { sequence: "\x1b\x1b" });
  assert.deepEqual(ran, ["/rewind"]);
  press("escape", { sequence: "\x1b" });
  assert.equal(ran.length, 1);
  press("escape", { sequence: "\x1b" });
  assert.equal(ran.length, 2);
});

test("approval keys are y, a, n in every language; j and i still work", async () => {
  const root = await project();
  for (const lang of ["de", "en"] as const) {
    setLanguage(lang);
    for (const [answer, asked] of [["y", 2], ["j", 2], ["a", 1], ["i", 1]] as const) {
      const keys: string[] = [];
      const w = (n: string) => call("write_file", { path: `${lang}-${answer}-${n}`, content: "1" });
      const a = agent(root, [w("1"), w("2"), say()], { autoApprove: false, ask: async (_q, i) => (keys.push(i.options.map((o) => o.key).join("")), answer) });
      await a.run("x", never());
      assert.deepEqual(keys, Array(asked).fill("yan"), `${lang} ${answer}`);
      assert.equal(await read(root, `${lang}-${answer}-2`), "1");
    }
  }
  setLanguage("de");
});
