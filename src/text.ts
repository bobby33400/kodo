/** Measuring, cutting and wrapping text with color codes. */

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const WIDE_EMOJI = /\p{Emoji_Presentation}/u;
const EMOJI = /\p{Emoji}/u;

/** Display width of a string (wide CJK and emoji count as 2 columns). */
export function displayWidth(s: string): number {
  const text = s.includes("\x1b") ? stripAnsi(s) : s;
  if (/^[\x20-\x7e]*$/.test(text)) return text.length;
  let w = 0;
  let prevWasEmojiBase = false;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    // variation selector 16 turns the previous symbol into a 2-column emoji ("⚠️")
    if (cp === 0xfe0f) {
      if (prevWasEmojiBase) w += 1;
      prevWasEmojiBase = false;
      continue;
    }
    if (cp < 32 || (cp >= 0x300 && cp <= 0x36f) || cp === 0x200b || cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0e)) continue;
    const wide =
      cp >= 0x1100 &&
      (WIDE_EMOJI.test(ch) ||
        cp <= 0x115f ||
        (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe30 && cp <= 0xfe4f) ||
        (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x1f300 && cp <= 0x1faff));
    prevWasEmojiBase = !wide && cp > 0xff && EMOJI.test(ch);
    w += wide ? 2 : 1;
  }
  return w;
}

export const padTo = (s: string, w: number) => s + " ".repeat(Math.max(0, w - displayWidth(s)));

const TOKENS = /\x1b\[[0-9;]*m|[\s\S]\ufe0f?/gu;

/** Lines of a file: a line break at the end does not start another one. */
export const lineCount = (text: string) => (text ? text.replace(/\n$/, "").split("\n").length : 0);

/** Cut a string with color codes to a display width. */
export function truncate(s: string, width: number): string {
  if (displayWidth(s) <= width) return s;
  let out = "";
  let w = 0;
  for (const [tok] of s.matchAll(TOKENS)) {
    if (tok.startsWith("\x1b[")) {
      out += tok;
      continue;
    }
    const cw = displayWidth(tok);
    if (w + cw > width - 1) break;
    out += tok;
    w += cw;
  }
  return out + "…" + (out.includes("\x1b[") ? "\x1b[39;49;22;23m" : "");
}

/** Shorten a path from the left: the file name matters most. */
export function truncatePath(p: string, width: number): string {
  if (displayWidth(p) <= width) return p;
  const chars = [...p];
  let w = 1;
  let i = chars.length;
  while (i > 0 && w + displayWidth(chars[i - 1]!) <= width) w += displayWidth(chars[--i]!);
  return "…" + chars.slice(i).join("");
}

export const expandTabs = (s: string) => {
  if (!s.includes("\t")) return s;
  let out = "";
  let col = 0;
  for (const [tok] of s.matchAll(TOKENS)) {
    if (tok === "\t") {
      const n = 4 - (col % 4);
      out += " ".repeat(n);
      col += n;
    } else {
      out += tok;
      if (tok === "\n") col = 0;
      else if (!tok.startsWith("\x1b[")) col += displayWidth(tok);
    }
  }
  return out;
};

/**
 * Track which colors/styles are active after `text`, starting from `state`
 * (both as minimal escape sequences). Handles resets of single attributes
 * (22, 23, 39, 49 …), so the carried state never grows.
 */
export function updateSgr(state: string, text: string): string {
  if (!text.includes("\x1b[")) return state;
  let fg = "";
  let bg = "";
  const on = new Set<number>();
  for (const m of (state + text).matchAll(/\x1b\[([0-9;]*)m/g)) {
    const p = m[1] === "" ? [0] : m[1]!.split(";").map(Number);
    for (let i = 0; i < p.length; i++) {
      const n = p[i]!;
      if (n === 0) {
        fg = bg = "";
        on.clear();
      } else if ([1, 2, 3, 4, 7, 9].includes(n)) on.add(n);
      else if (n === 22) on.delete(1), on.delete(2);
      else if ([23, 24, 27, 29].includes(n)) on.delete(n - 20);
      else if (n === 39) fg = "";
      else if (n === 49) bg = "";
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) fg = String(n);
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) bg = String(n);
      else if (n === 38 || n === 48) {
        const len = p[i + 1] === 5 ? 3 : p[i + 1] === 2 ? 5 : 1;
        const v = p.slice(i, i + len).join(";");
        if (n === 38) fg = v;
        else bg = v;
        i += len - 1;
      }
    }
  }
  const codes = [...[...on].sort().map(String), fg, bg].filter(Boolean);
  return codes.length ? `\x1b[${codes.join(";")}m` : "";
}

