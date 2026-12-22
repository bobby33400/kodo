/**
 * Drawing the steps of the current job: the model's task list grouped by
 * phase, or – when it keeps none – what kodo has counted itself.
 */
import { tr } from "../i18n.ts";
import { TASK_MARK, type Agent, type Task } from "../agent.ts";
import type { Phase } from "../agent/progress.ts";
import { byPhase, doneOf, type PhaseGroup } from "../agent/tasks.ts";
import { padTo, truncate, wrapAnsi } from "../text.ts";
import { theme } from "../ui.ts";
import { FG0, bold, faint, fg, gauge, muted } from "./style.ts";

export type Steps = { kind: "tasks"; tasks: Task[] } | { kind: "progress"; phases: Phase[] };

/** The model's list as long as it is about the current message, otherwise what kodo has counted. null = nothing to show. */
export function currentSteps(agent: Agent, busy: boolean): Steps | null {
  const phases = agent.progress.phases(busy);
  if (agent.tasks.length && (agent.tasksUpdated || !phases.length)) return { kind: "tasks", tasks: agent.tasks };
  return phases.length ? { kind: "progress", phases } : null;
}

export interface StepSpace {
  width: number;
  /** animated sign for what is being worked on; null while kodo waits for the user */
  spin: string | null;
  /** long titles continue on the next row instead of being cut */
  wrap?: boolean;
  /** finished phases take one row, and so do finished tasks at the beginning of a phase */
  foldDone?: boolean;
  /** the same for what comes later */
  foldLater?: boolean;
}

export interface StepRows {
  /** heading, e.g. "AUFGABEN ▰▰▱▱ 2/4" */
  title: string;
  rows: string[];
  /** index of the row with the current step, to keep it visible */
  current: number;
}

export function stepRows(steps: Steps, space: StepSpace): StepRows {
  return steps.kind === "tasks" ? taskRows(steps.tasks, space) : phaseRows(steps.phases, space);
}

const running = (spin: string | null) => `${fg(theme.amber)}${spin ?? TASK_MARK.in_progress}${FG0}`;
const DONE = `${fg(theme.green)}${TASK_MARK.done}${FG0}`;
const OPEN = `${fg(theme.faint)}${TASK_MARK.pending}${FG0}`;
const FAILED = `${fg(theme.red)}✗${FG0}`;

// ------------------------------------------------------------------ the model's list

/** Upcoming tasks that stay visible when later ones are folded. */
const NEXT_TASKS = 2;
const TITLE_ROWS = 3;

function taskRows(tasks: Task[], space: StepSpace): StepRows {
  const done = tasks.filter((t) => t.status === "done").length;
  const groups = byPhase(tasks);
  const rows: string[] = [];
  let current = 0;
  /** the phase that is being worked on, or the first one with something left */
  const active = Math.max(groups.findIndex((g) => g.tasks.some((t) => t.status === "in_progress")), groups.findIndex(unfinished));
  groups.forEach((group, i) => {
    const finished = !unfinished(group);
    if (group.name && ((finished && space.foldDone) || (!finished && i > active && space.foldLater))) {
      rows.push(`${finished ? DONE : OPEN} ${muted(truncate(group.name, space.width - 8))} ${faint(doneOf(group.tasks))}`);
      return;
    }
    if (group.name) rows.push(`${phaseName(group, i === active, space.width - 6)} ${faint(doneOf(group.tasks))}`);
    const { shown, before, after } = folded(group, space);
    const indent = group.name ? " " : "";
    if (before) rows.push(`${indent}${DONE} ${muted(tr`${before} erledigt`)}`);
    for (const t of shown) {
      if (t.status === "in_progress") current = rows.length;
      rows.push(...taskRow(t, indent, space));
    }
    if (after) rows.push(`${indent}${OPEN} ${muted(tr`${after} weitere`)}`);
  });
  return { title: `${faint(tr`AUFGABEN`)} ${gauge(done / tasks.length, 8, theme.green)} ${done}/${tasks.length}`, rows, current };
}

