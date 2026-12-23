/**
 * The tools the model can call. Each has a description for the model (spec), a
 * schema that checks the input, and the code that runs. Whether a call is
 * allowed is decided elsewhere: agent/run-tools.ts and agent/approvals.ts.
 */
import { count, tr } from "./i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import { resolveInside, isSensitiveFile, relPath } from "./safety.ts";
import { runCommand, execText } from "./exec.ts";
import { TookTooLong, limited } from "./limited.ts";
import { lineCount } from "./text.ts";
import { gitFiles, isGitRepo, uncommitted } from "./git.ts";
import { skillFile, skillText, type Skill } from "./skills.ts";
import { ticketName } from "./ticket-id.ts";
import { hitList, type YouTrack } from "./youtrack.ts";

type BetaTool = Anthropic.Beta.Messages.BetaTool;

const MAX_OUTPUT = 30_000;
/** Bigger files would fill the memory. */
const MAX_READ_BYTES = 100_000_000;
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", ".venv", "__pycache__", ".cache"]);

export interface ToolContext {
  root: string;
  signal: AbortSignal;
  /** environment for shell commands (without keys and tokens) */
  env?: NodeJS.ProcessEnv;
  skills?: Skill[];
  /** set while tickets may be read */
  youtrack?: YouTrack | null;
}

export interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  /** true = changes files or runs commands → needs permission, not available in plan mode */
  mutating: boolean;
  schema: S;
  spec: BetaTool;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<string>;
  /** one-line summary shown in the UI */
  describe: (input: z.infer<S>) => string;
}

function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + tr`\n… [${s.length - max} Zeichen abgeschnitten]`;
}

function tool<S extends z.ZodTypeAny>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

// ---------------------------------------------------------------- read_file
const readFile = tool({
  name: "read_file",
  mutating: false,
  schema: z.object({
    path: z.string(),
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).optional(),
  }),
  spec: {
    name: "read_file",
    description:
      "Read a text file from the project. Returns lines prefixed with line numbers. Use offset/limit (1-based line numbers) for large files.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the project root" },
        offset: { type: "integer", description: "First line to read (1-based)" },
        limit: { type: "integer", description: "Max number of lines (default 2000)" },
      },
      required: ["path"],
    },
  },
  describe: (i) => i.path,
  async run(i, ctx) {
    const path = await resolveInside(ctx.root, i.path);
    const { size } = await fs.stat(path);
    if (size > MAX_READ_BYTES) throw new Error(tr`${i.path} ist mit ${Math.round(size / 1e6)} MB zu groß zum Lesen. Mit grep durchsuchen, oder mit bash einen Teil ausgeben.`);
    const buf = await fs.readFile(path);
    if (buf.subarray(0, 8000).includes(0)) throw new Error(tr`${i.path} ist keine Textdatei (${buf.length} Bytes). Bilder kann der Benutzer mit @ anhängen.`);
    const text = buf.toString("utf8");
    const lines = text.replace(/\n$/, "").split("\n");
    if (!text) return tr`(leere Datei)`;
    const start = (i.offset ?? 1) - 1;
    const slice = lines.slice(start, start + (i.limit ?? 2000));
    const out = slice.map((l, n) => `${String(start + n + 1).padStart(6)}\t${l}`).join("\n");
    const more = start + slice.length < lines.length ? tr`\n… (${lines.length} Zeilen gesamt)` : "";
    return truncate(out + more);
  },
});

// ---------------------------------------------------------------- write_file
const writeFile = tool({
  name: "write_file",
  mutating: true,
  schema: z.object({ path: z.string(), content: z.string() }),
  spec: {
    name: "write_file",
    description: "Create or overwrite a file with the given full content. Prefer edit_file for changes to existing files.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the project root" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
  },
  describe: (i) => `${i.path} (${count(lineCount(i.content), tr`Zeile`, tr`Zeilen`)})`,
  async run(i, ctx) {
    return applyChange(await planChange("write_file", i, ctx.root));
  },
});

