/** Git helpers: project file list, checkpoints around shell commands, diff and commit. */
import { tr } from "./i18n.ts";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { isSensitive } from "./safety.ts";

// never run programs a repository's own config might name
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];

export function git(root: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...SAFE, ...args],
      { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...opts.env }, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout ?? 30_000 },
      (err, stdout, stderr) => (err ? reject(new Error(stderr.toString().trim() || err.message)) : resolve(stdout)),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.input ?? "");
  });
}

export const gitText = async (root: string, args: string[]) => (await git(root, args)).toString("utf8");

export const isGitRepo = (root: string) => gitText(root, ["rev-parse", "--is-inside-work-tree"]).then((s) => s.trim() === "true", () => false);

/** Tracked and new files, without what .gitignore excludes. null = not a Git project. */
export async function gitFiles(dir: string): Promise<string[] | null> {
  try {
    const list = (await gitText(dir, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])).split("\0").filter(Boolean);
    return list.length ? [...new Set(list)] : null;
  } catch {
    return null;
  }
}

export interface FileChange {
  path: string;
  before: Buffer | null;
  after: Buffer | null;
}

const MAX_FILES = 500;

/**
 * Records which files a shell command changes, so /undo can take them back.
 * Uses a temporary index and object folder: the repository, its index and its
 * history stay untouched, and the temporary copy is deleted right after.
 */
export class Checkpoint {
  private root: string;
  private tmp: string;
  private env: NodeJS.ProcessEnv;
  private tree: string;

  private constructor(root: string, tmp: string, env: NodeJS.ProcessEnv, tree: string) {
    this.root = root;
    this.tmp = tmp;
    this.env = env;
    this.tree = tree;
  }

  /** Remember the current state of all files. null = not a Git project, or Git refused. */
  static async create(root: string): Promise<Checkpoint | null> {
    if (!(await isGitRepo(root))) return null;
    const tmp = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-cp-"));
    try {
      const path = async (p: string) => nodePath.resolve(root, (await gitText(root, ["rev-parse", "--git-path", p])).trim());
      const env = {
        GIT_INDEX_FILE: nodePath.join(tmp, "index"),
        GIT_OBJECT_DIRECTORY: nodePath.join(tmp, "objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: await path("objects"),
      };
      await fs.mkdir(env.GIT_OBJECT_DIRECTORY);
      await fs.copyFile(await path("index"), env.GIT_INDEX_FILE).catch(() => {});
      return new Checkpoint(root, tmp, env, await Checkpoint.writeTree(root, env));
    } catch {
      await fs.rm(tmp, { recursive: true, force: true });
      return null;
    }
  }

  private static async writeTree(root: string, env: NodeJS.ProcessEnv): Promise<string> {
    await git(root, ["add", "-A", "--", "."], { env });
    return (await git(root, ["write-tree"], { env })).toString().trim();
  }

  /** Changes since the checkpoint. `complete` is false when there were too many to keep. */
  async finish(): Promise<{ changes: FileChange[]; complete: boolean }> {
    try {
      const now = await Checkpoint.writeTree(this.root, this.env);
      if (now === this.tree) return { changes: [], complete: true };
      const raw = (await git(this.root, ["diff-tree", "-r", "-z", "--no-renames", "--relative", this.tree, now], { env: this.env })).toString("utf8").split("\0");
      const changes: FileChange[] = [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const [oldMode, newMode, oldSha] = raw[i]!.slice(1).split(" ");
        const path = raw[i + 1]!;
        const regular = (m: string) => m === "000000" || m.startsWith("100");
        if (!regular(oldMode!) || !regular(newMode!)) continue;
        if (changes.length >= MAX_FILES) return { changes, complete: false };
        const before = oldMode === "000000" ? null : await git(this.root, ["cat-file", "--filters", `--path=${path}`, oldSha!], { env: this.env });
        const after = newMode === "000000" ? null : await fs.readFile(nodePath.join(this.root, path)).catch(() => null);
        changes.push({ path, before, after });
      }
      return { changes, complete: true };
    } catch {
      return { changes: [], complete: false };
    } finally {
      await this.discard();
    }
  }

  discard() {
    return fs.rm(this.tmp, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ /diff and /commit

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--relative"];

export interface PendingCommit {
  /** true: the user staged files, commit exactly those */
  staged: boolean;
  files: string[];
  /** secret files that are left out */
  skipped: string[];
  /** staged secret files: the user put them there on purpose, but gets a warning */
  stagedSecrets: string[];
  /** staged files outside this project folder (project is part of a larger repository) */
  outside: number;
}

export async function pendingCommit(root: string): Promise<PendingCommit> {
  const names = async (args: string[]) => (await gitText(root, args)).split("\0").filter(Boolean);
  const staged = await names(["diff", "--cached", "--name-only", "--no-renames", "-z", "--relative"]);
  const total = (await names(["diff", "--cached", "--name-only", "--no-renames", "-z"])).length;
  if (total) return { staged: true, files: staged, skipped: [], stagedSecrets: staged.filter(isSensitive), outside: total - staged.length };
  const all = [
    ...(await names(["diff", "--name-only", "--no-renames", "-z", "--relative"])),
    ...(await names(["ls-files", "--others", "--exclude-standard", "-z"])),
  ];
  return { staged: false, files: all.filter((f) => !isSensitive(f)), skipped: all.filter(isSensitive), stagedSecrets: [], outside: 0 };
}

/** Diff text without the contents of secret files; new files are included in full. */
export async function diffText(root: string, p: PendingCommit): Promise<string> {
  const files = p.files.filter((f) => !isSensitive(f));
  if (!files.length) return "";
  let text = await gitText(root, [...DIFF, ...(p.staged ? ["--cached"] : []), "--", ...files.map((f) => `:(literal)${f}`)]);
  if (!p.staged) {
    const untracked = new Set((await gitText(root, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0"));
    for (const f of files.filter((x) => untracked.has(x))) {
      const abs = nodePath.join(root, f);
      if (!(await fs.lstat(abs)).isFile()) continue;
      const buf = await fs.readFile(abs);
      if (buf.subarray(0, 8000).includes(0) || buf.length > 200_000) text += tr`\nneue Datei ${f} (${buf.length} Bytes)\n`;
      else text += `\ndiff --git a/${f} b/${f}\nnew file\n+++ b/${f}\n${buf.toString("utf8").replace(/\n$/, "").split("\n").map((l) => "+" + l).join("\n")}\n`;
    }
  }
  return text;
}

/** All uncommitted changes; staged ones apart. Secret files are only named. */
export async function uncommitted(root: string): Promise<{ staged: string; rest: string; skipped: string[] }> {
  const p = await pendingCommit(root);
  const staged = p.staged ? await diffText(root, p) : "";
  const files = p.staged ? (await gitText(root, ["diff", "--name-only", "--no-renames", "-z", "--relative"])).split("\0").filter(Boolean) : p.files;
  return { staged, rest: await diffText(root, { ...p, staged: false, files }), skipped: p.skipped };
}

export async function commit(root: string, p: PendingCommit, message: string): Promise<string> {
  if (!p.staged) await git(root, ["add", "--", ...p.files.map((f) => `:(literal)${f}`)]);
  await git(root, ["commit", "-F", "-"], { input: message, timeout: 300_000 });
  return (await gitText(root, ["log", "-1", "--format=%h %s"])).trim();
}
