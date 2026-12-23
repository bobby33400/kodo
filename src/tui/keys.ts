/**
 * What every key does. A key goes through the layers below from top to bottom;
 * the first one that has a use for it takes it. The order therefore decides:
 * for example, Esc closes a side question before it aborts the model.
 */
import { tr } from "../i18n.ts";
import { droppedImage } from "../external.ts";
import type { Tui } from "../tui.ts";

/** A key press as Node's readline describes it. */
export type Key = { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean; sequence?: string };

/** true = the key was used, no other layer sees it. `text` is what the key would type. */
type Layer = (ui: Tui, key: Key, text: string | undefined) => boolean;

/** a pause this long means the user has finished the sentence and read the question */
const READING_PAUSE_MS = 700;
/** two presses of Esc within this time open the earlier messages */
const DOUBLE_ESC_MS = 800;

const LAYERS: Layer[] = [afterMarking, stillTyping, paste, disarmQuit, sideQuestion, control, shortcuts, search, question, scrolling, menu, editing, typing];

export function handleKey(ui: Tui, text: string | undefined, key: Key) {
  LAYERS.some((layer) => layer(ui, key, text));
}

const isCtrl = (key: Key, ...names: string[]) => !!key.ctrl && names.includes(key.name ?? "");
/** For use at the end of a layer: do something and take the key. */
const used = (_done: unknown) => true;

/** Any key removes a selection; Ctrl+C out of habit after copying does nothing else. */
function afterMarking(ui: Tui, key: Key): boolean {
  if (ui.mouse.selection) {
    ui.mouse.clear();
    ui.scheduleRender();
  }
  return isCtrl(key, "c") && ui.mouse.justCopied();
}

/** A question appeared while the user was typing: the rest of the sentence belongs to the message, not to the answer. */
function stillTyping(ui: Tui, key: Key, text: string | undefined): boolean {
  const now = Date.now();
  const pause = now - ui.lastKeyAt;
  ui.lastKeyAt = now;
  if (!ui.question || key.ctrl || key.name === "escape") return false;
  if (!ui.typingOn || pause >= READING_PAUSE_MS) {
    ui.typingOn = false;
    // approving several files in a row: a key pressed twice must not answer a question nobody has seen
    return now < ui.unseenUntil && ui.pasting === null && key.name !== "paste-start";
  }
  if (key.name === "backspace") ui.setAside = ui.setAside.slice(0, -1);
  else if (text && !key.meta && text >= " ") ui.setAside += text;
  return used(ui.scheduleRender());
}

/** The terminal announces pasted text, so line breaks in it do not send the message. */
function paste(ui: Tui, key: Key, text: string | undefined): boolean {
  if (key.name === "paste-start") {
    ui.pasting = "";
    return true;
  }
  if (ui.pasting === null) return false;
  if (key.name === "paste-end") {
    const pasted = ui.pasting;
    ui.pasting = null;
    // search text and short inputs such as keys are a single line
    if (ui.search || ui.question?.kind === "input") return used(ui.insert(pasted.trim().split("\n")[0]!));
    const picture = ui.question ? null : droppedImage(pasted);
    return used(ui.insert(picture ? ui.pictureToken(picture) : ui.input.collapse(pasted)));
  }
  if (key.name === "return" || key.name === "enter") ui.pasting += "\n";
  else if (key.name === "tab") ui.pasting += "\t";
  else if (text && !key.ctrl) ui.pasting += text.replace(/\r/g, "\n");
  return true;
}

/** Quitting takes two presses in a row; any other key in between cancels it. */
function disarmQuit(ui: Tui, key: Key): boolean {
  if (!isCtrl(key, "c", "d")) ui.quitArmed = 0;
  return false;
}

/** The panel of /btw: Esc closes it, PgUp and PgDn scroll it. */
function sideQuestion(ui: Tui, key: Key): boolean {
  if (!ui.aside || ui.question || ui.menu || ui.search) return false;
  if (key.name === "escape") return used(ui.closeAside());
  if (key.name !== "pageup" && key.name !== "pagedown") return false;
  ui.aside.scroll += key.name === "pageup" ? -4 : 4;
  return used(ui.scheduleRender());
}

/** Keys that work in every situation and leave the note in the status bar alone. */
function control(ui: Tui, key: Key): boolean {
  if (isCtrl(key, "c")) return used(ui.interrupt());
  if (isCtrl(key, "d")) {
    if (!ui.input.text && !ui.app.busy) ui.quit();
    return true;
  }
  if (isCtrl(key, "l")) {
    ui.terminal.wipe();
    return used(ui.render());
  }
  return false;
}

/** Ctrl shortcuts for editor, picture, details, sidebar, search and jumping between messages. */
function shortcuts(ui: Tui, key: Key): boolean {
  ui.hint = "";
  if (!key.ctrl) return false;
  switch (key.name) {
    case "g":
      return used(ui.openEditor());
    case "v":
      return used(ui.pasteImage());
    case "o":
      ui.transcript.expanded = !ui.transcript.expanded;
      return used(ui.scheduleRender());
    case "b":
      return used(ui.toggleSidebar());
    case "f":
      return used(ui.search ? ui.endSearch() : ui.startSearch());
    case "p":
      return used(ui.jumpToMessage(-1));
    case "n":
      return used(ui.jumpToMessage(1));
  }
  return false;
}

