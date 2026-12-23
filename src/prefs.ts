/** Display settings kodo changes itself (/theme, /language, /notify, /sidebar …): ~/.kodo/ui.json. No keys, no prompts. */
import fs from "node:fs";
import nodePath from "node:path";
import { kodoHome } from "./config.ts";
import { tr } from "./i18n.ts";
import { c, out } from "./ui.ts";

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

/** what could not be written, e.g. because the disk is full; holds until kodo ends */
let unsaved: Prefs = {};

export function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(fs.readFileSync(file(), "utf8")) as Prefs;
    return p && typeof p === "object" ? { ...p, ...unsaved } : unsaved;
  } catch {
    return unsaved;
  }
}

/** Never throws: a setting that cannot be saved still holds for this session, and the user is told. */
export function savePrefs(change: Prefs) {
  const next = { ...loadPrefs(), ...change };
  try {
    fs.mkdirSync(kodoHome(), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(next, null, 2) + "\n");
    unsaved = {};
  } catch (e) {
    unsaved = { ...unsaved, ...change };
    out(c.yellow(tr`⚠ Gilt nur bis zum Beenden, Speichern ging nicht: ${(e as Error).message}\n`));
  }
}