const unfinished = (g: PhaseGroup) => g.tasks.some((t) => t.status !== "done");

function phaseName(group: PhaseGroup, active: boolean, width: number): string {
  const name = truncate(group.name, width);
  return active ? `${fg(theme.amber)}${bold(name)}${FG0}` : muted(name);
}

/** Leave out what is long done and what comes much later; both are only counted. */
function folded({ tasks }: PhaseGroup, { foldDone, foldLater }: StepSpace): { shown: Task[]; before: number; after: number } {
  const firstOpen = tasks.findIndex((t) => t.status !== "done");
  const before = foldDone && firstOpen > 1 ? firstOpen : 0;
  const lastBusy = tasks.findLastIndex((t) => t.status !== "pending");
  const end = foldLater ? Math.min(tasks.length, Math.max(lastBusy, before - 1) + 1 + NEXT_TASKS) : tasks.length;
  // a single one is shown instead of "1 more"
  const after = tasks.length - end > 1 ? tasks.length - end : 0;
  return { shown: tasks.slice(before, tasks.length - after), before, after };
}

function taskRow(t: Task, indent: string, { width, spin, wrap }: StepSpace): string[] {
  const mark = { done: DONE, pending: OPEN, in_progress: running(spin) }[t.status];
  const room = width - indent.length - 2;
  const color = t.status === "in_progress" ? (s: string) => s : muted;
  const lines = wrap ? wrapAnsi(t.title, room).slice(0, TITLE_ROWS) : [truncate(t.title, room)];
  return lines.map((l, i) => `${indent}${i ? " " : mark} ${color(l.trimStart())}`);
}

// ------------------------------------------------------------------ counted by kodo

function phaseRows(phases: Phase[], { width, spin }: StepSpace): StepRows {
  const nameWidth = Math.max(...phases.map((p) => p.name.length));
  const rows = phases.map((p) => {
    const mark = { done: DONE, failed: FAILED, open: OPEN, running: running(spin) }[p.state];
    const name = padTo(p.name, nameWidth);
    const room = width - nameWidth - 4;
    // details that do not fit are left out as a whole
    const details = p.details.reduce((s, d) => (s.length + d.length + 2 > room ? s : `${s}, ${d}`));
    return `${mark} ${p.state === "running" ? name : muted(name)}  ${faint(truncate(details, room))}`;
  });
  return { title: faint(tr`FORTSCHRITT`), rows, current: Math.max(0, phases.findIndex((p) => p.state === "running")) };
}

// ------------------------------------------------------------------ above the input box

const PANEL_ROWS = 5;

/** The same for windows without sidebar: heading and the tasks around the current one. */
export function stepPanel(steps: Steps | null, width: number, windowRows: number, spin: string | null, canOpenSidebar: boolean): string[] {
  if (steps?.kind !== "tasks") return []; // what kodo counts is only worth the space on the side
  const { tasks } = steps;
  const at = tasks.findIndex((t) => t.status === "in_progress");
  const now = tasks[at];
  if (windowRows < 18) {
    // short window: only the current task, on one row
    if (!now || windowRows < 10) return [];
    const total = doneOf(tasks);
    return [`  ${running(spin)} ${truncate(now.title, width - 8 - total.length)} ${faint(total)}`];
  }
  const first = Math.max(0, Math.min(at - 1, tasks.length - PANEL_ROWS));
  const heading = [`${tr`Aufgaben`} ${doneOf(tasks)}`, now?.phase ?? "", canOpenSidebar ? tr`⌃B zeigt alle rechts` : ""].filter(Boolean).join(" · ");
  if (tasks.every((t) => t.status === "done")) return [`  ${DONE} ${faint(truncate(heading, width - 6))}`]; // the answer is what matters now
  return [faint(truncate(heading, width - 4)), ...tasks.slice(first, first + PANEL_ROWS).flatMap((t) => taskRow(t, "", { width: width - 4, spin }))].map((r) => `  ${r}`);
}
