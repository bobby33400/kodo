/** Tools with which the model talks to the user: questions, plans and the task list. */
import { tr } from "../i18n.ts";
import type { Agent } from "../agent.ts";
import { MarkdownStream } from "../markdown.ts";
import { clean } from "../safety.ts";
import { activity, hasActivityBar, out, section } from "../ui.ts";
import { ALL_FILES, ALWAYS, YES, askUser, isAlways, isNo, isYes } from "./approvals.ts";
import { TASK_MARK, type AskInfo, type Task } from "./types.ts";

const oneLine = (s: string) => clean(s).replace(/\s+/g, " ");

/** Print Markdown the model wrote outside of a streamed answer. */
function show(text: string) {
  section("assistant");
  out("\n");
  const markdown = new MarkdownStream(out);
  markdown.push(clean(text).trim());
  markdown.flush();
  out("\n");
  section("plain");
}

/** Answer of the user, or null when aborted. An empty answer is asked again. */
async function answerTo(agent: Agent, info: AskInfo): Promise<string | null> {
  for (;;) {
    const text = await askUser(agent.opts.ask!, info).catch(() => "");
    if (info.signal?.aborted) return null;
    if (text.trim()) return text.trim();
  }
}

/** "tasks": replace the task list. The full-screen view has its own place for it. */
export function showTasks(agent: Agent, tasks: Task[]): string {
  agent.tasks = tasks.map((t) => ({ ...t, title: oneLine(t.title) }));
  if (!hasActivityBar()) out("\n" + agent.tasks.map((t) => `  ${TASK_MARK[t.status]} ${t.title}`).join("\n") + "\n");
  activity(agent.tasks.find((t) => t.status === "in_progress")?.title ?? "");
  return "ok";
}

/** "present_plan": show the plan; approving it switches to build mode. Returns what the model is told. */
export async function presentPlan(agent: Agent, plan: string, signal: AbortSignal): Promise<string> {
  if (agent.mode !== "plan") return "Not in plan mode. The user expects you to do the work now, without a plan.";
  show(plan);
  if (!agent.opts.ask) return "The plan was shown. Nobody can approve it here; stop now.";
  const answer = await answerTo(agent, {
    label: tr`Plan umsetzen?`,
    options: [
      { key: YES, text: tr`Ja, umsetzen` },
      { key: ALWAYS, text: tr`Ja, und Dateiänderungen nicht einzeln abfragen` },
      { key: "n", text: tr`Nein, weiter planen` },
    ],
    other: tr`oder schreiben, was anders werden soll`,
    kind: "question",
    signal,
  });
  if (answer === null) return "Aborted by the user.";
  const a = answer.toLowerCase();
  if (isNo(a)) return "The user does not want to start yet. Stop here and wait for their next message.";
  if (!isYes(a) && !isAlways(a)) return `The user wants the plan changed: ${answer}\nRevise it and present it again.`;
  if (isAlways(a)) agent.approvals.remember(ALL_FILES);
  agent.mode = "build";
  return "The user approved the plan. You are in build mode now: carry it out.";
}

/** "ask_user": a question with suggested answers. Returns what the model is told. */
export async function askQuestion(agent: Agent, question: string, options: string[], signal: AbortSignal): Promise<string> {
  if (!agent.opts.ask) return "Nobody can answer here. Decide sensibly yourself and say what you assumed.";
  show(question);
  const answer = await answerTo(agent, {
    label: tr`Frage von kodo`,
    options: options.map((text, i) => ({ key: String(i + 1), text: oneLine(text) })),
    other: options.length ? tr`oder eigene Antwort tippen` : tr`Antwort tippen`,
    kind: "question",
    signal,
  });
  if (answer === null) return "Aborted by the user.";
  return `The user answered: ${options[Number(answer) - 1] ?? answer}`;
}
