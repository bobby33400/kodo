import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { displayWidth, stripAnsi, truncate, truncatePath, wrapAnsi } from "../src/text.ts";
import { renderTable, viewResult } from "../src/blocks.ts";
import { Transcript, markMatches } from "../src/transcript.ts";
import { Highlighter } from "../src/highlight.ts";
import { THEMES, paint, setTerminalBackground, setTheme } from "../src/theme.ts";
import { setLanguage, tr } from "../src/i18n.ts";
import { en } from "../src/en.ts";
import { COMMANDS, commandSuggestions, findCommand, topics } from "../src/commands.ts";
import { MarkdownStream } from "../src/markdown.ts";
import { getSink, setSink, toolLine, toolResultLine } from "../src/ui.ts";

const plain = (rows: string[]) => rows.map(stripAnsi);

test("words stay whole, wrapped lists and code keep their indent, nothing is lost", () => {
  assert.deepEqual(plain(wrapAnsi("eins zwei drei vier", 10)), ["eins zwei", "drei vier"]);
  assert.deepEqual(plain(wrapAnsi("• eins zwei drei", 10)), ["• eins", "  zwei", "  drei"]);
  assert.deepEqual(plain(wrapAnsi("Donaudampfschifffahrt", 8)), ["Donaudam", "pfschiff", "fahrt"]);
  assert.ok(plain(wrapAnsi("│ const a = b + c + d;", 14)).every((r) => r.startsWith("│ ")));
  // random text, colors, wide characters: every row fits and all words survive
  let seed = 1;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 3000; k++) {
    const words = Array.from({ length: 1 + rnd(12) }, () => ["ab", "Wörter", "日本語", "🚀", "⚠️", "x".repeat(1 + rnd(30)), "\x1b[31mrot\x1b[39m", "-", "1."][rnd(9)]!);
    const line = " ".repeat(rnd(4)) + words.join(" ".repeat(1 + rnd(2)));
    const width = 6 + rnd(30);
    const rows = wrapAnsi(line, width);
    for (const r of rows) assert.ok(displayWidth(r) <= width, JSON.stringify([line, width, r]));
    assert.equal(plain(rows).join("").replace(/\s/g, ""), stripAnsi(line).replace(/\s/g, ""));
  }
});

test("colors continue on wrapped rows", () => {
  const rows = wrapAnsi("\x1b[38;5;80maaaa bbbb\x1b[39m cccc", 5);
  assert.match(rows[1]!, /38;5;80m.*bbbb/);
  assert.doesNotMatch(rows[2]!, /38;5;80m/);
});

test("cutting text and paths", () => {
  assert.equal(stripAnsi(truncate("\x1b[1mabcdef\x1b[22m", 4)), "abc…");
  assert.equal(truncatePath("/a/long/path/file.ts", 10), "…h/file.ts");
});

test("tables fit any width", () => {
  const t = ["| Datei | Problem | Lösung |", "|---|:-:|--:|", "| src/services/billing/invoice-calculator.ts | rundet zu früh | erst am **Ende** runden |", "| a | b |"];
  for (const width of [200, 90, 60, 40, 25, 12]) {
    const rows = renderTable(t, width);
    for (const r of rows) assert.ok(displayWidth(r) <= width, `${width}: ${stripAnsi(r)}`);
    assert.match(plain(rows).join("").replace(/[\s│─┈┊┼]/g, ""), /Ende/);
  }
  const cols = plain(renderTable(t, 60)).filter((r) => r.includes(" │ ")).map((r) => r.indexOf(" │ "));
  assert.equal(new Set(cols).size, 1);
});

test("tabs and control characters cannot break the layout", () => {
  const T = new Transcript();
  T.write("a\tb\x1b]0;title\x07\x1b[2J\x1b[5Cc\x01\x07d\n");
  assert.equal(T.lines[0], "a   bcd");
});

test("tool calls: one line each, expandable, results stay with their call", () => {
  setLanguage("de");
  const T = new Transcript();
  const old = getSink();
  setSink(T);
  toolLine("read_file", "src/a.ts");
  toolResultLine("     1\tx\n     2\ty", false, "read_file");
  toolLine("bash", "make");
  toolResultLine("l1\nl2\nl3\nl4\n[exit 2]", false, "bash");
  const show = () => T.lines.flatMap((_, i) => plain(T.rows(i, 60, 214))).filter((r) => r.trim());
  assert.deepEqual(show(), ["  ▸ Read  src/a.ts · 2 Zeilen", "  ▸ Bash  make · exit 2", "    ⎿ l1", "      l2", "      l3", "      l4"]);
  T.expanded = true;
  assert.match(show().join("\n"), /1 {2,}x/);
  T.expanded = false;
  // search opens what is hidden
  const [hit] = T.find("2  y");
  T.reveal(hit!, "2  y", 60, 214);
  assert.match(show().join("\n"), /2 {2}y/);
  setSink(old);
});