// ---------------------------------------------------------------- edit_file
const editFile = tool({
  name: "edit_file",
  mutating: true,
  schema: z.object({
    path: z.string(),
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.boolean().optional(),
  }),
  spec: {
    name: "edit_file",
    description:
      "Replace an exact string in a file. old_string must match exactly (including whitespace) and be unique unless replace_all is true. Read the file first.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string", description: "Exact text to replace" },
        new_string: { type: "string", description: "Replacement text" },
        replace_all: { type: "boolean", description: "Replace every occurrence" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  describe: (i) => i.path,
  async run(i, ctx) {
    return applyChange(await planChange("edit_file", i, ctx.root));
  },
});

/** A file change that has been worked out but not written yet. */
export interface PlannedChange {
  /** normalized path inside the project */
  path: string;
  abs: string;
  before: Buffer | null;
  after: Buffer;
  result: string;
}

const readOrNull = async (file: string): Promise<Buffer | null> => {
  try {
    return await fs.readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/** Compute the new file content without touching the file, so it can be shown before asking. */
export async function planChange(
  name: "write_file" | "edit_file",
  i: { path: string; content?: string; old_string?: string; new_string?: string; replace_all?: boolean },
  root: string,
): Promise<PlannedChange> {
  const abs = await resolveInside(root, i.path);
  const path = relPath(root, abs);
  const before = await readOrNull(abs);
  if (name === "write_file") {
    return { path, abs, before, after: Buffer.from(i.content!, "utf8"), result: tr`Geschrieben: ${path}` };
  }
  if (!before) throw new Error(tr`Datei nicht gefunden: ${path}`);
  const text = before.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(before)) throw new Error(tr`Datei ist keine UTF-8-Textdatei und kann nicht bearbeitet werden`);
  const found = text.split(i.old_string!).length - 1;
  if (found === 0) throw new Error(tr`old_string wurde in der Datei nicht gefunden`);
  if (found > 1 && !i.replace_all) {
    throw new Error(tr`old_string kommt ${found}× vor – mehr Kontext angeben oder replace_all setzen`);
  }
  const next = i.replace_all ? text.split(i.old_string!).join(i.new_string!) : text.replace(i.old_string!, () => i.new_string!);
  return { path, abs, before, after: Buffer.from(next, "utf8"), result: tr`Bearbeitet: ${path} (${count(found, tr`Ersetzung`, tr`Ersetzungen`)})` };
}

/** Write exactly what was planned – unless the file changed in the meantime. */
export async function applyChange(p: PlannedChange): Promise<string> {
  const now = await readOrNull(p.abs);
  if (now === null ? p.before !== null : !p.before?.equals(now)) {
    throw new Error(tr`Die Datei wurde inzwischen von jemand anderem geändert. Bitte neu lesen und erneut versuchen.`);
  }
  await fs.mkdir(nodePath.dirname(p.abs), { recursive: true });
  await fs.writeFile(p.abs, p.after);
  return p.result;
}

// ---------------------------------------------------------------- bash
const bash = tool({
  name: "bash",
  mutating: true,
  schema: z.object({ command: z.string().min(1), timeout_ms: z.number().int().positive().optional() }),
  spec: {
    name: "bash",
    description:
      "Run a shell command in the project root and return stdout+stderr and the exit code. Each call is a fresh shell (no persistent cd/export). Default timeout 120s.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_ms: { type: "integer", description: "Timeout in milliseconds (max 600000)" },
      },
      required: ["command"],
    },
  },
  describe: (i) => i.command,
  async run(i, ctx) {
    const timeoutMs = Math.min(i.timeout_ms ?? 120_000, 600_000);
    return execText(await runCommand(i.command, { cwd: ctx.root, env: ctx.env, signal: ctx.signal, timeoutMs }));
  },
});

// ---------------------------------------------------------------- walk helpers
export async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = nodePath.join(dir, e.name);
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) yield* walk(full);
    } else if (e.isFile()) {
      yield full;
    }
  }
}

/**
 * Project files below a folder. In a Git project everything .gitignore
 * excludes is left out; elsewhere the usual build folders are skipped.
 */