/** An invisible mark (no-break space): wrapped rows continue below this column. */
export const HANG = "\u00a0";

/**
 * What a wrapped line continues with: list items and tool output stay
 * indented, quotes and code keep their bar.
 */
function continuation(line: string): string {
  const plain = stripAnsi(line);
  const hang = plain.match(/^ {2}[^\u00a0]*\u00a0/);
  if (hang) return " ".repeat(displayWidth(hang[0]));
  const bar = plain.match(/^(\s*)│ (\s*)/);
  if (bar) return `${bar[1]}\x1b[38;5;240m│\x1b[39m ${" ".repeat(Math.min(bar[2]!.length + 2, 12))}`;
  const m =
    plain.match(/^\s*(?:[•☐☑▸⎿✗✓✻✖↗⚠⛔❯$↶]|\d+\.) +/) ?? // lists, tool lines, notes
    plain.match(/^\s+\d+ [ +-] \s*/) ?? // diff lines
    plain.match(/^\s+/);
  return " ".repeat(m ? displayWidth(m[0]) : 0);
}

/**
 * Wrap a line with color codes at word boundaries. Words longer than a row are
 * split. Colors continue on the next row, which is indented to match the line.
 */
export function wrapAnsi(line: string, width: number): string[] {
  if (width <= 0 || displayWidth(line) <= width) return [line];
  let hang = continuation(line);
  if (displayWidth(hang) > width / 2) hang = "";
  const hangW = displayWidth(hang);
  const rows: string[] = [];
  let row = "";
  let w = 0;
  let sgr = "";
  // last place in `row` where it may be broken
  let cut = -1;
  let cutSgr = "";
  let cutW = 0;
  let text = false; // the row has visible text besides its indent
  for (const [tok] of line.matchAll(TOKENS)) {
    if (tok.startsWith("\x1b[")) {
      row += tok;
      sgr = updateSgr(sgr, tok);
      continue;
    }
    const cw = displayWidth(tok);
    if (tok === " ") {
      if (w + 1 > width || (!text && rows.length)) {
        // a space at the edge disappears into the line break
        if (w + 1 > width && text) [cut, cutSgr, cutW] = [row.length, sgr, w];
        if (rows.length && !text) continue;
        if (w + 1 > width) {
          rows.push(row);
          [row, w, cut, text] = [hang + sgr, hangW, -1, false];
          continue;
        }
      }
      row += tok;
      w += 1;
      if (text) [cut, cutSgr, cutW] = [row.length, sgr, w];
      continue;
    }
    if (w + cw > width) {
      // breaking right after a list marker would gain nothing
      if (cut > 0 && cutW > hangW) {
        const rest = row.slice(cut);
        rows.push(row.slice(0, cut).replace(/ +$/, ""));
        row = hang + cutSgr + rest;
        w = hangW + (w - cutW);
        text = displayWidth(rest) > 0;
      } else {
        rows.push(row);
        [row, w, text] = [hang + sgr, hangW, false];
      }
      cut = -1;
      // the word itself is longer than a row
      if (w + cw > width) {
        rows.push(row);
        [row, w, text] = [hang + sgr, hangW, false];
      }
    }
    row += tok;
    w += cw;
    text = true;
  }
  rows.push(row);
  return rows;
}