test("a table in the conversation is laid out again when the window changes", () => {
  const T = new Transcript();
  const old = getSink();
  setSink(T);
  const md = new MarkdownStream((s) => T.write(s), true);
  for (const ch of "Text\n| A | B |\n|---|---|\n| eins zwei drei vier | x |\n\nEnde") md.push(ch);
  md.flush();
  const rows = (w: number) => T.lines.flatMap((_, i) => plain(T.rows(i, w, 214)));
  assert.ok(rows(60).some((r) => /eins zwei drei vier │ x/.test(r)));
  assert.ok(rows(20).every((r) => displayWidth(r) <= 20));
  assert.equal(rows(60).filter((r) => r.includes("| A |")).length, 0);
  setSink(old);
});

test("summaries", () => {
  setLanguage("de");
  assert.equal(viewResult("glob", "Keine Treffer", false).summary, "keine Treffer");
  assert.equal(viewResult("grep", "a:1: x\n[1 geschützte Datei(en) …]", false).summary, "1 Treffer");
  assert.equal(viewResult("bash", "[exit 0]", false).summary, "keine Ausgabe");
  assert.equal(viewResult("list_dir", "a\nb", false).summary, "2 Einträge");
});

test("search marks matches without touching colors", () => {
  assert.equal(markMatches("a\x1b[1mFoo\x1b[22mb", "foo"), "a\x1b[1m\x1b[7mFoo\x1b[22m\x1b[27mb");
});

test("highlighting never changes the text", () => {
  const code = ["const a = 'x\\'y' + \"z\"; // c", "/* open", "still */ foo(1.5)", "`multi ${a}", "end` + b", 'x = """doc', 'string"""', "# comment", "echo \"$#\" # c", '{"key": "v", "n": 1}', "SELECT * FROM t -- c", "<div class='a'>t</div>", "\\", "'open"];
  for (const lang of ["ts", "py", "sh", "json", "sql", "html", "css", "rs", "yaml", "rb", "", "unknown"]) {
    const h = new Highlighter(lang);
    for (const l of code) assert.equal(stripAnsi(h.line(l)), l, lang);
  }
  const h = new Highlighter("ts");
  h.line("/* open");
  assert.match(h.line("const"), /246m/); // still a comment
});

test("themes map every color and paint their own background", () => {
  for (const t of THEMES) {
    assert.ok(setTheme(t.name));
    assert.equal(stripAnsi(paint("\x1b[38;5;214;1mx\x1b[0m\x1b[48;5;235my\x1b[49m")), "xy");
  }
  setTheme("light");
  assert.equal(paint("\x1b[39m"), "\x1b[38;5;235m");
  setTheme("auto");
  assert.ok(setTerminalBackground("rgb:ffff/ffff/ffff"));
  assert.equal(paint("\x1b[48;5;235m"), "\x1b[48;5;254m");
  assert.ok(setTerminalBackground("rgb:1e/1e/1e"));
  assert.equal(paint("\x1b[48;5;235m"), "\x1b[48;5;235m");
});