export async function* projectFiles(dir: string): AsyncGenerator<string> {
  const listed = await gitFiles(dir);
  if (!listed) return yield* walk(dir);
  const paths = listed.filter((rel) => !rel.split("/").includes("node_modules")).map((rel) => nodePath.join(dir, rel));
  for await (const group of inGroups(paths)) {
    // deleted files are still listed, links could lead out of the project
    const isFile = await Promise.all(group.map((path) => fs.lstat(path).then((st) => st.isFile(), () => false)));
    yield* group.filter((_, i) => isFile[i]);
  }
}

/** Files handled at the same time: waiting for the disk one by one is what makes a search slow. */
const GROUP_SIZE = 64;

async function* inGroups(files: Iterable<string> | AsyncIterable<string>, size = GROUP_SIZE): AsyncGenerator<string[]> {
  let group: string[] = [];
  for await (const file of files) {
    group.push(file);
    if (group.length < size) continue;
    yield group;
    group = [];
  }
  if (group.length) yield group;
}

/** Time for checking one group with a pattern, in ms: a fixed part, and more for more text. */
const PATTERN_MS = 700;
const PATTERN_MS_PER_MB = 30;

/** Use a pattern of the model. One that would run forever becomes an error it can react to. */
function withPattern<T>(pattern: string, work: () => T, chars = 0): T {
  try {
    return limited(work, PATTERN_MS + (chars / 1e6) * PATTERN_MS_PER_MB);
  } catch (e) {
    if (!(e instanceof TookTooLong)) throw e;
    throw new Error(tr`Das Suchmuster ist zu aufwendig und wurde abgebrochen: ${pattern.slice(0, 200)} – einfacher formulieren, ohne Wiederholungen in Wiederholungen wie (a+)+`);
  }
}

/** Files whose path, seen from `base`, fits a file pattern. */
async function* matching(files: Iterable<string> | AsyncIterable<string>, base: string, pattern: string): AsyncGenerator<string> {
  const re = globToRegExp(pattern);
  for await (const group of inGroups(files, 2000)) yield* withPattern(pattern, () => group.filter((f) => re.test(relPath(base, f))));
}

// a file pattern such as "src/*.ts" as a regular expression; "**" also matches folders
function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") re += "(?:";
    else if (c === "}") re += ")";
    else if (c === ",") re += "|";
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

// ---------------------------------------------------------------- glob
const glob = tool({
  name: "glob",
  mutating: false,
  schema: z.object({ pattern: z.string().min(1), path: z.string().optional() }),
  spec: {
    name: "glob",
    description: 'Find files by glob pattern, e.g. "**/*.ts" or "src/**/*.{js,jsx}". Skips files excluded by .gitignore.',
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string", description: "Directory to search in (default: project root)" },
      },
      required: ["pattern"],
    },
  },
  describe: (i) => i.pattern,
  async run(i, ctx) {
    const base = await resolveInside(ctx.root, i.path ?? ".");
    const hits: string[] = [];
    for await (const f of matching(projectFiles(base), base, i.pattern)) {
      hits.push(nodePath.relative(ctx.root, f));
      if (hits.length >= 500) break;
    }
    return hits.length ? hits.sort().join("\n") : tr`Keine Treffer`;
  },
});

// ---------------------------------------------------------------- grep
const MAX_HITS = 300;

