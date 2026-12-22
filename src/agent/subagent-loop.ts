/** The loop of one sub-agent: ask the model, run its read-only tools, return its report. */
import { tr } from "../i18n.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { Completion, Provider } from "../providers/types.ts";
import type { MessageParam } from "../session.ts";

type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

const MAX_ROUNDS = 40;

export interface SubRun {
  task: string;
  provider: Provider;
  signal: AbortSignal;
  /** goes through Agent.request, so policy and data flow apply here as well */
  request(messages: MessageParam[]): Promise<Completion>;
  runTool(use: ToolUse): Promise<ToolResult>;
}

/** Old tool results make room when the context is full; the agent can read again. */
function shrink(messages: MessageParam[]) {
  const withResults = messages.flatMap((m, i) => (Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result") ? [i] : []));
  for (const i of withResults.slice(0, -1)) {
    const m = messages[i]!;
    messages[i] = { ...m, content: (m.content as ToolResult[]).map((b) => (b.type === "tool_result" ? { ...b, content: "[removed to save space, read again if needed]" } : b)) } as MessageParam;
  }
  return withResults.length > 1;
}

/**
 * Work on a task until there is a report. Throws if there is none.
 * After MAX_ROUNDS the agent has to report what it has.
 */
export async function runSubagent(r: SubRun): Promise<string> {
  const messages: MessageParam[] = [{ role: "user", content: [{ type: "text", text: r.task }] }];
  let retries = 0;
  let shrunk = false;
  for (let round = 1; ; round++) {
    const last = round >= MAX_ROUNDS;
    if (last) {
      const m = messages.at(-1)!;
      messages[messages.length - 1] = { ...m, content: [...(m.content as object[]), { type: "text", text: "You have used all your steps. Do not call tools any more. Report now what you found and what is still open." }] } as MessageParam;
    }
    let res: Completion;
    try {
      res = await r.request(messages);
      retries = 0;
    } catch (e) {
      if (r.signal.aborted) throw new Error(tr`Vom Benutzer abgebrochen`);
      if (r.provider.isContextOverflow(e) && !shrunk && shrink(messages)) {
        shrunk = true;
        continue;
      }
      if (r.provider.isRetryable(e) && retries++ < 2) continue;
      throw e;
    }
    if (r.signal.aborted) throw new Error(tr`Vom Benutzer abgebrochen`);
    if (res.stopReason === "refusal") throw new Error(tr`Das Modell hat diese Anfrage abgelehnt.`);
    messages.push({ role: "assistant", content: res.content } as MessageParam);
    if (res.stopReason === "pause_turn" && !last) continue;

    const uses = res.content.filter((b): b is ToolUse => b.type === "tool_use");
    if (!uses.length || last) {
      const report = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      if (!report) throw new Error(tr`Der Agent hat keinen Bericht geliefert.`);
      return res.stopReason === "max_tokens" ? `${report}\n[report cut off at the token limit]` : report;
    }
    // a call that was cut off must not run with half its input
    const results = await Promise.all(
      uses.map((u) => (res.stopReason === "max_tokens" ? { type: "tool_result" as const, tool_use_id: u.id, content: "Cut off at the token limit, call it again.", is_error: true } : r.runTool(u))),
    );
    messages.push({ role: "user", content: results });
  }
}
