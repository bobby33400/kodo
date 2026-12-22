/** What stands around the conversation: start screen, task list, sidebar and gauges. Only drawing, no state. */
import { tr } from "../i18n.ts";
import { TASK_MARK, fmtTokens, type Agent, type Task } from "../agent.ts";
import { shortEndpoint } from "../dataflow.ts";
import { activePolicy } from "../policy.ts";
import { storage } from "../session.ts";
import { displayWidth, padTo, truncate, truncatePath, wrapAnsi } from "../text.ts";
import { accent, c, logoLines, theme } from "../ui.ts";
import { BG0, FG0, bg, bold, fg, shortDir } from "./style.ts";

export const SIDEBAR_WIDTH = 34;
/** the sidebar appears from this window width on */
export const SIDEBAR_MIN_COLS = 120;
const SIDEBAR_BACKGROUND = 234;
const MAX_TASK_ROWS = 6;

const faint = (s: string) => `${fg(theme.faint)}${s}${FG0}`;
const muted = (s: string) => `${fg(theme.muted)}${s}${FG0}`;

// ------------------------------------------------------------------ start screen

/** Logo, where requests go, and the most important keys, centered. */
export function welcome(agent: Agent, root: string, width: number, height: number): string[] {
  const key = (k: string, label: string) => `${fg(accent(agent.mode))}${k.padEnd(4)}${FG0}${muted(label.padEnd(18))}`;
  const target = [
    `${c.bold(agent.provider.label)} ${faint("·")} ${agent.opts.model}`,
    faint(`→ ${shortEndpoint(agent.provider.endpoint)}`),
    activePolicy() ? tr`${fg(theme.green)}● Admin-Freigabeliste aktiv${FG0}` : tr`${fg(theme.faint)}○ keine Admin-Freigabeliste${FG0}`,
    faint(truncatePath(shortDir(root), Math.min(56, width - 4))),
  ];
  const keys = [
    key("/", tr`Befehle`) + key("@", tr`Datei anhängen`),
    key("!", tr`Shell-Befehl`) + key("Tab", tr`Plan ↔ Build`),
    key("↑", tr`frühere Eingaben`) + key("Esc", tr`abbrechen`),
  ];
  const tip = tr`${fg(theme.faint)}Tipp: /init legt eine AGENTS.md für dieses Projekt an${FG0}`;
  const slogan = tr`${fg(theme.muted)}dein Coding-Agent im Terminal${FG0}`;
  // the first version that fits: small windows get less
  const versions = [
    [...logoLines(), "", slogan, "", ...target, "", ...keys, "", tip],
    [...logoLines(), "", ...target, "", ...keys],
    [...target, "", ...keys],
    target,
  ];
  return centered(versions.find((v) => v.length <= height) ?? target.slice(0, height), width, height);
}

function centered(block: string[], width: number, height: number): string[] {
  const blockWidth = Math.max(...block.map((l) => displayWidth(l)));
  const left = " ".repeat(Math.max(0, Math.floor((width - blockWidth) / 2)));
  const above = Math.max(0, Math.floor((height - block.length) / 2));
  const rows = [...Array<string>(above).fill(""), ...block.map((l) => (displayWidth(l) ? left + l : ""))];
  while (rows.length < height) rows.push("");
  return rows.slice(0, height);
}

// ------------------------------------------------------------------ tasks

const TASK_COLOR: Record<Task["status"], number> = { pending: theme.faint, in_progress: theme.amber, done: theme.green };
const doneCount = (tasks: Task[]) => `${tasks.filter((t) => t.status === "done").length}/${tasks.length}`;

/** Heading and tasks, at most `max` rows; the current task stays in view. */
function taskRows(tasks: Task[], width: number, max: number): string[] {
  if (!tasks.length) return [];
  const current = Math.max(0, tasks.findIndex((t) => t.status === "in_progress"));
  const room = Math.max(1, max - 1);
  const first = Math.max(0, Math.min(current - 1, tasks.length - room));
  return [
    faint(`${tr`Aufgaben`} ${doneCount(tasks)}`),
    ...tasks.slice(first, first + room).map((t) => {
      const title = truncate(t.title, width - 2);
      return `${fg(TASK_COLOR[t.status])}${TASK_MARK[t.status]}${FG0} ${t.status === "in_progress" ? title : muted(title)}`;
    }),
  ];
}

/** Task list above the input box, for windows without sidebar. */
export function taskPanel(tasks: Task[], width: number, windowRows: number): string[] {
  if (windowRows >= 18) return taskRows(tasks, width - 4, MAX_TASK_ROWS).map((r) => `  ${r}`);
  // short window: only the current task, on one row
  const now = tasks.find((t) => t.status === "in_progress");
  if (!now || windowRows < 10) return [];
  const count = doneCount(tasks);
  return [`  ${fg(theme.amber)}${TASK_MARK.in_progress}${FG0} ${truncate(now.title, width - 8 - count.length)} ${faint(count)}`];
}

// ------------------------------------------------------------------ gauges

