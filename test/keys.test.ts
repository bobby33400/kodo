import { test } from "node:test";
import assert from "node:assert/strict";
import type { AskInfo } from "../src/agent.ts";
import { Tui } from "../src/tui.ts";

/** The input box without a terminal: nothing is drawn. */
function box(app: object = {}) {
  const tui = new Tui({ busy: false, agent: { turns: [{}], messages: [{}] }, ...app } as never, []) as unknown as {
    ask(info: AskInfo): Promise<string>;
    onKey(str: string | undefined, key: object): void;
    scheduleRender(): void;
    updateMenu(): void;
    process(text: string): Promise<void>;
    input: string;
    saved: string;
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
  assert.equal(tui.saved, "x");
  press("return");
  assert.equal(await answer, "sk-test");
  assert.equal(tui.input, "x");
});

test("a sentence still being typed cannot answer the agent's question", async () => {
  const { tui, type } = box({ busy: true });
  type("ja");
  void tui.ask({ label: "Erlauben?", options: [{ key: "j", text: "Ja" }], other: "" });
  type("j");
  assert.equal(tui.input, "");
  assert.equal(tui.saved, "jaj");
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
