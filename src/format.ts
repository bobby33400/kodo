/**
 * Formatters: tidy up a file right after the model changed it, with the tool
 * the project already uses. Off until "/format on" (built-in ones) or until
 * "formatters" is set in ~/.kodo/config.json. They run programs from the
 * project, so the agent asks before the first run.
 */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";
import { diffLines } from "./diff.ts";
import { relPath } from "./safety.ts";

export interface Formatter {
  name: string;
  /** command that rewrites the file */
  write: string;
  /** command that succeeds if the file is formatted already */
  check?: string;
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const text = (p: string) => fs.readFile(p, "utf8").catch(() => "");

/** Folders from the file's own up to the project root. */
function parents(root: string, abs: string): string[] {
  const list: string[] = [];
  for (let d = nodePath.dirname(abs); ; d = nodePath.dirname(d)) {
    list.push(d);
    if (d === root || nodePath.dirname(d) === d) return list;
  }
}

async function inPath(program: string): Promise<boolean> {
  for (const dir of (process.env.PATH ?? "").split(":")) if (dir && (await exists(nodePath.join(dir, program)))) return true;
  return false;
}

const JS = /\.([cm]?[jt]sx?|json|jsonc|css)$/;
const PRETTIER = /\.([cm]?[jt]sx?|json|jsonc|css|scss|less|html|vue|svelte|md|mdx|ya?ml|graphql)$/;

/** The formatter of the project for this file, or null. */
async function builtIn(root: string, abs: string): Promise<Formatter | null> {
  const file = quote(relPath(root, abs));
  const dirs = parents(root, abs);
  const find = async (names: string[]) => {
    for (const d of dirs) for (const n of names) if (await exists(nodePath.join(d, n))) return nodePath.join(d, n);
    return null;
  };
  const local = async (program: string) => {
    const bin = await find([`node_modules/.bin/${program}`]);
    return bin && quote(`./${relPath(root, bin)}`);
  };
  const some = async (names: string[], test: RegExp) => {
    for (const d of dirs) for (const n of names) if (test.test(await text(nodePath.join(d, n)))) return true;
    return false;
  };

  if (JS.test(abs) && (await find(["biome.json", "biome.jsonc"]))) {
    const bin = await local("biome");
    if (bin) return { name: "biome", write: `${bin} format --write ${file}`, check: `${bin} format ${file}` };
  }
  if (PRETTIER.test(abs)) {
    const bin = await local("prettier");
    const used =
      bin &&
      ((await some(["package.json"], /"prettier"\s*:/)) ||
        (await find([".prettierrc", ".prettierrc.json", ".prettierrc.yml", ".prettierrc.yaml", ".prettierrc.js", ".prettierrc.mjs", ".prettierrc.cjs", "prettier.config.js", "prettier.config.mjs", "prettier.config.cjs"])));
    if (used) return { name: "prettier", write: `${bin} --write --log-level warn ${file}`, check: `${bin} --check ${file}` };
  }
  if (/\.pyi?$/.test(abs)) {
    if (((await find(["ruff.toml", ".ruff.toml"])) || (await some(["pyproject.toml"], /^\[tool\.ruff/m))) && (await inPath("ruff"))) {
      return { name: "ruff", write: `ruff format ${file}`, check: `ruff format --check ${file}` };
    }
    if ((await some(["pyproject.toml"], /^\[tool\.black/m)) && (await inPath("black"))) return { name: "black", write: `black -q ${file}`, check: `black -q --check ${file}` };
  }
  if (abs.endsWith(".go") && (await inPath("gofmt"))) return { name: "gofmt", write: `gofmt -w ${file}`, check: `test -z "$(gofmt -l ${file})"` };
  if (abs.endsWith(".rs") && (await inPath("rustfmt"))) {
    const cargo = await find(["Cargo.toml"]);
    const edition = (cargo && (await text(cargo)).match(/^edition\s*=\s*"(\d{4})"/m)?.[1]) || "2021";
    return { name: "rustfmt", write: `rustfmt --edition ${edition} ${file}`, check: `rustfmt --edition ${edition} --check ${file}` };
  }
  if (/\.(c|h|cc|cpp|cxx|hh|hpp|hxx)$/.test(abs) && (await find([".clang-format"])) && (await inPath("clang-format"))) {
    return { name: "clang-format", write: `clang-format -i ${file}`, check: `clang-format --dry-run -Werror ${file}` };
  }
  return null;
}

/** `custom`: file pattern -> command, e.g. { "*.sql": "sqlfluff fix $FILE" }. These win over the built-in ones. */
export async function findFormatter(root: string, abs: string, custom: Record<string, string>, useBuiltIn: boolean): Promise<Formatter | null> {
  const name = nodePath.basename(abs);
  for (const [patterns, command] of Object.entries(custom)) {
    const hit = patterns.split(",").some((p) => new RegExp(`^${p.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`).test(name));
    if (!hit) continue;
    const file = quote(relPath(root, abs));
    return { name: command.trim().split(/\s+/)[0]!.split("/").at(-1)!, write: command.includes("$FILE") ? command.replaceAll("$FILE", () => file) : `${command} ${file}` };
  }
  return useBuiltIn ? builtIn(root, abs) : null;
}

/** What the formatter changed, for the model: it has to know the text that is in the file now. */
export function formatNote(name: string, before: string, after: string): { note: string; changed: number } {
  if (before === after) return { note: "", changed: 0 };
  const lines = diffLines(before, after).filter((l) => l.kind === "+" || l.kind === "-");
  const head = tr`\nMit ${name} formatiert.`;
  if (lines.length > 60) return { note: head + tr` Viele Zeilen sehen jetzt anders aus: Lies die Datei neu, bevor du sie weiter bearbeitest.`, changed: lines.length };
  return { note: `${head}${tr` In der Datei steht jetzt:`}\n${lines.map((l) => `${l.kind}${l.text}`).join("\n")}`, changed: lines.length };
}
