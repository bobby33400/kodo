/**
 * Rules for shell commands: "allow" runs without asking, "deny" never runs –
 * not even with --yolo. Deny rules are a guard rail against mistakes, not a
 * sandbox: a program can always do things its command line does not show.
 */
export interface PermissionRules {
  allow: string[];
  deny: string[];
}

export const DEFAULT_DENY = ["rm -rf *"];

export type Verdict = { kind: "allow" | "ask" } | { kind: "deny"; rule: string };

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
  const plain = splitPlain(command);
  if (plain && rules.allow.length) {
    const allowed = rules.allow.map((r) => new RegExp(`^${ruleBody(r)}$`));
    if (plain.every((p) => allowed.some((re) => re.test(p)))) return { kind: "allow" };
  }
  return { kind: "ask" };
}
