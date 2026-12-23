/**
 * Rules for shell commands: "allow" runs without asking, "deny" never runs –
 * not even with --yolo. Deny rules are a guard rail against mistakes, not a
 * sandbox: a program can always do things its command line does not show.
 *
 * "*" in an allow rule does not stand for just anything: what it covers must
 * stay inside the project, name no secret file, and for known programs use
 * harmless options only (command-families.ts). Everything else is asked for.
 */
import { FAMILIES, harmlessOption, type Family } from "./command-families.ts";
import { isSensitive } from "./safety.ts";

export interface PermissionRules {
  allow: string[];
  deny: string[];
}

export const DEFAULT_DENY = ["rm -rf *"];

/** `paths`: what the command may read, from the project folder; a link among them can still lead elsewhere. */
export type Verdict = { kind: "ask" } | { kind: "allow"; paths: string[] } | { kind: "deny"; rule: string };

const squash = (s: string) => s.trim().replace(/\s+/g, " ");

/** "npm test *" also matches plain "npm test". */
function ruleBody(rule: string): string {
  return squash(rule)
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/ \*$/, "( .*)?")
    .replace(/(?<!\.)\*/g, ".*");
}

/**
 * Split a plain command line at && || ; | outside quotes. Returns null when it
 * contains anything whose effect the text does not show (substitution,
 * redirection, background, subshells): such commands are never auto-allowed.
 */
