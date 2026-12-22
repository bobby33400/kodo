/** Small syntax highlighter for code blocks and diffs: comments, strings, numbers, keywords, calls, types. */

const col = (n: number, s: string) => `\x1b[38;5;${n}m${s}\x1b[39m`;
const COLORS = { comment: 245, string: 114, number: 215, keyword: 204, call: 75, type: 80, key: 75 };

interface Lang {
  keywords: Set<string>;
  line?: string[];
  block?: [string, string][];
  /** string delimiters; longer ones first. Those in `multi` may span lines. */
  quotes: string[];
  multi?: string[];
  ci?: boolean;
  /** words before ":" are keys (JSON, YAML) */
  keys?: boolean;
  tags?: boolean;
}
const words = (s: string) => new Set(s.split(" "));
const C_BLOCK: [string, string][] = [["/*", "*/"]];

const JS = "as async await break case catch class const continue default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while yield";
const LANGS: Record<string, Lang> = {
  js: { keywords: words(JS), line: ["//"], block: C_BLOCK, quotes: ['"', "'", "`"], multi: ["`"] },
  json: { keywords: words("true false null"), line: ["//"], quotes: ['"'], keys: true },
  yaml: { keywords: words("true false null yes no"), line: ["#"], quotes: ['"', "'"], keys: true },
  py: { keywords: words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda match case None nonlocal not or pass raise return self True try while with yield"), line: ["#"], quotes: ['"""', "'''", '"', "'"], multi: ['"""', "'''"] },
  sh: { keywords: words("case cd do done echo elif else esac exit export fi for function if in local read return set sudo source then unset until while"), line: ["#"], quotes: ['"', "'"] },
  sql: { keywords: words("add all alter and as asc between by case constraint create default delete desc distinct drop else end exists foreign from group having in index inner insert into is join key left like limit not null offset on or order outer primary references right select set table then union unique update using values view when where with"), line: ["--"], block: C_BLOCK, quotes: ["'", '"'], ci: true },
  css: { keywords: words("important media import keyframes supports from to"), block: C_BLOCK, quotes: ['"', "'"], keys: true },
  html: { keywords: new Set(), block: [["<!--", "-->"]], quotes: ['"', "'"], tags: true },
  c: { keywords: words("abstract as async auto await base bool boolean break byte case catch chan char class const constexpr continue crate data default defer delegate delete do double dyn else end enum explicit export extends extern false final finally float fn for foreach func fun fallthrough go goto guard if impl implements import in inline int interface internal is lambda let long loop map match mod module move mut namespace new nil null nullptr object operator out override package pass private protected protocol pub public range readonly record ref return sealed select self Self short signed sizeof static string struct super suspend switch template this throw throws trait true try type typedef typename union unsafe unsigned use using val var virtual void volatile when where while yield"), line: ["//"], block: C_BLOCK, quotes: ['"', "'", "`"], multi: ["`"] },
  rb: { keywords: words("alias and begin break case class def do else elsif end ensure false for if in module next nil not or raise redo require rescue retry return self super then true unless until when while yield"), line: ["#"], quotes: ['"', "'"] },
};
const ALIAS: Record<string, string> = {
  ts: "js", tsx: "js", jsx: "js", mjs: "js", cjs: "js", mts: "js", cts: "js", javascript: "js", typescript: "js", vue: "html", svelte: "html",
  jsonc: "json", json5: "json", yml: "yaml", toml: "yaml", ini: "yaml", python: "py", bash: "sh", shell: "sh", zsh: "sh", console: "sh", dockerfile: "sh", makefile: "sh",
  scss: "css", less: "css", xml: "html", svg: "html", htm: "html", ruby: "rb", php: "c", java: "c", kt: "c", kotlin: "c", swift: "c", go: "c", golang: "c", rs: "c", rust: "c",
  h: "c", cpp: "c", cc: "c", hpp: "c", "c++": "c", cs: "c", csharp: "c", "c#": "c", dart: "c", scala: "c",
};

export function languageOf(name: string): string {
  const key = (name.split("/").at(-1)!.split(".").at(-1) ?? "").toLowerCase();
  return ALIAS[key] ?? key;
}

/** Colors one line; remembers block comments and multi-line strings between lines. */
export class Highlighter {
  private lang: Lang | undefined;
  /** closing text we are waiting for from an earlier line */
  private open: { end: string; color: number } | null = null;

  constructor(language: string) {
    this.lang = LANGS[languageOf(language)];
  }

  /** Color one line. Lines have to come in order: strings and comments can span several. */
  line(text: string): string {
    const L = this.lang;
    if (!L || text.length > 2000) return text;
    let out = "";
    let i = 0;
    const until = (end: string, from: number, color: number, multi: boolean) => {
      let j = from;
      while (j < text.length && !text.startsWith(end, j)) j += text[j] === "\\" && end.length === 1 ? 2 : 1;
      if (j >= text.length) {
        if (multi) this.open = { end, color };
        j = text.length;
      } else {
        this.open = null;
        j += end.length;
      }
      out += col(color, text.slice(i, j));
      i = j;
    };
    if (this.open) until(this.open.end, 0, this.open.color, true);
    next: while (i < text.length) {
      const rest = text.slice(i);
      for (const [start, end] of L.block ?? []) {
        if (rest.startsWith(start)) {
          until(end, i + start.length, COLORS.comment, true);
          continue next;
        }
      }
      // "#" only starts a comment at the beginning or after a space ($# or a#b do not)
      if (L.line?.some((s) => rest.startsWith(s) && (s !== "#" || i === 0 || /\s/.test(text[i - 1]!)))) {
        out += col(COLORS.comment, rest);
        break;
      }
      const quote = L.quotes.find((q) => rest.startsWith(q));
      if (quote) {
        const at = i;
        const before = out;
        until(quote, i + quote.length, COLORS.string, !!L.multi?.includes(quote));
        if (L.keys && /^\s*:/.test(text.slice(i))) out = before + col(COLORS.key, text.slice(at, i));
        continue;
      }
      const tag = L.tags && rest.match(/^<\/?[\w:-]+|^\/?>/);
      if (tag) {
        out += col(COLORS.keyword, tag[0]);
        i += tag[0].length;
        continue;
      }
      const word = rest.match(/^[A-Za-z_$@][\w$-]*/) && rest.match(L.keys ? /^[A-Za-z_$@][\w$.-]*/ : /^[A-Za-z_$@][\w$]*/);
      if (word) {
        const w = word[0];
        const after = rest.slice(w.length);
        if (L.keys && /^\s*[:=]/.test(after)) out += col(COLORS.key, w);
        else if (L.keywords.has(L.ci ? w.toLowerCase() : w)) out += col(COLORS.keyword, w);
        else if (/^\s*\(/.test(after)) out += col(COLORS.call, w);
        else if (/^[A-Z][A-Za-z0-9]*[a-z]/.test(w)) out += col(COLORS.type, w);
        else out += w;
        i += w.length;
        continue;
      }
      const num = rest.match(/^\d[\w.]*/);
      if (num) {
        out += col(COLORS.number, num[0]);
        i += num[0].length;
        continue;
      }
      out += text[i++];
    }
    return out;
  }
}
