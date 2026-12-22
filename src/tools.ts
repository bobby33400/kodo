import fs from "node:fs/promises";
import nodePath from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";

type BetaTool = Anthropic.Beta.Messages.BetaTool;

const MAX_OUTPUT = 30_000;
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", ".venv", "__pycache__", ".cache"]);

export interface ToolContext {
  root: string;
  signal: AbortSignal;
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
  return s.slice(0, max) + `\n… [${s.length - max} Zeichen abgeschnitten]`;
}

/** Resolve a model-supplied path and refuse anything that escapes the project root. */
export function safePath(root: string, p: string): string {
  const target = nodePath.resolve(root, p);
  const rel = nodePath.relative(root, target);
  if (rel === ".." || rel.startsWith(".." + nodePath.sep) || nodePath.isAbsolute(rel)) {
    throw new Error(`Pfad liegt außerhalb des Projekts: ${p}`);
  }
  return target;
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
    const text = await fs.readFile(safePath(ctx.root, i.path), "utf8");
    const lines = text.split("\n");
    const start = (i.offset ?? 1) - 1;
    const slice = lines.slice(start, start + (i.limit ?? 2000));
    const out = slice.map((l, n) => `${String(start + n + 1).padStart(6)}\t${l}`).join("\n");
    const more = start + slice.length < lines.length ? `\n… (${lines.length} Zeilen gesamt)` : "";
    return truncate(out + more) || "(leere Datei)";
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
  describe: (i) => `${i.path} (${i.content.split("\n").length} Zeilen)`,
  async run(i, ctx) {
    const target = safePath(ctx.root, i.path);
    await fs.mkdir(nodePath.dirname(target), { recursive: true });
    await fs.writeFile(target, i.content, "utf8");
    return `Geschrieben: ${i.path}`;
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
    const target = safePath(ctx.root, i.path);
    const text = await fs.readFile(target, "utf8");
    const count = text.split(i.old_string).length - 1;
    if (count === 0) throw new Error("old_string wurde in der Datei nicht gefunden");
    if (count > 1 && !i.replace_all) {
      throw new Error(`old_string kommt ${count}× vor – mehr Kontext angeben oder replace_all setzen`);
    }
    const next = i.replace_all ? text.split(i.old_string).join(i.new_string) : text.replace(i.old_string, () => i.new_string);
    await fs.writeFile(target, next, "utf8");
    return `Bearbeitet: ${i.path} (${i.replace_all ? count : 1} Ersetzung(en))`;
  },
});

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
  run(i, ctx) {
    return new Promise((resolve) => {
      const child = spawn("/bin/bash", ["-c", i.command], { cwd: ctx.root, env: process.env, signal: ctx.signal });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const timer = setTimeout(() => {
        out += "\n[Timeout – Prozess beendet]";
        child.kill("SIGKILL");
      }, Math.min(i.timeout_ms ?? 120_000, 600_000));
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve(`Fehler: ${e.message}`);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(truncate(`${out.trimEnd()}\n[exit ${code}]`.trimStart()));
      });
    });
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
    description: 'Find files by glob pattern, e.g. "**/*.ts" or "src/**/*.{js,jsx}". Skips .git, node_modules, build dirs.',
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
    const base = safePath(ctx.root, i.path ?? ".");
    const re = globToRegExp(i.pattern);
    const hits: string[] = [];
    for await (const f of walk(base)) {
      const rel = nodePath.relative(base, f).split(nodePath.sep).join("/");
      if (re.test(rel)) hits.push(nodePath.relative(ctx.root, f));
      if (hits.length >= 500) break;
    }
    return hits.length ? hits.sort().join("\n") : "Keine Treffer";
  },
});

// ---------------------------------------------------------------- grep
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
    const filter = i.include ? globToRegExp(i.include) : null;
    const base = safePath(ctx.root, i.path ?? ".");
    const stat = await fs.stat(base);
    const files: AsyncIterable<string> | string[] = stat.isFile() ? [base] : walk(base);
    const hits: string[] = [];
    outer: for await (const f of files) {
      const rel = nodePath.relative(ctx.root, f);
      if (filter && !filter.test(rel.split(nodePath.sep).join("/"))) continue;
      let text: string;
      try {
        const buf = await fs.readFile(f);
        if (buf.subarray(0, 8000).includes(0)) continue; // binary
        text = buf.toString("utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      for (let n = 0; n < lines.length; n++) {
        if (re.test(lines[n]!)) {
          hits.push(`${rel}:${n + 1}: ${lines[n]!.slice(0, 300)}`);
          if (hits.length >= 300) break outer;
        }
      }
    }
    return hits.length ? truncate(hits.join("\n")) : "Keine Treffer";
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
    const entries = await fs.readdir(safePath(ctx.root, i.path ?? "."), { withFileTypes: true });
    return (
      entries
        .map((e) => (e.isDirectory() ? e.name + "/" : e.name))
        .sort()
        .join("\n") || "(leer)"
    );
  },
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ALL_TOOLS: ToolDef<any>[] = [readFile, writeFile, editFile, bash, glob, grep, listDir];
