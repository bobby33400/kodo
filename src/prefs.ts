/** Display settings kodo changes itself (/theme, /language, /notify, /sidebar …): ~/.kodo/ui.json. No keys, no prompts. */
import fs from "node:fs";
import nodePath from "node:path";
import { kodoHome } from "./config.ts";

export interface Prefs {
  theme?: string;
  language?: string;
  notify?: boolean;
  /** sidebar: "auto" (default) = in wide windows, and in medium ones during a job */
  sidebar?: "auto" | "on" | "off";
  /** false: tickets are not read, although YouTrack is set up (/youtrack off) */
  youtrack?: boolean;
  /** true: the model may use sub-agents (off by default, they cost extra tokens) */
  agents?: boolean;
  /** format changed files: true = with the project's formatter, false = never */
  format?: boolean;
  /** also load skills written for Claude Code */
  claudeSkills?: boolean;
}

const file = () => nodePath.join(kodoHome(), "ui.json");

export function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(fs.readFileSync(file(), "utf8")) as Prefs;
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}

export function savePrefs(change: Prefs) {
  fs.mkdirSync(kodoHome(), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ ...loadPrefs(), ...change }, null, 2) + "\n");
}
