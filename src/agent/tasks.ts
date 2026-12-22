/**
 * The task list the model keeps for the user, grouped by phase (planning,
 * implementation …). It stands next to the conversation; src/tui/steps.ts
 * draws it there.
 */
import type { Agent } from "../agent.ts";
import { cleanLine } from "../safety.ts";
import { activity, hasActivityBar, out } from "../ui.ts";
import { TASK_MARK, type Task } from "./types.ts";

export interface PhaseGroup {
  /** "" for tasks without a phase */
  name: string;
  tasks: Task[];
}

const oneLine = (s: string) => cleanLine(s).replace(/ {2,}/g, " ").trim();

/** "Planung: Code lesen": some models put the phase in front of the title. */
const WITH_PHASE = /^(\p{Lu}[\p{L} /&-]{2,24}):\s+(\S.*)$/u;

/** Clean up what the model sent. A task without a phase belongs to the one before it. */
export function tidyTasks(tasks: Task[]): Task[] {
  let list = tasks.map((t) => ({ ...t, title: oneLine(t.title), phase: oneLine(t.phase ?? "").replace(/\s*:$/, "") }));
  if (list.length > 1 && list.every((t) => !t.phase && WITH_PHASE.test(t.title))) {
    list = list.map((t) => {
      const [, phase, title] = t.title.match(WITH_PHASE)!;
      return { ...t, phase: phase!, title: title! };
    });
  }
  let phase = "";
  return list.map((t) => ({ ...t, phase: (phase = t.phase || phase) }));
}

/** Tasks by phase, in the order in which the phases first appear. */
export function byPhase(tasks: Task[]): PhaseGroup[] {
  const groups = new Map<string, PhaseGroup>();
  for (const t of tasks) {
    const name = t.phase ?? "";
    const group = groups.get(name.toLowerCase()) ?? { name, tasks: [] };
    groups.set(name.toLowerCase(), group);
    group.tasks.push(t);
  }
  return [...groups.values()];
}

/** e.g. "3/6" */
export const doneOf = (tasks: Task[]) => `${tasks.filter((t) => t.status === "done").length}/${tasks.length}`;

/** The "tasks" tool: replace the list. The full-screen view has its own place for it. */
export function showTasks(agent: Agent, tasks: Task[]): string {
  const before = agent.tasks;
  agent.tasks = tidyTasks(tasks);
  agent.tasksUpdated = true;
  if (!hasActivityBar()) print(before, agent.tasks);
  activity(agent.tasks.find((t) => t.status === "in_progress")?.title ?? "");
  return "ok";
}

/** Steps of an approved plan become the list; what was done for planning stays above them. */
export function startPlan(agent: Agent, steps: { title: string; phase?: string }[]) {
  const planning = agent.tasks.filter((t) => t.status !== "pending").map((t) => ({ ...t, status: "done" as const }));
  const next = tidyTasks(steps.map((s, i) => ({ ...s, status: i ? "pending" : "in_progress" })));
  showTasks(agent, [...planning, ...next]);
}

/**
 * The model has given its final answer: what it was working on is finished, so
 * it does not have to send the list once more. Tasks it never started stay open.
 */
export function checkOff(tasks: Task[]): Task[] {
  if (tasks.some((t) => t.status === "pending")) return tasks;
  return tasks.map((t) => ({ ...t, status: "done" }));
}

/** Line-by-line view: the whole list once, afterwards only what changed. */
function print(before: Task[], now: Task[]) {
  const same = before.length === now.length && now.every((t, i) => t.title === before[i]!.title);
  const line = (t: Task) => `  ${TASK_MARK[t.status]} ${t.title}\n`;
  if (same) {
    const changed = now.filter((t, i) => t.status !== before[i]!.status);
    if (changed.length) out(`\n${changed.map(line).join("")}  ${doneOf(now)}\n`);
    return;
  }
  out(`\n${byPhase(now).map((g) => (g.name ? `  ${g.name}\n` : "") + g.tasks.map(line).join("")).join("")}`);
}