/** e.g. "▰▰▰▱▱▱▱▱▱▱ 32 %  128k/400k"; only the number when the size of the window is unknown */
export function contextGauge(agent: Agent, width: number): string {
  const { contextTokens: tokens, contextLimit: limit } = agent;
  if (!tokens) return "";
  if (!limit) return tr`${fg(theme.muted)}Kontext ${fmtTokens(tokens)}${FG0}`;
  const percent = Math.min(100, Math.round((tokens / limit) * 100));
  const filled = Math.round((percent / 100) * width);
  const color = percent >= 85 ? theme.red : percent >= 60 ? theme.amber : theme.green;
  return `${fg(color)}${"▰".repeat(filled)}${faint("▱".repeat(width - filled))} ${percent} % ${faint(`${fmtTokens(tokens)}/${fmtTokens(limit)}`)}`;
}

export function costLabel(agent: Agent): string {
  const usd = agent.costUsd();
  return usd ? faint(`  ·  $${usd.toFixed(usd < 1 ? 3 : 2)}`) : "";
}

// ------------------------------------------------------------------ sidebar

/** Session details on the right (wide windows only), exactly `height` rows. */
export function sidebar(agent: Agent, root: string, height: number): string[] {
  const width = SIDEBAR_WIDTH - 4; // "│" + 2 spaces + text + 1 space
  const rows = [
    `${fg(theme.amber)}${bold("◆ kodo")}${FG0}`,
    "",
    ...section(tr`SITZUNG`, sessionRows(agent, width)),
    ...(agent.tasks.length ? section(tr`AUFGABEN`, taskRows(agent.tasks, width, 9).slice(1)) : []),
    ...section(tr`MODELL`, [
      truncate(agent.provider.label, width),
      `${fg(theme.muted)}${truncate(agent.opts.model, width - 12)}${fg(theme.faint)} · ${agent.opts.effort}${FG0}`,
      faint(`→ ${truncate(shortEndpoint(agent.provider.endpoint), width - 2)}`),
    ]),
    ...section(tr`MODUS`, [
      agent.mode === "plan"
        ? `${fg(theme.violet)}● plan${FG0} ${faint(tr`nur lesen`)}`
        : tr`${fg(theme.amber)}● build${FG0} ${fg(theme.faint)}ändern & ausführen${FG0}`,
    ]),
    ...section(tr`DATENSCHUTZ`, privacyRows(agent)),
    ...section(tr`KONTEXT`, [contextGauge(agent, 16) || tr`${fg(theme.faint)}noch nicht gemessen${FG0}`]),
    ...section(tr`VERBRAUCH`, usageRows(agent)),
  ];
  rows.push(...changedRows(agent, width, height - rows.length));

  while (rows.length < height - 1) rows.push("");
  rows.splice(height - 1);
  rows.push(faint(truncatePath(shortDir(root), width)));
  return rows.map((r) => `${bg(SIDEBAR_BACKGROUND)}${faint("│")}  ${padTo(truncate(r, width), width)} ${BG0}`);
}

const section = (title: string, rows: string[]) => [faint(title), ...rows, ""];

function sessionRows({ session }: Agent, width: number): string[] {
  const title = session.title || tr`neue Sitzung`;
  // tool results are stored as user messages too; only those with text come from the user
  const count = session.messages.filter((m) => m.role === "user" && (typeof m.content === "string" || (m.content ?? []).some((b) => b.type === "text"))).length;
  return [...wrapAnsi(title.trim(), width).slice(0, 3), faint(`${session.id} · ${count} ${count === 1 ? tr`Nachricht` : tr`Nachrichten`}`)];
}

function privacyRows(agent: Agent): string[] {
  const stored = storage.sessions ? tr`${fg(theme.amber)}Sitzungen${fg(theme.faint)}` : tr`nichts`;
  return [
    activePolicy() ? tr`${fg(theme.green)}●${FG0} Freigabeliste aktiv` : tr`${fg(theme.faint)}○ keine Freigabeliste${FG0}`,
    tr`${fg(theme.faint)}speichern: ${stored} · ${agent.flows.length} Anfragen${FG0}`,
  ];
}

function usageRows(agent: Agent): string[] {
  const u = agent.usage;
  const usd = agent.costUsd();
  return [
    `${fmtTokens(u.input + u.cacheRead + u.cacheWrite)} in ${faint("·")} ${fmtTokens(u.output)} out`,
    ...(usd === null ? [] : [muted(`≈ $${usd.toFixed(4)}`)]),
  ];
}

/** Changed files, as many as fit. */
function changedRows(agent: Agent, width: number, room: number): string[] {
  const files = agent.changedFiles();
  const heading = faint(tr`GEÄNDERT${files.length ? ` (${files.length})` : ""}`);
  if (!files.length) return [heading, tr`${fg(theme.faint)}noch keine Dateien${FG0}`];
  const shown = files.slice(0, Math.max(1, room - 4));
  const left = files.length - shown.length;
  return [
    heading,
    ...shown.map((f) => `${f.created ? `${fg(theme.green)}+` : `${fg(theme.amber)}~`}${FG0} ${truncatePath(f.path, width - 2)}`),
    ...(left ? [tr`${fg(theme.faint)}… ${left} weitere${FG0}`] : []),
  ];
}
