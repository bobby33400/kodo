/** Color codes and small formatting helpers shared by the parts of the full-screen interface. */
import os from "node:os";

export const ESC = "\x1b[";
/** text color from the 256-color palette; FG0 ends it */
export const fg = (n: number) => `${ESC}38;5;${n}m`;
/** background color; BG0 ends it */
export const bg = (n: number) => `${ESC}48;5;${n}m`;
export const FG0 = `${ESC}39m`;
export const BG0 = `${ESC}49m`;
/** bold text, without touching colors around it */
export const bold = (s: string) => `${ESC}1m${s}${ESC}22m`;

/** "8 s", "2 min 05 s" */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

/** Path with "~" for the home folder. */
export function shortDir(dir: string): string {
  const home = os.homedir();
  return dir.startsWith(home) ? "~" + dir.slice(home.length) : dir;
}
