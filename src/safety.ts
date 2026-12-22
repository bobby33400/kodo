/** Project boundary, secret files and safe terminal output. */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";

function escapes(root: string, target: string): boolean {
  const rel = nodePath.relative(root, target);
  return rel === ".." || rel.startsWith(".." + nodePath.sep) || nodePath.isAbsolute(rel);
}

/**
 * Resolve a path and refuse anything outside the project – also through
 * symlinks: the real location of the path (or of its nearest existing parent)
 * must lie inside the real project folder.
 */
export async function resolveInside(root: string, p: string): Promise<string> {
  const target = nodePath.resolve(root, p);
  if (escapes(nodePath.resolve(root), target)) throw new Error(tr`Pfad liegt außerhalb des Projekts: ${p}`);
  const realRoot = await fs.realpath(root);
  for (let cur = target; ; cur = nodePath.dirname(cur)) {
    let real: string;
    try {
      real = await fs.realpath(cur);
    } catch {
      // a link that points nowhere: writing through it would create a file elsewhere
      if (await fs.lstat(cur).then(() => true, () => false)) {
        throw new Error(tr`Pfad führt über eine Verknüpfung ins Leere: ${p}`);
      }
      if (nodePath.dirname(cur) === cur) throw new Error(tr`Pfad nicht auflösbar: ${p}`);
      continue;
    }
    if (escapes(realRoot, real)) throw new Error(tr`Pfad führt über eine Verknüpfung aus dem Projekt heraus: ${p}`);
    return target;
  }
}

/** Path relative to the project, with "/" separators. */
export const relPath = (root: string, abs: string) => nodePath.relative(root, abs).split(nodePath.sep).join("/");

const SECRET_NAMES = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.(npmrc|netrc|pypirc|pgpass|htpasswd)$/i,
  /^credentials(\..+)?$/i,
  /^secrets?\.(json|ya?ml|toml|ini|txt|env)$/i,
];
const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kodo", ".git"]);

/** Files that usually hold passwords, keys or tokens. Templates such as .env.example are fine. */
export function isSensitive(path: string): boolean {
  const parts = path.split(/[\\/]/).filter((x) => x && x !== ".");
  const name = parts.at(-1) ?? "";
  if (parts[0] === ".kodo" && ["commands", "skills", "agents"].includes(parts[1] ?? "") && !SECRET_NAMES.some((re) => re.test(name))) return false;
  if (parts.some((x) => SECRET_DIRS.has(x.toLowerCase()))) return true;
  if (/\.(example|sample|template|dist)$/i.test(name)) return false;
  return SECRET_NAMES.some((re) => re.test(name));
}

/** Like isSensitive, but also looks at where a symlink really points. */
export async function isSensitiveFile(root: string, abs: string): Promise<boolean> {
  if (isSensitive(nodePath.relative(root, abs))) return true;
  try {
    return isSensitive(nodePath.relative(await fs.realpath(root), await fs.realpath(abs)));
  } catch {
    return false;
  }
}

const SECRET_ENV = /(API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

/** Environment for commands the model runs: without keys and tokens, unless listed in "passEnv". */
export function childEnv(hidden: string[] = [], pass: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!pass.includes(k) && (SECRET_ENV.test(k) || hidden.includes(k))) continue;
    env[k] = v;
  }
  return env;
}

/**
 * Make control characters visible. File contents, commands and model output
 * could otherwise move the cursor or hide text in an approval prompt.
 */
export function clean(s: string): string {
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\x1b/g, "␛")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "�");
}

/** The same for names, titles and labels, which have to stay on one line. */
export const cleanLine = (s: string) => clean(s).replace(/\s*\n\s*|\t/g, " ");

/** The colors and styles kodo uses: bold, italic … and the 256-color palette. "Hidden" (8) is not one of them. */
const STYLE = "(?:[0-479]|2[2-479]|[34]9|[34]8;5;\\d{1,3})";
const AFTER_ESC = `\\[(?:${STYLE}(?:;${STYLE})*)?m`;
const isOwnCode = new RegExp(`^\\x1b${AFTER_ESC}$`);
const OTHER_CODES = `[\\x00-\\x08\\x0b-\\x1a\\x1c-\\x1f\\x7f-\\x9f\\u202a-\\u202e\\u2066-\\u2069]|\\x1b(?!${AFTER_ESC})`;
const hasOtherCode = new RegExp(OTHER_CODES);
const otherCodes = new RegExp(OTHER_CODES, "g");

/**
 * Last filter before the terminal: of all control codes only kodo's own colors
 * pass. Texts from outside should have gone through clean() before; if that is
 * forgotten somewhere, they still cannot move the cursor, hide something, or
 * change the clipboard or the window title.
 */
export function onlyColors(s: string): string {
  if (!hasOtherCode.test(s)) return s;
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "") // window title, clipboard, links
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, (code) => (isOwnCode.test(code) ? code : "")) // moving the cursor, erasing, hiding
    .replace(otherCodes, "");
}