export function splitPlain(command: string): string[] | null {
  const parts: string[] = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (quote === '"' && (ch === "$" || ch === "`" || ch === "\\")) return null;
      if (ch === quote) quote = "";
      cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if ("$`<>(){}\\\n#".includes(ch)) return null;
    else if (ch === ";" || ch === "|" || ch === "&") {
      if (ch === "&" && command[i + 1] !== "&") return null;
      if (command[i + 1] === ch) i++;
      else if (command[i + 1] === "&") return null; // |&
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (quote) return null;
  parts.push(cur);
  const out = parts.map(squash);
  return out.every(Boolean) ? out : null;
}

/** Every way the command could be read, for deny rules: errs on the side of blocking. */
function fragments(command: string): string[] {
  const list: string[] = [];
  for (const raw of command.replace(/\\\n/g, " ").replace(/\\/g, "").split(/[;&|\n(){}`"']|\$\(/)) {
    const s = squash(raw);
    if (!s) continue;
    list.push(s);
    // rm -r -f x, rm -fr x, rm x --recursive --force → "rm -rf x"
    const words = s.split(" ");
    const at = words.findIndex((w) => w === "rm" || w.endsWith("/rm"));
    if (at >= 0) {
      const rest = words.slice(at + 1);
      const flags = rest.filter((w) => w.startsWith("-"));
      const short = flags.filter((w) => !w.startsWith("--")).join("");
      const recursive = /r/i.test(short) || flags.includes("--recursive");
      const force = short.includes("f") || flags.includes("--force");
      if (recursive && force) list.push(squash(`rm -rf ${rest.filter((w) => !w.startsWith("-")).join(" ")}`));
    }
  }
  return [...list, squash(command)];
}

/** What the rules say about a command. "deny" wins; "allow" only if every part of the command is allowed. */
export function judge(command: string, rules: PermissionRules): Verdict {
  const parts = fragments(command);
  for (const rule of rules.deny) {
    const re = new RegExp(`(^|[\\s/])${ruleBody(rule)}($|\\s)`);
    if (parts.some((p) => re.test(p))) return { kind: "deny", rule };
  }
  const plain = splitPlain(withoutStderr(command));
  if (!plain || !rules.allow.length) return { kind: "ask" };
  const allowed = rules.allow.map((r) => ({ match: new RegExp(`^${ruleBody(r)}$`), words: wordsOf(squash(r)).filter((w) => !w.text.includes("*")) }));
  const paths: string[] = [];
  let folder = ".";
  let found = false;
  for (const [i, part] of plain.entries()) {
    // "cd folder && npm test" is judged like "npm test"
    if (isPlainCd(part)) {
      folder = `${folder}/${part.slice(3)}`;
      paths.push(folder);
      continue;
    }
    if (i > 0 && OUTPUT_FILTER.test(part)) continue;
    const words = wordsOf(part);
    const free = allowed.filter((rule) => rule.match.test(part)).map((rule) => freeWords(words, rule.words)).find((f) => harmless(words, f));
    if (!free) return { kind: "ask" };
    paths.push(...free.flatMap((w) => pathsIn(w.text)).map((p) => `${folder}/${p}`));
    found = true;
  }
  return found ? { kind: "allow", paths } : { kind: "ask" };
}

// ------------------------------------------------------------------ what "*" in a rule may stand for

/** A word of a command as the program gets it, without quotes. */
interface Word {
  text: string;
  /** the shell replaces it with the names of matching files */
  glob: boolean;
}

function wordsOf(part: string): Word[] {
  const list: Word[] = [];
  let word: Word | null = null;
  let quote = "";
  for (const ch of part) {
    if (!quote && ch === " ") {
      if (word) list.push(word);
      word = null;
      continue;
    }
    word ??= { text: "", glob: false };
    if (quote ? ch === quote : ch === "'" || ch === '"') quote = quote ? "" : ch;
    else {
      word.text += ch;
      word.glob ||= !quote && "*?[".includes(ch);
    }
  }
  if (word) list.push(word);
  return list;
}

/** Words of the command that are not written in the rule itself, but covered by its "*". */
function freeWords(words: Word[], rule: Word[]): Word[] {
  let from = 0;
  return words.filter((w) => {
    const at = rule.findIndex((r, i) => i >= from && r.text === w.text);
    if (at < 0) return true;
    from = at + 1;
    return false;
  });
}

/** May these words stand there without a question? They must not start anything, load code, or lead out of the project. */
function harmless(words: Word[], free: Word[]): boolean {
  if (!free.every((w) => isPlainWord(w.text))) return false;
  const known = familyOf(words);
  // a program kodo does not know: its options are the business of whoever wrote the rule
  if (!known) return !free.some((w) => w.glob) && !RISKY_GIT.test(words.map((w) => w.text).join(" "));
  const rest = words.slice(known.length);
  for (let i = 0; i < rest.length; i++) {
    const { text } = rest[i]!;
    if (!free.includes(rest[i]!) || text === "--") continue;
    if (/^-./.test(text)) {
      const ok = harmlessOption(known.family, text);
      if (!ok) return false;
      if (ok === "value" && !rest[i + 1]?.text.startsWith("-")) i++;
    } else if (!known.family.words) return false;
  }
  return true;
}

/** A name, number, pattern or path inside the project. Make, npm and others read "$(…)" and quotes as code once more. */
function isPlainWord(text: string): boolean {
  if (/[$`\\"\n\r\0]|\w\(/.test(text)) return false;
  return pathsIn(text).every((p) => !/^[~/]|(^|\/)\.\.(\/|$)|(^|\/)\.[^/]*[*?[]/.test(p) && !isSensitive(p));
}

/** Everything in a word that could be a path: "--file=a/b", "HEAD:a/b", "-fa/b". */
const pathsIn = (text: string) => [...text.split(/[=:,]/), ...(/^-\w./.test(text) ? [text.slice(2)] : [])].filter(Boolean);

function familyOf(words: Word[]): { family: Family; length: number } | null {
  for (let length = Math.min(4, words.length); length > 0; length--) {
    const start = words.slice(0, length).map((w) => w.text).join(" ");
    const family = FAMILIES.find((f) => f.start.test(start));
    if (family) return { family, length };
  }
  return null;
}

/** For rules such as "git *": options and commands with which Git writes files, starts programs or reads elsewhere. */
const RISKY_GIT = /^git\b.*\s(-c|-C|-x|-O\S*|--output|--ext-diff|--textconv|--no-index|--exec|--exec-path|--extcmd|--git-dir|--work-tree|--config-env|--upload-pack|--receive-pack|--open-files-in-pager)\b|^git (config|difftool|mergetool|filter-branch|bisect run|submodule foreach)\b/;

/** Errors go where the output goes; that changes nothing. */
const withoutStderr = (command: string) => command.replace(/ 2>&1(?=\s*($|[;&|]))/g, "");

/** Shows less of the output of the command before it. */
const OUTPUT_FILTER = /^(head|tail)( -n ?\d+| -\d+)?$|^wc( -[lwc]+)?$/;

/** "cd folder", as long as it lies below the current one */
const isPlainCd = (part: string) => /^cd (?!-)[\w.@-]+(\/[\w.@-]+)*\/?$/.test(part) && !/(^cd |\/)\.\.(\/|$)/.test(part);

/** Scripts with such names reach further than the project, so each one is asked for. */
const FAR_REACHING = /deploy|publish|release|push|upload|clean|reset|drop|destroy|delete|remove|migrat|seed|prod/i;

/** Rule that covers this command and others like it, e.g. "npm test *". null = better ask each time. */
export function suggestRule(command: string): string | null {
  const parts = splitPlain(withoutStderr(command))?.filter((p, i) => !isPlainCd(p) && !(i > 0 && OUTPUT_FILTER.test(p)));
  if (parts?.length !== 1) return null;
  const words = wordsOf(parts[0]!);
  const known = familyOf(words);
  if (!known) return null;
  const start = words.slice(0, known.length).map((w) => w.text).join(" ");
  if (FAR_REACHING.test(start)) return null;
  // a rule that does not even cover this command would be no help
  return judge(command, { allow: [`${start} *`], deny: [] }).kind === "allow" ? `${start} *` : null;
}
