/**
 * Color themes. All code uses one base palette (see ui.ts); a theme maps those
 * numbers when text is drawn, so switching recolors everything on screen.
 * "auto" follows the terminal's own background; the others paint their own.
 */
type ColorMap = Record<number, number>;

export interface Theme {
  name: string;
  light: boolean;
  /** own text and background color; without it the terminal's are used */
  base?: { fg: number; bg: number };
  fg: ColorMap;
  bg: ColorMap;
}

const LIGHT_FG: ColorMap = {
  252: 235, 246: 240, 243: 243, 240: 248, 214: 130, 215: 130, 209: 166, 210: 167, 204: 161, 141: 91, 80: 30, 114: 28, 203: 160,
  75: 26, 180: 94, 157: 22, 217: 88, 16: 231,
};
const LIGHT_BG: ColorMap = { 234: 255, 235: 254, 237: 252, 22: 194, 52: 224, 214: 130, 209: 166, 141: 91 };

/** Replace the accent family (amber, coral, rose) by other hues. */
const accents = (amber: number, soft: number, coral: number, rose: number): ColorMap => ({ 214: amber, 215: soft, 209: coral, 210: coral, 204: rose });

export const THEMES: Theme[] = [
  { name: "auto", light: false, fg: {}, bg: {} },
  { name: "dark", light: false, base: { fg: 252, bg: 233 }, fg: {}, bg: {} },
  { name: "light", light: true, base: { fg: 235, bg: 231 }, fg: LIGHT_FG, bg: LIGHT_BG },
  { name: "ocean", light: false, base: { fg: 252, bg: 234 }, fg: { ...accents(81, 117, 75, 111), 240: 240, 243: 66, 246: 109, 141: 183, 80: 122 }, bg: { 214: 81, 209: 75, 141: 183, 234: 235, 235: 236, 237: 24 } },
  { name: "forest", light: false, base: { fg: 187, bg: 234 }, fg: { ...accents(149, 150, 179, 180), 240: 240, 243: 101, 246: 144, 80: 115, 141: 175 }, bg: { 214: 149, 209: 179, 141: 175, 234: 235, 235: 236, 237: 238 } },
  { name: "mono", light: false, base: { fg: 252, bg: 233 }, fg: { ...accents(255, 254, 252, 250), 80: 255, 141: 250, 114: 252, 75: 252, 203: 255, 180: 250 }, bg: { 214: 255, 209: 252, 141: 250, 22: 238, 52: 236 } },
];

let chosen: Theme = THEMES[0]!;
let terminalLight = lightFromEnv();

function lightFromEnv(): boolean {
  const bg = Number(process.env.COLORFGBG?.split(";").at(-1));
  return bg === 7 || (bg >= 9 && bg <= 15);
}

export const themeName = () => chosen.name;

export function setTheme(name: string): boolean {
  const t = THEMES.find((x) => x.name === name);
  if (t) chosen = t;
  return !!t;
}

/** Answer of the terminal to "what is your background color?" (OSC 11). */
export function setTerminalBackground(reply: string): boolean {
  const m = reply.match(/rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16) / (16 ** h.length - 1)) as [number, number, number];
  terminalLight = 0.299 * r + 0.587 * g + 0.114 * b > 0.5;
  return true;
}

/** Codes that select the theme's own text and background ("" for auto). */
export const baseCodes = () => (chosen.base ? `\x1b[38;5;${chosen.base.fg};48;5;${chosen.base.bg}m` : "");

/** Translate base colors to the active theme. */
export function paint(s: string): string {
  const t = chosen.name === "auto" && terminalLight ? { ...chosen, fg: LIGHT_FG, bg: LIGHT_BG } : chosen;
  if (!t.base && t.fg !== LIGHT_FG) return s;
  return s.replace(/\x1b\[([0-9;]*)m/g, (_, params: string) => {
    const p = params === "" ? ["0"] : params.split(";");
    const out: string[] = [];
    for (let i = 0; i < p.length; i++) {
      if ((p[i] === "38" || p[i] === "48") && p[i + 1] === "5") {
        const n = Number(p[i + 2]);
        out.push(p[i]!, "5", String((p[i] === "38" ? t.fg : t.bg)[n] ?? n));
        i += 2;
      } else if (t.base && p[i] === "39") out.push(`38;5;${t.base.fg}`);
      else if (t.base && p[i] === "49") out.push(`48;5;${t.base.bg}`);
      else if (t.base && p[i] === "0") out.push(`0;38;5;${t.base.fg};48;5;${t.base.bg}`);
      else out.push(p[i]!);
    }
    return `\x1b[${out.join(";")}m`;
  });
}
