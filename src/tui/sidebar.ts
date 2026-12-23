/**
 * The sidebar: what is being worked on, what has changed, and where requests
 * go. When the window is too short for everything, details are left out one
 * after the other (see CUTS) – nothing may simply fall off the lower end.
 */
import { count, tr } from "../i18n.ts";
import { fmtTokens, type Agent } from "../agent.ts";
import { shortEndpoint } from "../dataflow.ts";
import { activePolicy } from "../policy.ts";
import { cleanLine } from "../safety.ts";
import { storage } from "../session.ts";
import { padTo, truncate, truncatePath, wrapAnsi } from "../text.ts";
import { theme } from "../ui.ts";
import { VERSION } from "../version.ts";
import { contextGauge } from "./panels.ts";
import { currentSteps, stepRows } from "./steps.ts";
import { BG0, FG0, bg, bold, faint, fg, line, muted, shortDir } from "./style.ts";

/** Window widths from which the sidebar is there: always, when there is a job to follow, and when the user asks for it. */
export const SIDEBAR_FROM = { always: 120, job: 92, wanted: 80 };

/** Wider windows leave more room for the titles of the tasks. */
export const sidebarWidth = (cols: number) => Math.max(30, Math.min(44, Math.round(cols * 0.28)));

const BACKGROUND = 234;
/** "│" + 2 spaces + text + 1 space */
const MARGIN = 4;

export interface SidebarView {
  agent: Agent;
  root: string;
  /** width of the whole sidebar */
  width: number;
  height: number;
  busy: boolean;
  /** animated sign for the current step */
  spin: string | null;
}

/** What is left out when space is short, the least important first. The current task stays to the end. */
const CUTS = ["usage", "manyFiles", "sessionDetails", "privacy", "longTitles", "doneTasks", "session", "model", "context", "laterTasks", "files", "mode"] as const;
type Cut = (typeof CUTS)[number];

/** Exactly `height` rows. */
export function sidebar(v: SidebarView): string[] {
  const inner = v.width - MARGIN;
  const room = v.height - 1; // the last row shows the folder
  const cuts = new Set<Cut>();
  let content = build(v, inner, cuts);
  for (const cut of CUTS) {
    if (content.length <= room) break;
    cuts.add(cut);
    content = build(v, inner, cuts);
  }
  if (content.length > room) content = build(v, inner, cuts, room);
  const rows = [...content.slice(0, room), ...Array<string>(Math.max(0, room - content.length)).fill(""), faint(truncatePath(cleanLine(shortDir(v.root)), inner))];
  return rows.slice(-v.height).map((r) => `${bg(BACKGROUND)}${line("│")}  ${padTo(truncate(r, inner), inner)} ${BG0}`);
}

/** All sections, one empty row between them. `limit` = cut the list of steps so that it fits. */
function build(v: SidebarView, width: number, cuts: Set<Cut>, limit?: number): string[] {
  const { agent } = v;
  const title = [`${fg(theme.amber)}${bold("◆ kodo")}${FG0} ${faint(VERSION)}`];
  const steps = stepSection(v, width, cuts);
  const others = [
    cuts.has("files") ? [] : fileSection(agent, width, cuts.has("manyFiles") ? 3 : 8),
    cuts.has("model") ? [] : modelSection(agent, width),
    cuts.has("mode") ? [] : modeSection(agent, width),
    cuts.has("context") ? [] : contextSection(agent, width, !cuts.has("usage")),
    cuts.has("privacy") ? [] : privacySection(agent, !cuts.has("usage")),
  ];
  const session = cuts.has("session") ? [] : sessionSection(agent, width, !cuts.has("sessionDetails"));
  if (limit !== undefined && steps.rows.length) {
    // even folded too long: keep the part around the current step
    const max = Math.max(1, limit - 3);
    const before = max > 1 ? 1 : 0;
    const first = Math.max(0, Math.min(steps.current - before, steps.rows.length - max));
    steps.rows = steps.rows.slice(first, first + max);
  }
  const list = steps.rows.length ? [steps.title, ...steps.rows] : [];
  return [title, session, list, ...others].filter((s) => s.length).flatMap((s, i) => (i ? ["", ...s] : s));
}

