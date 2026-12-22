/** The "agent" tool: starts a sub-agent, which can only read, and returns its report. */
import { tr } from "../i18n.ts";
import type { Agent } from "../agent.ts";
import { headTail } from "../exec.ts";
import { isSensitiveFile, resolveInside } from "../safety.ts";
import { SUB_TOOLS } from "../tools.ts";
import { activity, agentLine, toolLabel } from "../ui.ts";
import { toolResult, type ToolResult, type ToolUse } from "./messages.ts";
import { SILENT, UnavailableError } from "./requests.ts";
import { agentPrompt, getsRules, type SubAgent } from "./subagent-files.ts";
import { runSubagent } from "./subagent-loop.ts";

interface Assignment {
  /** name of the sub-agent */
  agent: string;
  /** a few words for the user */
  title: string;
  task: string;
}

export class SubAgents {
  private running = 0;
  private agent: Agent;

  constructor(agent: Agent) {
    this.agent = agent;
  }

  /** Never throws: a problem with one sub-agent is reported to the model like any failed tool call. */
  async run(use: ToolUse, input: Assignment, signal: AbortSignal): Promise<ToolResult> {
    const view = agentLine(`${input.agent} · ${input.title.replace(/\s+/g, " ")}`);
    this.running++;
    this.showStatus();
    try {
      const report = headTail(await this.work(this.find(input.agent), input.task, signal, view));
      view.done(report, false);
      return toolResult(use, report);
    } catch (e) {
      const why = e instanceof UnavailableError ? `${e.message} (${e.detail})` : (this.agent.provider.describeError(e) ?? (e as Error).message);
      const text = tr`Fehler: ${why}`;
      view.done(text, true);
      return toolResult(use, text, true);
    } finally {
      this.running--;
      this.showStatus();
    }
  }

  private showStatus() {
    activity(this.running === 1 ? tr`1 Agent arbeitet` : this.running ? tr`${this.running} Agenten arbeiten` : "");
  }

  private find(name: string): SubAgent {
    const { agents } = this.agent.instructions;
    const found = agents.find((x) => x.name === name.toLowerCase());
    if (!found) throw new Error(tr`Den Agenten "${name}" gibt es nicht. Vorhanden: ${agents.map((x) => x.name).join(", ") || "–"}`);
    return found;
  }

  /** Give the task to a sub-agent with its own context and return its report. */
  private async work(who: SubAgent, task: string, signal: AbortSignal, view: ReturnType<typeof agentLine>): Promise<string> {
    const { agent } = this;
    const { instructions, opts, provider } = agent;
    const model = this.modelFor(who);
    const system = agentPrompt(who, { root: agent.root, rules: instructions.rules });
    const info = { purpose: "Agent" as const, who: who.name, prompt: { id: {}, contents: getsRules(who) ? instructions.ruleFiles : [] }, show: view.flow };
    return runSubagent({
      task,
      provider,
      signal,
      request: async (messages) => {
        view.now(tr`denkt nach`);
        const args = { model, effort: opts.effort, effortExplicit: !!opts.effortExplicit, system, tools: SUB_TOOLS.map((t) => t.spec), messages };
        const answer = await agent.requests.send(provider, args, SILENT, signal, info);
        agent.meter.add(answer.usage, model);
        return answer;
      },
      runTool: (use) => this.runTool(use, signal, view.now),
    });
  }

  /** The sub-agent's own model, always at the provider in use: its data goes nowhere else. */
  private modelFor(who: SubAgent): string {
    const { opts, provider } = this.agent;
    if (!who.model) return opts.model;
    const prefix = `${provider.id ?? provider.name}/`;
    const model = who.model.startsWith(prefix) ? who.model.slice(prefix.length) : who.model;
    if (opts.modelAllowed && !opts.modelAllowed(provider.id, model)) {
      throw new Error(tr`Der Agent "${who.name}" will das Modell "${who.model}" nutzen, das bei ${provider.label} nicht freigegeben ist. Es wird kein anderes Modell genommen.`);
    }
    return model;
  }

  /** Tool calls of a sub-agent. Nobody is asked here, so secret files are out of reach. */
  private async runTool(use: ToolUse, signal: AbortSignal, now: (text: string) => void): Promise<ToolResult> {
    const { root } = this.agent;
    const tool = SUB_TOOLS.find((t) => t.name === use.name);
    if (!tool) return toolResult(use, `Unknown tool: ${use.name}. You can only use: ${SUB_TOOLS.map((t) => t.name).join(", ")}`, true);
    const parsed = tool.schema.safeParse(use.input);
    if (!parsed.success) return toolResult(use, invalidInput(parsed.error.issues, use.input), true);
    const input = parsed.data;
    try {
      if (["read_file", "grep"].includes(tool.name) && (await isSensitiveFile(root, await resolveInside(root, input.path ?? ".")))) {
        return toolResult(use, `${input.path} may hold secrets. Sub-agents cannot read it; mention it in your report if it matters.`, true);
      }
      now(`${toolLabel(tool.name)} ${tool.describe(input)}`.trim());
      return toolResult(use, await tool.run(input, { root, signal }));
    } catch (e) {
      return toolResult(use, (e as Error).message, true);
    }
  }
}

/** Told to the model when it called a tool with the wrong input. */
export const invalidInput = (issues: { message: string }[], input: unknown) => JSON.stringify({ INVALID_INPUT: issues.map((i) => i.message), input });
