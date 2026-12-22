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
  const plain = withoutCd(splitPlain(command));
  if (plain?.length && rules.allow.length) {
    const allowed = rules.allow.map((r) => new RegExp(`^${ruleBody(r)}$`));
    if (plain.every((p) => allowed.some((re) => re.test(p)) && !RISKY_GIT.test(p))) return { kind: "allow" };
  }
  return { kind: "ask" };
}

/** Options with which harmless Git commands write files, start programs or read elsewhere. */
const RISKY_GIT = /^git\b.*\s(-c|-C|-O\S*|--output|--ext-diff|--textconv|--no-index|--exec-path|--git-dir|--work-tree)\b/;

/** "cd folder && npm test" is judged like "npm test", as long as the folder lies below the current one. */
const withoutCd = (parts: string[] | null) => parts?.filter((p) => !/^cd (?!-)[\w.@-]+(\/[\w.@-]+)*\/?$/.test(p) || /(^cd |\/)\.\.(\/|$)/.test(p)) ?? null;

/** Commands of which every variant is about as harmful as the next one, so "always" can cover all of them. */
const FAMILIES = [
  /^(npm|pnpm|yarn|bun) (test|t|lint|(run|run-script) [\w:.-]+)$/,
  /^((npx|bunx|pnpm exec|yarn) )?(tsc|eslint|vitest|jest|mocha)$/,
  /^node --test$/,
  /^(pytest|mypy|ruff (check|format)|python3? -m (pytest|unittest|mypy))$/,
  /^go (test|build|vet)$/,
  /^cargo (test|build|check|clippy|fmt)$/,
  /^swift (test|build)$/,
  /^(mvn|\.\/mvnw) (test|verify|compile|package)$/,
  /^(gradle|\.\/gradlew) (test|build|check)$/,
  /^dotnet (test|build)$/,
  /^make [\w.-]+$/,
  /^git (status|diff|log|show|blame)$/,
  /^docker (ps|images|(compose )?logs|compose ps)$/,
];
/** Scripts with such names reach further than the project, so each one is asked for. */
const FAR_REACHING = /deploy|publish|release|push|upload|clean|reset|drop|destroy|delete|remove|migrat|seed|prod/i;

/** Rule that covers this command with any arguments, e.g. "npm test *". null = better ask each time. */
export function suggestRule(command: string): string | null {
  const parts = withoutCd(splitPlain(command));
  if (parts?.length !== 1 || RISKY_GIT.test(parts[0]!)) return null;
  const words = parts[0]!.split(" ");
  for (let n = 1; n <= Math.min(4, words.length); n++) {
    const start = words.slice(0, n).join(" ");
    if (FAMILIES.some((f) => f.test(start))) return FAR_REACHING.test(start) ? null : `${start} *`;
  }
  return null;
}
