/**
 * Everything that prints. Output goes to a "sink": the terminal, or the
 * transcript of the full-screen interface. The rest of kodo only calls out(),
 * toolLine() and so on, and does not know which one it is.
 */
import { tr } from "./i18n.ts";
import { fmtBytes, purposeText, shortEndpoint, type FlowRecord } from "./dataflow.ts";
import { clean, cleanLine, onlyColors } from "./safety.ts";
import { paint } from "./theme.ts";
import { renderBlock, viewResult, type Block, type FlowView, type ResultView } from "./blocks.ts";

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (open: string, close = "0") => (s: string) => (tty ? `\x1b[${open}m${s}\x1b[${close}m` : s);
const fg = (n: number) => wrap(`38;5;${n}`, "39");
const bgc = (n: number) => wrap(`48;5;${n}`, "49");

/**
 * kodo's palette (256 colors, so it also works in macOS Terminal):
 * warm amber for "build", violet for "plan", teal for tools.
 */
export const theme = {
  amber: 214,
  coral: 209,
  rose: 204,
  violet: 141,
  teal: 80,
  green: 114,
  red: 203,
  text: 252,
  muted: 246,
  faint: 243,
  line: 240,
  panel: 235,
  panelHi: 237,
  diffAdd: 22,
  diffDel: 52,
};

export const c = {
  dim: wrap("2", "22"),
  bold: wrap("1", "22"),
  italic: wrap("3", "23"),
  red: fg(theme.red),
  green: fg(theme.green),
  yellow: fg(theme.amber),
  blue: fg(75),
  magenta: fg(theme.coral),
  cyan: fg(theme.teal),
  gray: fg(theme.muted),
  faint: fg(theme.faint),
  violet: fg(theme.violet),
  fg,
  bg: bgc,
};

/** accent color of the current mode */
export const accent = (mode: string) => (mode === "plan" ? theme.violet : theme.amber);

// ------------------------------------------------------------------ sink

export type Section = "plain" | "user" | "assistant" | "thinking" | "tool";

/**
 * Where output goes. Normally the terminal; the full-screen UI swaps in its
 * transcript, which can also replace lines (Markdown renderer), style blocks
 * by section and show what kodo is doing in its status bar.
 */
export interface Sink {
  write(s: string): void;
  /** remove the last n logical lines (the unfinished current line counts as one) and write text instead */
  replaceTail?(n: number, text: string): void;
  /** the following output belongs to this kind of block */
  section?(kind: Section): void;
  /** short description of the current activity ("denkt nach", "Edit src/a.ts" …) */
  activity?(text: string): void;
  /** something that is laid out when drawn (table, tool call, data flow) */
  block?(b: Block): void;
  /** a block changed after it was added */
  update?(b: Block): void;
  /** result of the latest tool call */
  result?(r: ResultView): void;
  /** what a running command has printed so far; result() replaces it */
  live?(r: ResultView): void;
  /** remove everything from this line on */
  cut?(line: number): void;
  /** remove everything shown so far */
  clear?(): void;
}

/** plain terminal output in the colors of the active theme */
export const terminalSink: Sink = { write: (s) => void process.stdout.write(tty ? paint(s) : s) };
let sink: Sink = terminalSink;

export function setSink(next: Sink) {
  sink = next;
}

export function getSink(): Sink {
  return sink;
}

/** Print text. Of all control codes only colors get through. */
export const out = (s: string) => sink.write(onlyColors(s));
/** Unfiltered, for the Markdown renderer only: in the line-by-line view it goes back and rewrites its own lines. */
export const outRaw = (s: string) => sink.write(s);
/** Empty the screen. Returns true if the full-screen view did it. */
export function clearScreen(): boolean {
  if (sink.clear) return sink.clear(), true;
  if (tty) process.stdout.write("\x1b[2J\x1b[H"); // scrollback stays
  return false;
}
export const section = (kind: Section) => sink.section?.(kind);
export function activity(text: string) {
  current = cleanLine(text);
  sink.activity?.(current);
}
let current = "";
/** Shown instead of the activity while nothing arrives; null = it goes on. */
export function waitingNote(text: string | null) {
  if (sink.activity) sink.activity(text === null ? current : cleanLine(text));
  else if (text) out(c.gray(tr`\n… ${text}. Strg+C bricht ab.\n`));
}
/** true when a status bar shows activity (then progress lines are not printed) */
export const hasActivityBar = () => !!sink.activity;

