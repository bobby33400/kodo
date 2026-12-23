/**
 * Parts of the conversation that are laid out when drawn: tables, tool calls
 * and data-flow lines. They adapt to the window and can be expanded.
 */
import { count, tr } from "./i18n.ts";
import { fmtBytes } from "./dataflow.ts";
import { displayWidth, expandTabs, padTo, stripAnsi, truncate, truncatePath, wrapAnsi } from "./text.ts";
import { renderInline } from "./markdown.ts";
import { clean } from "./safety.ts";
import { c } from "./ui.ts";

export interface ResultView {
  error: boolean;
  /** "40 Zeilen", "exit 1" … */
  summary: string;
  lines: string[];
  /** how many lines stay visible when collapsed, and from which end */
  peek: number;
  from: "start" | "end";
}

/** One or more requests to the same destination, and what was new in them. */
export interface FlowView {
  /** e.g. "Firmen-KI · ki.example.com/v1" */
  head: string;
  requests: number;
  bytes: number;
  items: { label: string; short: string; size: string }[];
}

export type Block =
  | { type: "table"; lines: string[] }
  | { type: "tool"; label: string; text: string; result?: ResultView; open?: boolean; /** requests a sub-agent sent */ flow?: FlowView; /** what it is doing */ now?: string }
  | { type: "output"; result: ResultView; open?: boolean }
  | ({ type: "flow"; open?: boolean } & FlowView);