function search(ui: Tui, key: Key): boolean {
  return !!ui.search?.handleKey(key);
}

/** Choosing an answer with the arrow keys; typing one is handled like any other text. */
function question(ui: Tui, key: Key): boolean {
  const q = ui.question;
  if (!q) return false;
  // kodo's own questions (setup, rewind) can be cancelled; those of the model end with the abort
  if (key.name === "escape" && !ui.app.busy) return used(ui.answerQuestion(""));
  const n = ui.choices.length;
  const typed = !!ui.input.text;
  if (!n || (typed && !q.filter)) return false;
  const back = key.name === "up" || (key.name === "left" && !typed) || (key.name === "tab" && !!key.shift);
  const forward = key.name === "down" || (key.name === "right" && !typed) || (key.name === "tab" && !key.shift);
  if (!back && !forward) return false;
  if (q.selected < 0) q.selected = back ? n - 1 : 0;
  else q.selected = (q.selected + (back ? n - 1 : 1)) % n;
  return used(ui.scheduleRender());
}

function scrolling(ui: Tui, key: Key): boolean {
  if (key.name === "pageup") return used(ui.scrollBy(ui.viewportHeight() - 2));
  if (key.name === "pagedown") return used(ui.scrollBy(-(ui.viewportHeight() - 2)));
  if (key.shift && key.name === "up") return used(ui.scrollBy(1));
  if (key.shift && key.name === "down") return used(ui.scrollBy(-1));
  return false;
}

/** The "/" and "@" menu. */
function menu(ui: Tui, key: Key): boolean {
  const m = ui.menu;
  if (!m) return false;
  switch (key.name) {
    case "up":
    case "down":
      m.selected = (m.selected + (key.name === "up" ? m.items.length - 1 : 1)) % m.items.length;
      return used(ui.scheduleRender());
    case "tab":
      return used(ui.acceptMenu(false));
    case "escape":
      return used(ui.dismissMenu());
    case "return": {
      // a command typed in full is sent as it is
      const item = m.items[m.selected]!;
      if (ui.input.text.slice(m.from) === item.value && !item.submit) return false;
      return used(ui.acceptMenu(true));
    }
  }
  return false;
}

/** Keys that act on the text in the input box. */
function editing(ui: Tui, key: Key): boolean {
  const { input } = ui;
  /** the text changed / only the cursor moved */
  const edit = (_change: void) => used(ui.afterEdit());
  const move = (_move: void) => used(ui.scheduleRender());
  switch (key.name) {
    case "return":
      return used(ui.submit());
    case "enter": // Ctrl+J
      return used(ui.insert("\n"));
    case "escape":
      return used(escape(ui, key));
    case "tab":
      if (!input.text && !ui.question && !ui.app.busy) ui.app.toggleMode();
      return true;
    case "backspace":
      return edit(key.meta || key.ctrl ? input.deleteWordBack() : input.backspace(ui.app.pictures.keys()));
    case "delete":
      return edit(input.deleteForward());
    case "left":
      return move(key.meta ? input.wordLeft() : input.left());
    case "right":
      return move(key.meta ? input.wordRight() : input.right());
    case "home":
      return move(input.toLineStart());
    case "end":
      if (!input.text && ui.conversation.scroll) return used(ui.scrollToEnd());
      return move(input.toLineEnd());
    case "up":
    case "down":
      return used(lineOrHistory(ui, key.name === "up" ? -1 : 1));
  }
  if (!key.ctrl) return false;
  switch (key.name) {
    case "a":
      return move(input.toLineStart());
    case "e":
      return move(input.toLineEnd());
    case "u":
      return edit(input.deleteToStart());
    case "k":
      return edit(input.deleteToLineEnd());
    case "w":
      return edit(input.deleteWordBack());
  }
  return true; // other Ctrl combinations type nothing
}

/** Abort, scroll down, or (pressed twice) go back to an earlier message. */
function escape(ui: Tui, key: Key) {
  if (ui.app.busy) return ui.abort();
  if (ui.conversation.scroll) return ui.scrollToEnd();
  if (ui.input.text || !ui.app.agent.turns.length || ui.processing) return;
  // pressed quickly, both arrive as one key
  if (key.sequence === "\x1b\x1b" || Date.now() - ui.lastEsc < DOUBLE_ESC_MS) {
    ui.lastEsc = 0;
    return void ui.process("/rewind");
  }
  ui.lastEsc = Date.now();
  ui.hint = tr`Nochmal Esc: frühere Nachricht ändern`;
  ui.scheduleRender();
}

/** ↑ ↓: first between the lines of the text, then through earlier inputs. */
function lineOrHistory(ui: Tui, dir: -1 | 1) {
  if (ui.input.moveLine(dir)) return ui.scheduleRender();
  if (ui.question || ui.search || !ui.input.recall(dir)) return;
  ui.dismissMenu();
}

function typing(ui: Tui, key: Key, text: string | undefined): boolean {
  if (text && !key.meta && text >= " ") ui.insert(text);
  return true;
}
