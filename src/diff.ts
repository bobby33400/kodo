/** Line diff for previews before a file is written. */
import { clean } from "./safety.ts";
import { c, theme } from "./ui.ts";
import { Highlighter } from "./highlight.ts";
import { expandTabs } from "./text.ts";

export interface DiffLine {
  kind: " " | "+" | "-" | "…";
  text: string;
  /** line number in the new file (old file for removed lines) */
  no: number;
}

/**
 * Compare two texts line by line, with `context` unchanged lines around each change.
 * Very large changes are shown as removed and added instead of searching for common lines.
 */
export function diffLines(before: string, after: string, context = 3): DiffLine[] {
  const split = (s: string) => (s === "" ? [] : s.replace(/\n$/, "").split("\n"));
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);

  const all: DiffLine[] = a.slice(0, start).map((text, i) => ({ kind: " ", text, no: i + 1 }));
  if (x.length * y.length <= 4_000_000) {
    // longest common subsequence of the changed middle part
    const w = y.length + 1;
    const lcs = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) all.push({ kind: " ", text: y[j]!, no: start + ++j }), i++;
      else if (i < x.length && (j >= y.length || lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) all.push({ kind: "-", text: x[i]!, no: start + ++i });
      else all.push({ kind: "+", text: y[j]!, no: start + ++j });
    }
  } else {
    x.forEach((text, i) => all.push({ kind: "-", text, no: start + i + 1 }));
    y.forEach((text, i) => all.push({ kind: "+", text, no: start + i + 1 }));
  }
  b.slice(b.length - end).forEach((text, i) => all.push({ kind: " ", text, no: b.length - end + i + 1 }));

  // keep only changes and a few lines around them
  const keep = new Uint8Array(all.length);
  all.forEach((l, i) => {
    if (l.kind !== " ") keep.fill(1, Math.max(0, i - context), Math.min(all.length, i + context + 1));
  });
  const out: DiffLine[] = [];
  all.forEach((l, i) => {
    if (keep[i]) out.push(l);
    else if (out.length ? out.at(-1)!.kind !== "…" : keep.includes(1)) out.push({ kind: "…", text: "", no: 0 });
  });
  return out;
}

/** Colored text for a diff; says how many lines are missing when it is cut. */
export function renderDiff(lines: DiffLine[], max: number, path = ""): { text: string; hidden: number } {
  const shown = lines.slice(0, max);
  const text = shown
    .map((l) => {
      if (l.kind === "…") return c.faint("       ⋯");
      // a diff shows fragments, so every line is colored on its own
      const body = `${l.kind} ${new Highlighter(path).line(expandTabs(clean(l.text)))}`;
      const no = c.faint(String(l.no).padStart(6) + " ");
      if (l.kind === "+") return no + c.bg(theme.diffAdd)(body);
      if (l.kind === "-") return no + c.bg(theme.diffDel)(body);
      return no + body;
    })
    .join("\n");
  return { text, hidden: lines.length - shown.length };
}