/** Condense a tool result to one line plus the few lines worth seeing at once. */
export function viewResult(tool: string, result: string, error: boolean): ResultView {
  const raw = clean(result).replace(/\n+$/, "");
  const lines = expandTabs(raw).split("\n");
  if (error) return { error, summary: "", lines, peek: 6, from: "start" };
  const v = (summary: string, peek = 0, body = lines): ResultView => ({ error, summary, lines: body, peek, from: "end" });
  switch (tool) {
    case "agent":
      return { ...v(tr`Bericht: ${count(lines.length, tr`Zeile`, tr`Zeilen`)}`, 3), from: "start" };
    case "skill":
      return v(count(lines.length, tr`Zeile`, tr`Zeilen`));
    case "read_file":
      return v(count(raw.split("\n").filter((l) => /^ *\d+\t/.test(l)).length, tr`Zeile`, tr`Zeilen`));
    case "grep":
    case "glob": {
      const hits = lines.filter((l) => l && !l.startsWith("["));
      return v(hits[0] === tr`Keine Treffer` ? tr`keine Treffer` : hits.length === 1 ? tr`1 Treffer` : tr`${hits.length} Treffer`);
    }
    case "youtrack_read": {
      const comments = Number(raw.match(/^Comments \((\d+)/m)?.[1] ?? 0);
      return v([raw.match(/^Title: (.*)$/m)?.[1], comments ? count(comments, tr`Kommentar`, tr`Kommentare`) : ""].filter(Boolean).join(" · "));
    }
    case "youtrack_search": {
      const hits = lines.filter((l) => l.includes(" | ")).length;
      return v(!hits ? tr`keine Treffer` : hits === 1 ? tr`1 Treffer` : tr`${hits} Treffer`);
    }
    case "list_dir":
      return v(lines[0] === tr`(leer)` ? tr`leer` : count(lines.length, tr`Eintrag`, tr`Einträge`));
    case "bash": {
      const status = lines.at(-1)!.match(/^\[(.+?)\]/)?.[1] ?? "";
      const body = status ? lines.slice(0, -1) : lines;
      const ok = status === "exit 0";
      const size = body.length ? count(body.length, tr`Zeile`, tr`Zeilen`) : tr`keine Ausgabe`;
      return v(ok ? size : status, ok ? 3 : 6, body);
    }
    default:
      return v(lines[0]!, 0, lines.slice(1));
  }
}

/** Lines of a result; the first one gets the "⎿", unless something above has it already. */
function resultRows(r: ResultView, width: number, open: boolean, first = true): string[] {
  const color = r.error ? c.red : c.gray;
  const shown = open ? r.lines.slice(0, 2000) : r.from === "end" ? r.lines.slice(Math.max(0, r.lines.length - r.peek)) : r.lines.slice(0, r.peek);
  const rows = shown.flatMap((l, i) => {
    const gutter = i === 0 && first ? (r.error ? c.red("  ✗ ") : c.faint("  ⎿ ")) : "    ";
    return open || r.error ? wrapAnsi(gutter + color(l), width) : [truncate(gutter + color(l), width)];
  });
  const hidden = r.lines.length - shown.length;
  // reading and searching stay a single line; hidden output of commands is announced
  if (hidden > 0 && (open || r.peek)) rows.push(c.faint(`    … ${count(hidden, tr`weitere Zeile`, tr`weitere Zeilen`)}${open ? "" : " · ⌃O"}`));
  return rows;
}

const isBad = (r: ResultView) => /^(exit [1-9]|Timeout)/.test(r.summary);

/** Rows of a block at the given width; `expanded` shows what is hidden otherwise (Ctrl+O). */
export function renderBlock(b: Block, width: number, expanded: boolean): string[] {
  const open = expanded || (b.type !== "table" && !!b.open);
  switch (b.type) {
    case "table":
      return renderTable(b.lines, width);
    case "tool": {
      const sum = b.result?.summary ? (isBad(b.result) ? c.red(` · ${b.result.summary}`) : c.faint(` · ${b.result.summary}`)) : "";
      const head = `${c.cyan("▸")} ${c.bold(c.cyan(b.label))}  `;
      const first = b.text.split("\n")[0]! + (b.text.includes("\n") ? " …" : "");
      const room = Math.max(8, width - displayWidth(head) - displayWidth(sum));
      const text = /^[^\s]+$/.test(first) ? truncatePath(first, room) : truncate(first, room);
      const rows = [head + c.gray(text) + sum];
      if (open && b.text !== text) rows.push(...b.text.split("\n").flatMap((l) => wrapAnsi(`    ${c.gray(l)}`, width)));
      if (b.flow) rows.push(...renderBlock({ type: "flow", ...b.flow }, width - 4, open).map((r) => `    ${r}`));
      if (b.now && !b.result) rows.push(truncate(c.faint(`    … ${b.now}`), width));
      return b.result ? [...rows, ...resultRows(b.result, width, open)] : rows;
    }
    case "output": {
      const r = b.result;
      if (!r.summary) return resultRows(r, width, open);
      const rows = [truncate(c.faint("  ⎿ ") + (isBad(r) ? c.red(r.summary) : c.gray(r.summary)), width)];
      return [...rows, ...resultRows(r, width, open, false)];
    }
    case "flow": {
      const total = fmtBytes(b.bytes);
      const head = `${c.faint("↗")} ${c.gray(b.requests > 1 ? `${b.head} · ${tr`${b.requests} Anfragen`}` : b.head)}`;
      if (open) {
        return [
          ...wrapAnsi(head + c.faint(tr` · gesamt ${total}`), width),
          ...b.items.flatMap((i) => wrapAnsi(`    ${c.gray(i.label)} ${c.faint(i.size)}`, width)),
        ];
      }
      // as many names as fit, the rest as a number
      const tail = c.faint(` · ${total}`);
      const room = width - displayWidth(head) - displayWidth(tail) - 3;
      let names = "";
      let left = b.items.length;
      for (const [name, times] of timesByName(b.items)) {
        const next = `${names}${names ? ", " : ""}${name}${times > 1 ? ` ×${times}` : ""}`;
        if (displayWidth(next) + (left > times ? 5 : 0) > room) break;
        names = next;
        left -= times;
      }
      if (left) names += names ? ` +${left}` : tr`${left} neu`;
      if (room < -3) return [truncate(head, width)]; // very narrow: where it goes matters most
      const fits = names && displayWidth(names) <= room;
      return [truncate(head + (fits ? c.faint(" · ") + c.gray(names) : "") + tail, width)];
    }
  }
}

/** How often each name appears, in the order of the first time. */
function timesByName(items: FlowView["items"]): Map<string, number> {
  const times = new Map<string, number>();
  for (const { short } of items) times.set(short, (times.get(short) ?? 0) + 1);
  return times;
}

/** Everything in a block as plain text, for searching. */
export function blockText(b: Block): string {
  switch (b.type) {
    case "table":
      return b.lines.join("\n");
    case "tool":
      return [b.label, b.text, ...(b.flow?.items.map((i) => i.label) ?? []), b.result?.summary, ...(b.result?.lines ?? [])].join("\n");
    case "output":
      return [b.result.summary, ...b.result.lines].join("\n");
    case "flow":
      return [b.head, ...b.items.map((i) => i.label)].join("\n");
  }
}

const isSeparator = (l: string) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("-");

/** Table fitted to the width: columns shrink and cells wrap; very narrow windows get one record per block. */
export function renderTable(lines: string[], width: number): string[] {
  const hasHeader = lines.length > 1 && isSeparator(lines[1]!);
  const rows = lines
    .filter((l, i) => !(i === 1 && hasHeader))
    .map((l) =>
      l
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split(/(?<!\\)\|/)
        .map((cell) => renderInline(cell.trim().replace(/\\\|/g, "|"))),
    );
  const n = Math.max(...rows.map((r) => r.length));
  const natural = Array.from({ length: n }, (_, i) => Math.max(1, ...rows.map((r) => displayWidth(r[i] ?? ""))));
  const room = width - (n - 1) * 3 - 2;
  const total = () => widths.reduce((a, b) => a + b, 0);
  const longest = (i: number) => Math.max(...rows.map((r) => Math.max(...stripAnsi(r[i] ?? "").split(/\s+/).map(displayWidth))));
  const min = natural.map((w, i) => Math.min(w, Math.max(6, Math.min(14, longest(i)))));

  if (min.reduce((a, b) => a + b, 0) > room) {
    const head = hasHeader ? rows[0]! : [];
    return rows.slice(hasHeader ? 1 : 0).flatMap((r, k) => [
      ...(k ? [c.faint("─".repeat(Math.min(width, 24)))] : []),
      ...r.flatMap((cell, i) => wrapAnsi((head[i] ? c.bold(head[i]!) + c.faint(": ") : "") + cell, width)),
    ]);
  }
  // take space from the widest column until everything fits
  const widths = [...natural];
  while (total() > room) {
    let widest = -1;
    widths.forEach((w, i) => {
      if (w > min[i]! && (widest < 0 || w > widths[widest]!)) widest = i;
    });
    widths[widest]!--;
  }

  const out: string[] = [];
  let tall = false;
  const body = rows.map((r, idx) => {
    const cells = widths.map((w, i) => wrapAnsi(idx === 0 && hasHeader ? c.bold(r[i] ?? "") : (r[i] ?? ""), w));
    const height = Math.max(...cells.map((x) => x.length));
    if (height > 1 && idx > 0) tall = true;
    return Array.from({ length: height }, (_, k) => " " + cells.map((x, i) => padTo(x[k] ?? "", widths[i]!)).join(c.faint(" │ ")));
  });
  const rule = (ch: string) => c.faint("─" + widths.map((w) => ch.repeat(w)).join("─┼─") + "─");
  body.forEach((r, idx) => {
    out.push(...r);
    if (idx === 0 && hasHeader) out.push(rule("─"));
    else if (tall && idx < body.length - 1) out.push(c.faint(" " + widths.map((w) => "┈".repeat(w)).join(" ┊ ")));
  });
  return out;
}