const grep = tool({
  name: "grep",
  mutating: false,
  schema: z.object({
    pattern: z.string().min(1),
    path: z.string().optional(),
    include: z.string().optional(),
    ignore_case: z.boolean().optional(),
  }),
  spec: {
    name: "grep",
    description: "Search file contents with a JavaScript regular expression. Returns file:line: text matches (max 300).",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression" },
        path: { type: "string", description: "Directory or file (default: project root)" },
        include: { type: "string", description: 'Glob filter for file names, e.g. "**/*.ts"' },
        ignore_case: { type: "boolean" },
      },
      required: ["pattern"],
    },
  },
  describe: (i) => `/${i.pattern}/${i.include ? " in " + i.include : ""}`,
  async run(i, ctx) {
    const re = new RegExp(i.pattern, i.ignore_case ? "i" : "");
    const base = await resolveInside(ctx.root, i.path ?? ".");
    const stat = await fs.stat(base);
    const all: AsyncIterable<string> | string[] = stat.isFile() ? [base] : projectFiles(base);
    const files = i.include ? matching(all, ctx.root, i.include) : all;
    /** text of a file, "secret", or null for binary and unreadable ones */
    const load = async (file: string) => {
      if (!stat.isFile() && (await isSensitiveFile(ctx.root, file))) return { file, secret: true };
      const { size } = await fs.stat(file).catch(() => ({ size: 0 }));
      if (size > MAX_READ_BYTES) return { file, big: true };
      const buf = await fs.readFile(file).catch(() => null);
      return { file, text: buf && !buf.subarray(0, 8000).includes(0) ? buf.toString("utf8") : null };
    };
    const hits: string[] = [];
    let secret = 0;
    let big = 0;
    /** Add the matching lines of a file. */
    const search = (file: string, text: string) => {
      const lines = text.split("\n");
      for (let n = 0; n < lines.length && hits.length < MAX_HITS; n++) {
        if (re.test(lines[n]!)) hits.push(`${nodePath.relative(ctx.root, file)}:${n + 1}: ${lines[n]!.slice(0, 300)}`);
      }
    };
    for await (const group of inGroups(files)) {
      const loaded = await Promise.all(group.map(load));
      secret += loaded.filter((f) => f.secret).length;
      big += loaded.filter((f) => f.big).length;
      const chars = loaded.reduce((sum, f) => sum + (f.text?.length ?? 0), 0);
      withPattern(i.pattern, () => loaded.forEach((f) => f.text && search(f.file, f.text)), chars);
      if (ctx.signal.aborted || hits.length >= MAX_HITS) break;
    }
    const note = secret ? tr`\n[${count(secret, tr`geschützte Datei`, tr`geschützte Dateien`)} mit möglichen Geheimnissen nicht durchsucht]` : "";
    const tooBig = big ? tr`\n[${count(big, tr`zu große Datei`, tr`zu große Dateien`)} nicht durchsucht]` : "";
    return (hits.length ? truncate(hits.join("\n")) : tr`Keine Treffer`) + note + tooBig;
  },
});

// ---------------------------------------------------------------- list_dir
const listDir = tool({
  name: "list_dir",
  mutating: false,
  schema: z.object({ path: z.string().optional() }),
  spec: {
    name: "list_dir",
    description: "List the entries of a directory (directories end with /).",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: [] },
  },
  describe: (i) => i.path ?? ".",
  async run(i, ctx) {
    const entries = await fs.readdir(await resolveInside(ctx.root, i.path ?? "."), { withFileTypes: true });
    return (
      entries
        .map((e) => (e.isDirectory() ? e.name + "/" : e.name))
        .sort()
        .join("\n") || tr`(leer)`
    );
  },
});

// ---------------------------------------------------------------- skill
const skill = tool({
  name: "skill",
  mutating: false,
  schema: z.object({ name: z.string().min(1), file: z.string().optional() }),
  spec: {
    name: "skill",
    description: "Load the instructions of a skill listed in <skills>, or one more file from its folder.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Name of the skill" },
        file: { type: "string", description: "Optional: a file inside the skill's folder, e.g. \"checklist.md\"" },
      },
      required: ["name"],
    },
  },
  describe: (i) => (i.file ? `${i.name} · ${i.file}` : i.name),
  async run(i, ctx) {
    const list = (ctx.skills ?? []).filter((s) => s.forModel);
    const s = list.find((x) => x.name === i.name.toLowerCase());
    if (!s) throw new Error(tr`Skill "${i.name}" gibt es nicht. Vorhanden: ${list.map((x) => x.name).join(", ") || "–"}`);
    return truncate(i.file ? await skillFile(s, i.file) : await skillText(s), 100_000);
  },
});