// ------------------------------------------------------------------ building blocks

/** "kodo" in block letters (3 rows) */
export const LOGO = ["█ ▄▀ █▀▀█ █▀▀▄ █▀▀█", "█▀▄  █  █ █  █ █  █", "▀  ▀ ▀▀▀▀ ▀▀▀  ▀▀▀▀"];
const LOGO_GRADIENT = [214, 214, 215, 209, 209, 210, 204, 204];

/** Logo with a warm left-to-right gradient. */
export function logoLines(): string[] {
  return LOGO.map((row) => {
    const chars = [...row];
    return chars
      .map((ch, i) => (ch === " " ? ch : c.fg(LOGO_GRADIENT[Math.floor((i / chars.length) * LOGO_GRADIENT.length)]!)(ch)))
      .join("");
  });
}

export function banner(model: string, root: string, mode: string) {
  out(
    logoLines().join("\n") +
      "\n" +
      `${c.gray(tr`Modell`)} ${model}  ${c.gray(tr`Modus`)} ${modeLabel(mode)}  ${c.gray(tr`Projekt`)} ${root}\n` +
      `${c.faint(tr`/ Befehle · @ Dateien · ! Shell · Strg+C bricht ab · Strg+D beendet`)}\n\n`,
  );
}

export function modeLabel(mode: string) {
  return mode === "plan" ? c.violet(tr`plan (nur lesen)`) : c.yellow("build");
}

const TOOL_LABELS: Record<string, string> = {
  read_file: "Read",
  write_file: "Write",
  edit_file: "Edit",
  bash: "Bash",
  glob: "Glob",
  grep: "Grep",
  list_dir: "List",
  skill: "Skill",
  agent: "Agent",
  changes: "Changes",
  tasks: "Tasks",
  present_plan: "Plan",
  ask_user: "Question",
  youtrack_read: "YouTrack",
  youtrack_search: "YouTrack",
};

export const toolLabel = (name: string) => TOOL_LABELS[name] ?? name;

/** What the status bar says while the model is writing a tool call. */
export function preparing(name: string): string {
  if (name === "tasks") return tr`schreibt die Aufgabenliste`;
  if (name === "present_plan") return tr`schreibt den Plan`;
  if (name === "ask_user") return tr`formuliert eine Frage`;
  return tr`bereitet ${toolLabel(name)} vor`;
}

/** Line for a tool call. With `flow`, a request the tool makes to another service is shown below it. */
export function toolLine(name: string, summary: string): { flow(r: FlowRecord): void } {
  const text = clean(summary);
  if (sink.block) {
    const b: ToolBlock = { type: "tool", label: toolLabel(name), text };
    section("tool");
    sink.block(b);
    return { flow: (r) => showFlow(b, r) };
  }
  const short = text.length > 120 ? text.slice(0, 117) + "…" : text;
  section("tool");
  out(`\n${c.cyan("▸")} ${c.bold(c.cyan(toolLabel(name)))}  ${c.gray(short.replace(/\n/g, " ⏎ "))}\n`);
  return { flow: flowLine };
}

type ToolBlock = Extract<Block, { type: "tool" }>;

/** All requests of one tool call share the line below it. */
function showFlow(b: ToolBlock, r: FlowRecord) {
  const view = flowView(r, `${r.target} · ${shortEndpoint(r.endpoint)}`);
  b.flow = b.flow ? addFlow(b.flow, view) : view;
  sink.update?.(b);
}

