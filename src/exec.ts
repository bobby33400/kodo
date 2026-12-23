/** Run shell commands so that timeouts and aborts end the whole process tree. */
import { tr } from "./i18n.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export interface ExecResult {
  output: string;
  /** exit code; null when killed */
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
  /** the shell ended, but something it started is still running */
  background: boolean;
}

/** bash. Where there is none, e.g. in Alpine Linux, the simple shell every system has. */
export const SHELL = ["/bin", ...(process.env.PATH ?? "").split(":").filter((d) => d.startsWith("/"))].map((d) => `${d}/bash`).find((p) => existsSync(p)) ?? "/bin/sh";

const MAX_KEEP = 2_000_000;
/** process groups that may still be alive; ended when kodo exits */
const groups = new Set<number>();
process.on("exit", () => groups.forEach(killGroup));

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

/**
 * Run a command with SHELL and collect its output. Never throws: failure, timeout and abort are in the result.
 * Returns when the shell ends, even if something it started in the background goes on.
 */
export function runCommand(
  command: string,
  opts: { cwd: string; signal: AbortSignal; env?: NodeJS.ProcessEnv; timeoutMs?: number; onData?: (s: string) => void },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const r: ExecResult = { output: "", code: null, timedOut: false, aborted: false, background: false };
    if (opts.signal.aborted) return resolve({ ...r, aborted: true });
    // own process group: killing it also ends everything the shell started
    const child = spawn(SHELL, ["-c", command], {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const pid = child.pid;
    if (pid) groups.add(pid);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      opts.signal.removeEventListener("abort", onAbort);
      if (pid && !r.background) groups.delete(pid);
      resolve(r);
    };
    const stop = () => {
      if (pid) killGroup(pid);
      finish();
    };
    const onAbort = () => {
      r.aborted = true;
      stop();
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          r.timedOut = true;
          stop();
        }, opts.timeoutMs)
      : undefined;
    let grace: NodeJS.Timeout | undefined;
    opts.signal.addEventListener("abort", onAbort);

    for (const s of [child.stdout, child.stderr]) {
      s.setEncoding("utf8"); // keeps characters intact across chunks
      s.on("data", (d: string) => {
        if (done) return;
        r.output += d;
        if (r.output.length > MAX_KEEP) r.output = "…" + r.output.slice(-MAX_KEEP / 2);
        opts.onData?.(d);
      });
    }
    child.on("error", (e) => {
      r.output += tr`Fehler: ${e.message}`;
      finish();
    });
    child.on("exit", (code) => {
      r.code = code;
      // Something still holds the output open (e.g. "server &"): do not wait for it.
      grace = setTimeout(() => {
        r.background = true;
        finish();
      }, 400);
    });
    child.on("close", finish);
  });
}

/** Shorten long output but keep the end – that is where errors are. */
export function headTail(s: string, max = 30_000): string {
  if (s.length <= max) return s;
  const head = Math.floor(max / 3);
  return tr`${s.slice(0, head)}\n… [${s.length - max} Zeichen ausgelassen] …\n${s.slice(-(max - head))}`;
}

/** Text the model gets back for a command. */
export function execText(r: ExecResult): string {
  const status = r.aborted
    ? tr`[vom Benutzer abgebrochen]`
    : r.timedOut
      ? tr`[Timeout – Prozess und alle Kindprozesse beendet]`
      : `[exit ${r.code}]${r.background ? tr` [ein gestarteter Hintergrundprozess läuft weiter, bis kodo endet]` : ""}`;
  return headTail(`${r.output.trimEnd()}\n${status}`.trimStart());
}
