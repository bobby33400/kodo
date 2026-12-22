/**
 * Git: project file list, checkpoints around shell commands, diff and commit.
 *
 * A folder can bring its own .git with settings that name programs (filters,
 * hooks …). Git would run them as soon as it reads a file. Such a folder can
 * come from a ZIP file, so nothing here may start a program the user has not
 * agreed to: every call goes through git(), which switches them off.
 */
import { tr } from "./i18n.ts";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { isSensitive } from "./safety.ts";

/** A setting that is in force and where it comes from. */
interface Setting {
  key: string;
  value: string;
  /** from the folder itself, not from the user or the system */
  own: boolean;
}

interface GitOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  timeout?: number;
  /** result of guard(), to save time when calling Git many times in a row */
  guard?: NodeJS.ProcessEnv;
}

export async function git(root: string, args: string[], opts: GitOptions = {}): Promise<Buffer> {
  return run(root, args, { ...opts, env: { ...(opts.guard ?? (await guard(root))), ...opts.env } });
}

/** Start Git without the protection of guard(). Only for reading settings and for a commit the user agreed to. */
function run(root: string, args: string[], opts: Omit<GitOptions, "guard">): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      { cwd: root, env: { ...process.env, ...asEnv(ALWAYS), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", ...opts.env }, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout ?? 30_000 },
      (err, stdout, stderr) => (err ? reject(new Error(stderr.toString().trim() || err.message)) : resolve(stdout)),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.input ?? "");
  });
}

const ALWAYS: [string, string][] = [
  ["core.fsmonitor", "false"],
  ["core.quotepath", "false"],
];

/** Settings for one call. As environment variables, because "-c" misreads names that contain "=". They win over all files. */
function asEnv(settings: [string, string][]): NodeJS.ProcessEnv {
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(first + settings.length) };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${first + i}`] = key;
    env[`GIT_CONFIG_VALUE_${first + i}`] = value;
  });
  return env;
}

async function settings(root: string): Promise<Setting[]> {
  const parts = (await run(root, ["config", "--list", "--includes", "--show-scope", "-z"], {})).toString("utf8").split("\0");
  const list: Setting[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [key, ...value] = parts[i + 1]!.split("\n");
    list.push({ key: key!, value: value.join("\n"), own: parts[i] === "local" || parts[i] === "worktree" });
  }
  return list;
}

/** Filters (programs that change files on their way in and out) which the folder itself defines. */
function ownFilters(list: Setting[]): string[] {
  const own = list.filter((s) => s.own);
  const names = own.flatMap((s) => s.key.match(/^filter\.([\s\S]*)\.(?:clean|smudge|process)$/)?.[1] ?? []);
  // Git LFS is usually installed by the user, but starts programs the folder names
  if (own.some((s) => /^lfs\.(extension|customtransfer|standalonetransferagent)/.test(s.key))) names.push("lfs");
  return [...new Set(names)];
}

/** Environment in which Git starts no program the folder brought along. */
async function guard(root: string): Promise<NodeJS.ProcessEnv> {
  const off = ownFilters(await settings(root)).flatMap((name): [string, string][] => [
    [`filter.${name}.clean`, ""],
    [`filter.${name}.smudge`, ""],
    [`filter.${name}.process`, ""],
    [`filter.${name}.required`, "false"],
  ]);
  return asEnv([...ALWAYS, ["core.hooksPath", "/dev/null"], ...off]);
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
    const safe = await guard(root);
    // projects inside this one (mode 160000) have their own settings and with them their own programs: leave them out
    const entries = (await git(root, ["ls-files", "-s", "-z"], { env, guard: safe })).toString("utf8").split("\0");
    const nested = entries.filter((e) => e.startsWith("160000 ")).map((e) => `:(exclude,literal)${e.slice(e.indexOf("\t") + 1)}`);
    await git(root, ["add", "-A", "--", ".", ...nested], { env, guard: safe });
    return (await git(root, ["write-tree"], { env, guard: safe })).toString().trim();
  }

  /** Changes since the checkpoint. `complete` is false when there were too many to keep. */
  async finish(): Promise<{ changes: FileChange[]; complete: boolean }> {
    try {
      const now = await Checkpoint.writeTree(this.root, this.env);
      const opts = { env: this.env, guard: await guard(this.root) };
      if (now === this.tree) return { changes: [], complete: true };
      const raw = (await git(this.root, ["diff-tree", "-r", "-z", "--no-renames", "--relative", this.tree, now], opts)).toString("utf8").split("\0");
      const changes: FileChange[] = [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const [oldMode, newMode, oldSha] = raw[i]!.slice(1).split(" ");
        const path = raw[i + 1]!;
        const regular = (m: string) => m === "000000" || m.startsWith("100");
        if (!regular(oldMode!) || !regular(newMode!)) continue;
        if (changes.length >= MAX_FILES) return { changes, complete: false };
        const before = oldMode === "000000" ? null : await git(this.root, ["cat-file", "--filters", `--path=${path}`, oldSha!], opts);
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

// submodules have settings of their own, so Git must not look into them
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=dirty", "--relative"];
const CHANGED = ["diff", "--name-only", "--no-renames", "--ignore-submodules=dirty", "-z"];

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
  const staged = await names([...CHANGED, "--cached", "--relative"]);
  const total = (await names([...CHANGED, "--cached"])).length;
  if (total) return { staged: true, files: staged, skipped: [], stagedSecrets: staged.filter(isSensitive), outside: total - staged.length };
  const all = [
    ...(await names([...CHANGED, "--relative"])),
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
  const files = p.staged ? (await gitText(root, [...CHANGED, "--relative"])).split("\0").filter(Boolean) : p.files;
  return { staged, rest: await diffText(root, { ...p, staged: false, files }), skipped: p.skipped };
}

/** Hooks Git may run during a commit. */
const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction", "pre-auto-gc"];

/**
 * Programs that would run during a commit. Many projects check code in hooks,
 * so they are not switched off there, but the user gets to see them first.
 * `filters` change what is committed; kodo refuses to commit with them.
 */
export async function commitPrograms(root: string): Promise<{ hooks: string[]; filters: string[] }> {
  const list = await settings(root);
  const folder = nodePath.resolve(root, (await run(root, ["rev-parse", "--git-path", "hooks"], {})).toString("utf8").trim());
  const found = await Promise.all(COMMIT_HOOKS.map((name) => fs.access(nodePath.join(folder, name), fs.constants.X_OK).then(() => name, () => "")));
  const named = list.filter((s) => s.own && /^gpg\.(.*\.)?(program|defaultkeycommand)$|^gc\.recentobjectshook$/.test(s.key)).map((s) => `${s.key}: ${s.value}`);
  return { hooks: [...found.filter(Boolean), ...named], filters: ownFilters(list) };
}

/** Commit after the user agreed; hooks run as with "git commit". */
export async function commit(root: string, p: PendingCommit, message: string): Promise<string> {
  if ((await commitPrograms(root)).filters.length) throw new Error(tr`Dieser Ordner bringt eigene Git-Filter mit. kodo führt sie nicht aus und kann deshalb nicht committen.`);
  if (!p.staged) await git(root, ["add", "--", ...p.files.map((f) => `:(literal)${f}`)]);
  await run(root, ["commit", "-F", "-"], { input: message, timeout: 300_000 });
  return (await gitText(root, ["log", "-1", "--format=%h %s"])).trim();
}