export function toolResultLine(result: string, isError: boolean, tool = "") {
  const view = viewResult(tool, result, isError);
  if (sink.result) return sink.result(view);
  out(renderBlock({ type: "output", result: view }, process.stdout.columns || 100, false).join("\n") + "\n");
}

const flowView = (r: FlowRecord, head: string): FlowView => ({
  head,
  requests: 1,
  bytes: r.totalBytes,
  items: r.items.map((i) => ({ label: i.label, short: i.short ?? i.label, size: fmtBytes(i.bytes) })),
});

/** Several requests on one line; what went out last is the most interesting. */
export const addFlow = (a: FlowView, b: FlowView): FlowView => ({ head: a.head, requests: a.requests + b.requests, bytes: a.bytes + b.bytes, items: [...b.items, ...a.items] });

/** Lines of a running command that are visible at once. */
const LIVE_LINES = 5;
/** Enough of the output for those lines, also when they are long. */
const LIVE_CHARS = 8000;

/** Shows the end of a command's output while it runs. Call the result with every new piece. */
export function liveOutput(): (piece: string) => void {
  let text = "";
  return (piece) => {
    if (!sink.live) return;
    text = (text + piece).slice(-LIVE_CHARS);
    // progress bars write over their own line: only the latest version counts
    const lines = clean(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r+\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "")).replace(/\n+$/, "").split("\n");
    if (lines.some(Boolean)) sink.live({ error: false, summary: "", lines: lines.slice(-LIVE_LINES), peek: LIVE_LINES, from: "end" });
  };
}

/**
 * Sub-agents can work side by side, so each keeps its own place in the
 * conversation: one line for the call, one for all data it has sent so far.
 */
export function agentLine(summary: string): { flow(r: FlowRecord): void; now(text: string): void; done(result: string, isError: boolean): void } {
  const text = clean(summary);
  if (!sink.block || !sink.update) {
    toolLine("agent", text);
    return { flow: flowLine, now() {}, done: (result, isError) => toolResultLine(`${text}\n${result}`, isError, isError ? "" : "agent") };
  }
  const b: ToolBlock = { type: "tool", label: toolLabel("agent"), text };
  section("tool");
  sink.block(b);
  const changed = () => sink.update!(b);
  return {
    flow: (r) => showFlow(b, r),
    now(t) {
      b.now = clean(t);
      changed();
    },
    done(result, isError) {
      b.result = viewResult("agent", result, isError);
      changed();
    },
  };
}

/** What a request is for, unless that is clear: "Zusammenfassung · " */
const reason = (r: FlowRecord) => (r.purpose === "Antwort" || r.purpose === "YouTrack" ? "" : `${purposeText(r)} · `);

/**
 * One line per model request: where it goes and what is new in it.
 * "↗ Firmen-KI · ki.example.com/v1 · modell-a   neu: Datei src/app.ts (2,1 KB), Nachricht (96 B)   gesamt 14,2 KB"
 */
export function flowLine(r: FlowRecord) {
  if (sink.block) {
    section("plain");
    return sink.block({ type: "flow", ...flowView(r, `${reason(r)}${r.target} · ${shortEndpoint(r.endpoint)}`) });
  }
  const shown = r.items.slice(0, 3).map((i) => `${i.label} (${fmtBytes(i.bytes)})`);
  if (r.items.length > 3) shown.push(tr`+${r.items.length - 3} weitere`);
  section("plain");
  out(
    `\n${c.faint("↗")} ${c.gray(`${reason(r)}${[r.target, shortEndpoint(r.endpoint), r.model].filter(Boolean).join(" · ")}`)}` +
      `${c.faint(tr`   neu: `)}${c.gray(shown.join(", ") || "–")}${c.faint(tr`   gesamt ${fmtBytes(r.totalBytes)}`)}\n`,
  );
}