function stepSection({ agent, busy, spin }: SidebarView, width: number, cuts: Set<Cut>) {
  const steps = currentSteps(agent, busy);
  if (!steps) return { title: "", rows: [], current: 0 };
  return stepRows(steps, { width, spin, wrap: !cuts.has("longTitles"), foldDone: cuts.has("doneTasks"), foldLater: cuts.has("laterTasks") });
}

function sessionSection({ session }: Agent, width: number, details: boolean): string[] {
  const title = wrapAnsi(cleanLine(session.title || tr`neue Sitzung`).trim(), width);
  if (!details) return [truncate(title.join(" "), width)];
  // tool results are stored as user messages too; only those with text come from the user
  const messages = session.messages.filter((m) => m.role === "user" && (typeof m.content === "string" || (m.content ?? []).some((b) => b.type === "text"))).length;
  // the id is only of use for sessions that are stored
  const about = [storage.sessions ? session.id : "", messages ? (messages === 1 ? tr`1 Nachricht` : tr`${messages} Nachrichten`) : ""].filter(Boolean).join(" · ");
  return [faint(tr`SITZUNG`), ...title.slice(0, 3), ...(about ? [faint(about)] : [])];
}

/** Changed files, at most `max` of them. */
function fileSection(agent: Agent, width: number, max: number): string[] {
  const files = agent.changedFiles();
  if (!files.length) return [];
  // the latest are the most interesting; one more file is shown instead of "1 more"
  const shown = files.length > max + 1 ? files.slice(-max) : files;
  const hidden = files.length - shown.length;
  return [
    faint(`${tr`GEÄNDERT`} (${files.length})`),
    ...(hidden ? [faint(tr`… ${hidden} weitere`)] : []),
    ...shown.map((f) => `${f.created ? `${fg(theme.green)}+` : `${fg(theme.amber)}~`}${FG0} ${truncatePath(cleanLine(f.path), width - 2)}`),
  ];
}

function modelSection({ provider, opts }: Agent, width: number): string[] {
  return [
    faint(tr`MODELL`),
    truncate(provider.label, width),
    `${muted(truncate(opts.model, width - 12))} ${faint(`· ${opts.effort}`)}`,
    faint(`→ ${truncate(shortEndpoint(provider.endpoint), width - 2)}`),
  ];
}

/** The mode, and everything that runs without asking. */
function modeSection({ mode, opts, approvals }: Agent, width: number): string[] {
  const name = mode === "plan" ? `${fg(theme.violet)}● plan${FG0} ${faint(tr`nur lesen`)}` : tr`${fg(theme.amber)}● build${FG0} ${fg(theme.faint)}ändern & ausführen${FG0}`;
  const free = mode === "plan" ? [] : approvals.granted;
  if (mode !== "plan" && opts.autoApprove) return [faint(tr`MODUS`), name, `${fg(theme.red)}${tr`⚠ ohne Rückfrage · /yolo`}${FG0}`];
  return [faint(tr`MODUS`), name, ...(free.length ? wrapAnsi(tr`ohne Rückfrage: ${free.join(", ")}`, width).slice(0, 2).map(muted) : [])];
}

function contextSection(agent: Agent, width: number, details: boolean): string[] {
  const context = contextGauge(agent, Math.max(6, width - 20));
  if (!context) return []; // nothing measured yet
  const u = agent.usage;
  const usd = agent.costUsd();
  const usage = `${fmtTokens(u.input + u.cacheRead + u.cacheWrite)} in · ${fmtTokens(u.output)} out${usd === null ? "" : ` · ≈ $${usd.toFixed(4)}`}`;
  return [faint(tr`KONTEXT`), context, ...(details ? [muted(usage)] : [])];
}

function privacySection(agent: Agent, details: boolean): string[] {
  const stored = storage.sessions ? tr`${fg(theme.amber)}Sitzungen${fg(theme.faint)}` : tr`nichts`;
  return [
    faint(tr`DATENSCHUTZ`),
    activePolicy() ? tr`${fg(theme.green)}●${FG0} Freigabeliste aktiv` : tr`${fg(theme.faint)}○ keine Freigabeliste${FG0}`,
    tr`${fg(theme.faint)}gespeichert: ${stored}${FG0}`,
    ...(details && agent.canReadTickets ? [faint(tr`liest auch: YouTrack`)] : []),
    ...(details && agent.flows.length ? [faint(tr`gesendet: ${count(agent.flows.length, tr`Anfrage`, tr`Anfragen`)}`)] : []),
  ];
}
