/** The lower part of the screen: input box with an open question, menu, and status bar. Only drawing. */
import { count, tr } from "../i18n.ts";
import { storage } from "../session.ts";
import { displayWidth, padTo, truncate } from "../text.ts";
import type { Tui } from "../tui.ts";
import { theme } from "../ui.ts";
import type { InputLayout } from "./input.ts";
import { contextGauge, costLabel } from "./panels.ts";
import { BG0, FG0, bg, bold, duration, faint, fg } from "./style.ts";

/** rows of the input text that are visible at once */
export const MAX_INPUT_ROWS = 6;
/** answers of a question that are visible at once */
export const MAX_CHOICES = 8;
const MAX_MENU_ROWS = 8;
const MENU_WIDTH = 76;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** Animated sign for work in progress; null while kodo waits for the user. */
export const spinSign = (ui: Tui) => (ui.app.busy && !ui.question ? SPINNER[ui.spinner % SPINNER.length]! : null);
/** black text on the colored badge */
const BADGE_TEXT = 16;

/** Color of the input box: shows at a glance what kodo expects. */
export function boxColor(ui: Tui): number {
  if (ui.question) return ui.question.kind && ui.question.kind !== "approval" ? theme.teal : theme.coral;
  return ui.search ? theme.teal : ui.accent;
}

// ------------------------------------------------------------------ menu

/** The "/" or "@" menu, laid over the lower end of the conversation. */
export function withMenu(ui: Tui, view: string[], width: number): string[] {
  if (!ui.menu) return view;
  const { items: all, selected } = ui.menu;
  const visible = Math.min(MAX_MENU_ROWS, all.length, view.length - 2);
  const first = Math.max(0, Math.min(selected - visible + 1, all.length - visible));
  const items = all.slice(first, first + visible);
  const panelWidth = Math.min(width - 4, MENU_WIDTH);
  const labelWidth = Math.min(30, Math.max(...items.map((it) => displayWidth(it.label ?? it.value))) + 2);

  const rows = items.map((it, n) => {
    const on = first + n === selected;
    const label = padTo(it.label ?? it.value, labelWidth);
    const hint = it.hint ?? "";
    const text = on ? ` ${fg(boxColor(ui))}›${FG0} ${bold(label)}${fg(theme.text)}${hint}` : `   ${label}${fg(theme.muted)}${hint}`;
    return `  ${bg(on ? theme.panelHi : theme.panel)}${padTo(truncate(text, panelWidth), panelWidth)}${FG0}${BG0}`;
  });
  const position = all.length > visible ? `${selected + 1}/${all.length} · ` : "";
  rows.push(`  ${bg(theme.panel)}${fg(theme.faint)}${padTo(tr`   ${position}↑↓ wählen · Tab/Enter übernehmen · Esc schließen`, panelWidth)}${FG0}${BG0}`);
  return [...view.slice(0, view.length - rows.length), ...rows];
}

// ------------------------------------------------------------------ input box

/** Border, answers to choose from, and the text; `top` is the first visible row of the text. */
export function inputBox(ui: Tui, layout: InputLayout, top: number, height: number, width: number): string[] {
  const border = (s: string) => `${fg(boxColor(ui))}${s}${FG0}`;
  const framed = (s: string) => `${border("│")} ${s} ${border("│")}`;
  return [
    topBorder(ui, width, border),
    ...choiceRows(ui, width - 4).map(framed),
    ...Array.from({ length: height }, (_, r) => framed(textRow(ui, layout, top + r))),
    bottomBorder(ui, width, border),
  ];
}

/** "╭─ BUILD ─────────── 2 Nachrichten warten ─╮" */
function topBorder(ui: Tui, width: number, border: (s: string) => string): string {
  const name = badge(ui, width);
  const room = width - 6 - displayWidth(name);
  const label = room < 6 ? "" : truncate(boxLabel(ui, width), room);
  const fill = width - 3 - displayWidth(name) - (label ? displayWidth(label) + 3 : 0);
  return (
    border("╭─") +
    `${bg(unasked(ui) ? theme.red : boxColor(ui))}${fg(BADGE_TEXT)}${bold(name)}${FG0}${BG0}` +
    border("─".repeat(Math.max(0, fill))) +
    (label ? ` ${label} ${border("─")}` : "") +
    border("╮")
  );
}

/** Everything the model does runs without asking (/yolo). That has to be visible at all times. */
const unasked = (ui: Tui) => ui.app.agent.opts.autoApprove && ui.app.agent.mode === "build" && !ui.question && !ui.search;

/** What the input box is for right now, on the left of its border. */
function badge(ui: Tui, width: number): string {
  if (unasked(ui)) return width < 60 ? " YOLO " : tr` BUILD · OHNE RÜCKFRAGE `;
  switch (ui.question?.kind ?? (ui.question ? "approval" : ui.search ? "search" : ui.app.agent.mode)) {
    case "approval":
      return tr` FREIGABE `;
    case "question":
      return tr` FRAGE `;
    case "input":
      return tr` EINGABE `;
    case "search":
      return tr` SUCHE `;
    case "plan":
      return " PLAN ";
    default:
      return " BUILD ";
  }
}

/** Right end of the upper border: what is asked, found, or waiting. */
function boxLabel(ui: Tui, width: number): string {
  const { question, search } = ui;
  const teal = (s: string) => `${fg(theme.teal)}${s}${FG0}`;
  if (question) return `${fg(theme.coral)}${truncate(question.label, Math.max(10, width - 24))}${FG0}`;
  if (search) {
    const n = search.hits.length;
    return teal(`${n ? tr`${search.at + 1} von ${n}` : ui.input.text ? tr`keine Treffer` : tr`Text eingeben`} · ↑ ↓ · Esc`);
  }
  const { scroll } = ui.conversation;
  if (scroll) return teal(tr`↑ ${count(scroll, tr`Zeile`, tr`Zeilen`)} · Esc springt nach unten`);
  if (ui.queue.length) return teal(count(ui.queue.length, tr`Nachricht wartet`, tr`Nachrichten warten`));
  return "";
}

