/** Project boundary, secret files and safe terminal output. */
import { tr } from "./i18n.ts";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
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
  /^\.env(rc|\..+)?$/i,
  /\.(pem|key|p8|p12|pfx|ppk|keystore|jks|ovpn|agekey)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials|vault-token|terraformrc|my\.cnf|s3cfg|boto)$/i,
  /^credentials(\..+)?$|[-_.]credentials\.json$/i,
  /^secrets?\.(json|ya?ml|toml|ini|txt|env)$/i,
  /\.tfvars(\.json)?$|\.tfstate(\..*)?$/i,
  /^kubeconfig(\..+)?$|\.kubeconfig$/i,
  /^service[-_]?account.*\.json$/i,
  /^wp-config\.php$/i,
];
const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kodo", ".git", ".kube"]);

/** Files that usually hold passwords, keys or tokens. Templates such as .env.example are fine. */
export function isSensitive(path: string): boolean {
  const parts = path.split(/[\\/]/).filter((x) => x && x !== ".");
  const name = parts.at(-1) ?? "";
  if (parts[0] === ".kodo" && ["commands", "skills", "agents"].includes(parts[1] ?? "") && !SECRET_NAMES.some((re) => re.test(name))) return false;
  if (parts.some((x) => SECRET_DIRS.has(x.toLowerCase()))) return true;
  if (/\.(example|sample|template|dist)$/i.test(name)) return false;
  if (/(^|\/)\.docker\/config\.json$/i.test(parts.join("/"))) return true;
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

/** Folders of every user in which hardly anyone keeps a project directly. */
const PRIVATE_FOLDERS = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public", "Videos"];

/** Linux names them in the user's language, e.g. "Dokumente", and keeps a list of them. */
function localFolders(home: string): string[] {
  try {
    const list = readFileSync(nodePath.join(process.env.XDG_CONFIG_HOME || nodePath.join(home, ".config"), "user-dirs.dirs"), "utf8");
    return [...list.matchAll(/^XDG_(?:DESKTOP|DOCUMENTS|DOWNLOAD|MUSIC|PICTURES|PUBLICSHARE|TEMPLATES|VIDEOS)_DIR="\$HOME\/(.+?)\/?"$/gm)].map((m) => m[1]!);
  } catch {
    return []; // a Mac or a server
  }
}

/** The user's folders in Windows as WSL shows them, and those above. "OneDrive – Firma" can hold documents and desktop as well. */
const WINDOWS_FOLDERS = /^\/mnt\/[a-z](\/Users(\/[^/]+(\/OneDrive[^/]*)?(\/(Desktop|Documents|Dokumente|Downloads|Music|Musik|Pictures|Bilder|Videos))?)?)?$/i;

/** Is this the user's own folder, one above it, or one like "Documents"? Then everything private would be in reach. */
export function isPersonalFolder(folder: string): boolean {
  // the home folder can be a link, e.g. on servers
  const [root, home] = [folder, os.homedir()].map((p) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  }) as [string, string];
  if (!escapes(root, home)) return true;
  const personal = [...PRIVATE_FOLDERS, ...localFolders(home)].includes(nodePath.relative(home, root)) || WINDOWS_FOLDERS.test(root);
  return personal && !existsSync(nodePath.join(root, ".git"));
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
export function cleanLine(s: string): string {
  const text = clean(s).replace(/\t/g, " ");
  if (!text.includes("\n")) return text;
  const lines = text.split("\n");
  return [lines[0]!.trimEnd(), ...lines.slice(1, -1).map((l) => l.trim()), lines.at(-1)!.trimStart()].filter(Boolean).join(" ");
}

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