test("every text has an English version with the same values", () => {
  const files = (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
  const keys = new Set<string>();
  const loadTime: string[] = [];
  for (const f of files) {
    const src = ts.createSourceFile(f, fs.readFileSync(`src/${f}`, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node, inFunction: boolean) => {
      if (ts.isTaggedTemplateExpression(n) && n.tag.getText() === "tr") {
        const t = n.template;
        const key = ts.isNoSubstitutionTemplateLiteral(t) ? t.text : t.head.text + t.templateSpans.map((s, i) => `{${i}}${s.literal.text}`).join("");
        keys.add(key);
        // evaluated while loading = before the language is known
        if (!inFunction) loadTime.push(`${f}: ${key}`);
      }
      ts.forEachChild(n, (x) => visit(x, inFunction || ts.isFunctionLike(n)));
    };
    visit(src, false);
  }
  assert.deepEqual(loadTime, []);
  assert.deepEqual([...keys].filter((k) => en[k] === undefined), []);
  assert.deepEqual(Object.keys(en).filter((k) => !keys.has(k)), [], "unused translations");
  const slots = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join();
  for (const [k, v] of Object.entries(en)) assert.equal(slots(v), slots(k), k);
});

test("switching the language changes menus right away; both command names work", () => {
  const ctx = { custom: [] } as any;
  setLanguage("en");
  assert.equal(tr`Sitzung ${"x"} nicht gefunden.\n`, "Session x not found.\n");
  assert.ok(commandSuggestions(ctx, "/dataf")!.items[0]!.value === "/dataflow");
  const german = /[äöüß]|\b(und|nicht|oder|der|die|das|mit)\b/;
  assert.deepEqual(COMMANDS.filter((c) => german.test(c.description + (c.args ?? ""))).map((c) => c.name), []);
  setLanguage("de");
  assert.ok(commandSuggestions(ctx, "/daten")!.items[0]!.value === "/datenfluss");
});

test("/help: every command has one topic; overview, topic, command, unknown", async () => {
  const all = topics().flatMap((t) => t.commands.map((n) => findCommand(n)));
  assert.deepEqual(COMMANDS.filter((c) => all.filter((x) => x === c).length !== 1).map((c) => c.name), []);
  assert.equal(all.length, COMMANDS.length);
  const help = async (arg: string, name = "help") => {
    let text = "";
    const before = getSink();
    setSink({ write: (s) => void (text += stripAnsi(s)) });
    await findCommand(name)!.run({ custom: [{ name: "deploy", description: "Meins", run() {} }], agent: { lastAnswer: () => "" } } as any, arg);
    setSink(before);
    return text;
  };
  const overview = await help("");
  for (const c of COMMANDS) assert.ok(overview.includes(`/${c.name}`), c.name);
  assert.ok(overview.split("\n").length <= 28, "fits on one screen");
  assert.match(await help("Änderungen"), /Änderungen .*\n {2}\/diff +\u00a0alle[\s\S]*\/commit \[nachricht\]/);
  assert.match(await help("erweitern"), /\/deploy +\u00a0Meins/);
  assert.match(await help("effort"), /\/effort <stufe>\n[\s\S]*xhigh +\u00a0gründlicher/);
  assert.match(await help("/clear"), /Auch: \/new/);
  assert.match(await help("alles"), /\/clear[\s\S]*Strg\+L/);
  assert.equal(await help("", "help-all"), await help("alles"));
  // everything in one column, headings included
  const starts = (await help("", "help-all")).split("\n").filter(Boolean).map((l) => (l.startsWith("  ") ? l.indexOf("\u00a0") + 1 : l.search(/ {2,}\S/) + l.match(/ {2,}(?=\S)/)![0].length));
  assert.equal(new Set(starts).size, 1, starts.join());
  assert.match(await help("quatsch"), /Kein Thema/);
  // wrapped descriptions stay in their column
  assert.deepEqual(plain(wrapAnsi("  /a   \u00a0eins zwei drei", 16)), ["  /a   \u00a0eins", "        zwei", "        drei"]);
  assert.equal(commandSuggestions({ custom: [] } as any, "/hel")!.items[0]!.submit, true);
});

test("no German text is left untranslated in the code", () => {
  const words = (t: string) => t.toLowerCase().match(/[a-zäöüß]{4,}/g) ?? [];
  const english = new Set([...Object.values(en), ...(fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => /tools|skills/.test(f)).map((f) => fs.readFileSync(`src/${f}`, "utf8").match(/description: "[^"]*"/g)?.join(" ") ?? "")].flatMap(words));
  const german = new Set([...Object.keys(en).flatMap(words), "bricht", "abbricht", "beenden", "öffnen"].filter((w) => !english.has(w)));
  const allowed = /^(alles|You are|Zwischenfrage|\[Zwischenfrage|Antwort|Zusammenfassung|Commit-Nachricht|Deutsch|datenfluss|richtlinie|sprache|seitenleiste|firma|Fasse die bisherige|Schreibe eine Commit|\[Zusammenfassung der|\[Automatische|\[Hinweis|nein|immer|--|\.cache)/;
  const left: string[] = [];
  for (const f of (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && f !== "en.ts" && f !== "highlight.ts")) {
    const src = ts.createSourceFile(f, fs.readFileSync(`src/${f}`, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n: ts.Node) => {
      const text = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(" ") : "";
      if (text && !ts.isTaggedTemplateExpression(n.parent) && !ts.isImportDeclaration(n.parent) && words(text).some((w) => german.has(w)) && !allowed.test(text)) left.push(`${f}: ${text.slice(0, 60)}`);
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  assert.deepEqual(left, []);
});