/** Answers of an open question; nothing is preselected. */
function choiceRows(ui: Tui, width: number): string[] {
  if (!ui.question) return [];
  const { choices } = ui;
  const { selected } = ui.question;
  const first = Math.max(0, Math.min(selected - MAX_CHOICES + 1, choices.length - MAX_CHOICES));
  return choices.slice(first, first + MAX_CHOICES).map((o, n) => {
    const on = first + n === selected;
    // long lists are not chosen by letter
    const key = o.key.length > 2 ? "  " : `${o.key} `.padStart(2);
    const text = padTo(truncate(` ${on ? "›" : " "} ${o.text}`, width - key.length), width - key.length);
    return on ? `${bg(theme.panelHi)}${bold(text + key)}${BG0}` : text + faint(key);
  });
}

function textRow(ui: Tui, layout: InputLayout, row: number): string {
  const prompt = row > 0 ? "  " : ui.question ? `${fg(theme.coral)}? ${FG0}` : `${fg(boxColor(ui))}› ${FG0}`;
  const text = row === 0 && !ui.input.text ? placeholder(ui) : (layout.rows[row] ?? "");
  return prompt + padTo(truncate(ui.mouse.markInput(text, layout, row), layout.width), layout.width);
}

/** Shown while the box is empty. */
function placeholder(ui: Tui): string {
  if (ui.question) return ui.choices.length ? tr`${fg(theme.faint)}↑ ↓ wählen und Enter · ${ui.question.other}${FG0}` : faint(ui.question.other);
  if (ui.search) return tr`${fg(theme.faint)}im Verlauf suchen …${FG0}`;
  return faint(ui.app.busy ? tr`eingreifen: kodo liest deine Nachricht nach dem laufenden Schritt` : tr`Nachricht an kodo …`);
}

/** "╰─ ⏎ senden · … ────── Firmen-KI · modell-a ─╯" */
function bottomBorder(ui: Tui, width: number, border: (s: string) => string): string {
  const { agent } = ui.app;
  // with a sidebar, the model is shown there
  const model = ui.hasSidebar ? "" : ` ${truncate(`${agent.provider.label} · ${agent.opts.model}`, Math.max(4, width - 12))} `;
  const keys = tr` ⏎ senden · ⌃J neue Zeile · / Befehle `;
  const showKeys = !ui.question && !ui.search && displayWidth(model) + displayWidth(keys) + 6 <= width;
  const fill = width - 4 - displayWidth(model) - (showKeys ? displayWidth(keys) : 0);
  return border("╰─") + (showKeys ? faint(keys) : "") + border("─".repeat(Math.max(0, fill))) + `${fg(theme.muted)}${model}${FG0}` + border("─╯");
}

// ------------------------------------------------------------------ status bar

/** Last row: what kodo is doing on the left, context and cost on the right. */
export function statusBar(ui: Tui, width: number): string {
  const right = ui.hasSidebar ? "" : contextGauge(ui.app.agent, 10) + costLabel(ui.app.agent);
  const room = width - 3 - displayWidth(right);
  const left = truncate(status(ui, room), Math.max(4, room));
  const space = width - 2 - displayWidth(left) - displayWidth(right);
  return ` ${left}${" ".repeat(Math.max(1, space))}${right} `;
}

/** The most urgent message wins. */
function status(ui: Tui, room: number): string {
  const { agent, busy } = ui.app;
  if (ui.quitPending) return `${fg(theme.amber)}${tr`Nochmal Strg+C beendet kodo`}${storage.sessions ? "" : tr` – die Unterhaltung wird nicht gespeichert`}${FG0}`;
  if (ui.hint) return `${fg(theme.teal)}${ui.hint}${FG0}`;
  if (ui.question) return waitingForAnswer(ui);
  if (busy) return working(ui);
  if (agent.mode === "plan" && agent.messages.length) return `${fg(theme.violet)}${tr`Plan passt? /go setzt ihn um`}${FG0}`;
  return ready(ui, room);
}

function waitingForAnswer(ui: Tui): string {
  if ((ui.question!.kind ?? "approval") === "approval") return tr`${fg(theme.coral)}●${FG0} wartet auf deine Freigabe`;
  // only kodo's own questions can be cancelled
  return `${fg(theme.teal)}●${FG0} ${tr`wartet auf deine Antwort`}${ui.app.busy ? "" : ` ${faint(`· ${tr`Esc bricht ab`}`)}`}`;
}

function working(ui: Tui): string {
  const time = ui.busySince ? ` ${faint(duration(Date.now() - ui.busySince))}` : "";
  return `${fg(boxColor(ui))}${spinSign(ui)}${FG0} ${ui.activityText || tr`arbeitet`}${time} ${faint(`· ${tr`Esc bricht ab`}`)}`;
}

function ready(ui: Tui, room: number): string {
  const took = ui.lastTook >= 1000 ? ` · ${duration(ui.lastTook)}` : "";
  const keys = ui.transcript.empty ? "" : tr` · ⌃O Details ${ui.transcript.expanded ? tr`zu` : tr`auf`} · ⌃F suchen · ⌃P/⌃N Nachrichten`;
  return faint([tr`● bereit${took}${keys}`, tr`● bereit${took}`].find((t) => displayWidth(t) <= room) ?? "●");
}
