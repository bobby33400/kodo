import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import nodePath from "node:path";
import { execFileSync } from "node:child_process";
import { Agent, type AgentOptions } from "../src/agent.ts";
import { newSession } from "../src/session.ts";
import { setSink } from "../src/ui.ts";

/** Everything a test file leaves in the temporary folder is in here, and goes away with it. */
const temp = await fs.realpath(await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-test-")));
process.env.TMPDIR = temp; // os.tmpdir() follows it, also in the programs a test starts
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
/** Empty settings folder, so the user's own settings neither matter nor change. */
process.env.KODO_HOME = await fs.mkdtemp(nodePath.join(temp, "home-"));

export let screen = "";
export const resetScreen = () => (screen = "");
setSink({ write: (s) => void (screen += s.replace(/\x1b\[[0-9;]*m/g, "")) });

export async function project(files: Record<string, string> = {}, git = false): Promise<string> {
  const root = await fs.mkdtemp(nodePath.join(temp, "project-"));
  for (const [p, text] of Object.entries(files)) {
    await fs.mkdir(nodePath.dirname(nodePath.join(root, p)), { recursive: true });
    await fs.writeFile(nodePath.join(root, p), text);
  }
  if (git) {
    sh(root, "init", "-q");
    sh(root, "config", "user.name", "T");
    sh(root, "config", "user.email", "t@example.com");
    sh(root, "add", "-A");
    sh(root, "commit", "-qm", "start");
  }
  return root;
}
export const sh = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
export const read = (root: string, p: string) => fs.readFile(nodePath.join(root, p), "utf8").catch(() => null);

export const say = (text = "ok") => ({ content: [{ type: "text", text }], stopReason: "end_turn" });
let n = 0;
export const call = (name: string, input: object) => ({ content: [{ type: "tool_use", id: `c${n++}`, name, input }], stopReason: "tool_use" });

/** Provider that plays back a script; requests are kept in `seen`. */
export function provider(script: unknown[], extra: object = {}) {
  const seen: { messages: unknown[] }[] = [];
  return {
    name: "openai", id: "p", label: "P1", endpoint: "http://p1/v1", defaultModel: "m", seen,
    async complete(args: { messages: unknown[] }) {
      seen.push(structuredClone(args));
      const s = script.shift() ?? say("(end of script)");
      if (s instanceof Error) throw s;
      return { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ...(s as object) };
    },
    isRetryable: () => false, isAbort: () => false, describeError: () => null, contextLimit: () => null,
    isContextOverflow: () => false, isUnavailable: (e: Error) => e.message === "down", ...extra,
  } as any;
}
export function agent(root: string, script: unknown[], opts: Partial<AgentOptions> = {}) {
  return new Agent(newSession(root, "m"), { provider: provider(script), model: "m", effort: "high", autoApprove: true, ...opts });
}
/** Wait for something that comes over the network. */
export async function until(happened: () => boolean) {
  for (const start = performance.now(); !happened(); await new Promise((r) => setTimeout(r, 2))) {
    if (performance.now() - start > 20_000) throw new Error(`never happened: ${happened}`);
  }
}
export const never = () => new AbortController().signal;
export const lastResult = (a: Agent) => {
  const m = a.messages.findLast((x) => x.role === "user" && Array.isArray(x.content) && x.content.some((b) => b.type === "tool_result"))!;
  return String((m.content as { content?: unknown }[])[0]!.content);
};
/** A server for one test. It never keeps the process alive: after a failed test nobody closes it. */
export async function server(handler: http.RequestListener) {
  const s = http.createServer(handler).unref().on("connection", (c) => c.unref());
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => { s.closeAllConnections(); s.close(); } };
}