// ---------------------------------------------------------------- YouTrack
const tickets = ({ youtrack }: ToolContext): YouTrack => {
  if (!youtrack) throw new Error(tr`YouTrack ist nicht eingerichtet. Der Benutzer kann das mit /youtrack tun.`);
  return youtrack;
};

const youtrackRead = tool({
  name: "youtrack_read",
  mutating: false,
  schema: z.object({ id: z.string().trim().min(1).max(500), comments_from: z.coerce.number().int().min(1).nullish() }),
  spec: {
    name: "youtrack_read",
    description:
      "Read a ticket (issue) from the user's YouTrack: title, fields, description, links and the comment thread. Also reads articles of the knowledge base. Read-only: tickets cannot be changed or answered.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string", description: "ID of a ticket (ABC-123) or an article (ABC-A-12), or a link to it" },
        comments_from: { type: "integer", description: "Only for long threads: number of the first comment to show. Without it you get the latest ones" },
      },
      required: ["id"],
    },
  },
  describe: (i) => ticketName(i.id) + (i.comments_from ? tr` · Kommentare ab ${i.comments_from}` : ""),
  run: (i, ctx) => tickets(ctx).read(i.id, ctx.signal, i.comments_from ?? undefined),
});

const youtrackSearch = tool({
  name: "youtrack_search",
  mutating: false,
  schema: z.object({ query: z.string().trim().min(1).max(1000) }),
  spec: {
    name: "youtrack_search",
    description: "Find tickets in the user's YouTrack. Returns ID, title, state and assignee; read the ones that matter with youtrack_read.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: 'YouTrack search syntax or plain words, e.g. "project: ABC #Unresolved login", "for: me #Unresolved", "created: {This week}"' },
      },
      required: ["query"],
    },
  },
  describe: (i) => tr`Suche: ${i.query}`,
  run: async (i, ctx) => hitList(await tickets(ctx).search(i.query, ctx.signal), i.query),
});

// ---------------------------------------------------------------- talking to the user
// These three are carried out by the agent itself (see Agent.execTool).
const byAgent = async (): Promise<string> => {
  throw new Error("handled by the agent");
};

/** Text of at most `max` characters. Longer ones are cut: a long title is no reason to refuse the call. */
const shortText = (max: number) => z.string().trim().min(1).transform((s) => s.slice(0, max));
const step = {
  title: shortText(200),
  phase: z.string().nullish().transform((s) => s?.trim().slice(0, 40) || undefined),
};
const STEP_SPEC = {
  title: { type: "string", description: "Short, starts with a verb" },
  phase: { type: "string", description: "Part of the work it belongs to, in the user's language: usually planning, implementation, verification" },
};

const presentPlan = tool({
  name: "present_plan",
  mutating: false,
  schema: z.object({ plan: z.string().min(1), steps: z.array(z.object(step)).max(40).nullish() }),
  spec: {
    name: "present_plan",
    description: "Plan mode only: show the finished plan to the user and ask whether to carry it out. Use it once your research is done, not for answers to questions.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        plan: { type: "string", description: "The plan in Markdown: goal, steps with the files involved, how it will be verified" },
        steps: {
          type: "array",
          description: "The steps of the plan in order. They become the user's task list as soon as the plan is approved.",
          items: { type: "object", properties: STEP_SPEC, required: ["title", "phase"] },
        },
      },
      required: ["plan", "steps"],
    },
  },
  describe: () => "",
  run: byAgent,
});

const askUserTool = tool({
  name: "ask_user",
  mutating: false,
  schema: z.object({ question: z.string().min(1).max(2000), options: z.array(z.string().min(1).max(300)).max(6).optional() }),
  spec: {
    name: "ask_user",
    description:
      "Ask the user one question when the answer changes what you do and you cannot find it out yourself. Give 2-5 short options when there are clear alternatives; the user can always type something else. Do not use it to ask for permission: tools ask for that themselves.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, description: "Possible answers, best one first" },
      },
      required: ["question"],
    },
  },
  describe: (i) => i.question,
  run: byAgent,
});

/** Models that were trained with other tools use other words for the same status. */
const STATUS_WORDS: Record<string, string> = {
  completed: "done", complete: "done", finished: "done", "in-progress": "in_progress", active: "in_progress", todo: "pending", open: "pending", not_started: "pending",
};
const taskStatus = z.preprocess((s) => (typeof s === "string" ? (STATUS_WORDS[s.toLowerCase()] ?? s.toLowerCase()) : s), z.enum(["pending", "in_progress", "done"]));
const withoutCancelled = (list: unknown) => (Array.isArray(list) ? list.filter((t) => !/^cancell?ed$/i.test(String(t?.status))) : list);

const taskList = tool({
  name: "tasks",
  mutating: false,
  schema: z.object({ tasks: z.preprocess(withoutCancelled, z.array(z.object({ ...step, status: taskStatus })).max(40)) }),
  spec: {
    name: "tasks",
    description:
      "Show the user your task list, grouped by phase. It stands next to the conversation, and the user follows your progress there. Call it at the start of every job that takes more than two steps or changes more than one place, and again when a step is finished or the plan changes. Always send the whole list, together with your other tool calls in the same turn, so it costs no extra time. Keep exactly one task in_progress while you work, and mark a task done only when it really is. You need not call it again just to finish: the last task is checked off when you give your final answer. If you stop before something is finished, set it back to pending first. Skip it for questions and single small edits.",
    input_schema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: { ...STEP_SPEC, status: { type: "string", enum: ["pending", "in_progress", "done"] } },
            required: ["title", "phase", "status"],
          },
        },
      },
      required: ["tasks"],
    },
  },
  describe: (i) => `${i.tasks.filter((t) => t.status === "done").length}/${i.tasks.length}`,
  run: byAgent,
});

// ---------------------------------------------------------------- sub-agents
const agentTool = tool({
  name: "agent",
  mutating: false,
  schema: z.object({ agent: z.string().min(1), title: z.string().min(1).max(200), task: z.string().min(1) }),
  spec: {
    name: "agent",
    // the list of agents is added in Agent.toolSpecs
    description:
      "Send a sub-agent to search or review. It works with its own context, can only read, and returns a report. Use it when many files must be searched and only the answer matters, or for an independent review of finished work. For a known file or a single search use the normal tools, they are faster. Start several in one turn if their tasks do not depend on each other. Its report is a hint, not proof: check what matters.",
    input_schema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Name of the agent" },
        title: { type: "string", description: "3-6 words for the user, in their language" },
        task: { type: "string", description: "The full task. The agent does not see this conversation: include what it needs to know and what the report should contain." },
      },
      required: ["agent", "title", "task"],
    },
  },
  describe: (i) => `${i.agent} · ${i.title}`,
  run: byAgent,
});

/** Only for sub-agents: they have no shell to run git with. */
const changes = tool({
  name: "changes",
  mutating: false,
  schema: z.object({}),
  spec: {
    name: "changes",
    description: "Show all uncommitted changes of the project as a diff, including new files.",
    input_schema: { type: "object", properties: {}, required: [] },
  },
  describe: () => "",
  async run(_i, ctx) {
    if (!(await isGitRepo(ctx.root))) throw new Error(tr`Kein Git-Projekt.`);
    const { staged, rest, skipped } = await uncommitted(ctx.root);
    const parts = [staged && `Staged:\n${staged}`, rest && `${staged ? "Not staged:\n" : ""}${rest}`, skipped.length && `Not shown, may hold secrets: ${skipped.join(", ")}`].filter(Boolean);
    return truncate(parts.join("\n\n") || "No uncommitted changes.", 100_000);
  },
});

/** What sub-agents may use: nothing here changes files or runs programs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const SUB_TOOLS: ToolDef<any>[] = [readFile, glob, grep, listDir, changes];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ALL_TOOLS: ToolDef<any>[] = [readFile, writeFile, editFile, bash, glob, grep, listDir, skill, youtrackRead, youtrackSearch, presentPlan, askUserTool, taskList, agentTool];
