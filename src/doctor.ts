/**
 * /doctor and "kodo doctor": checks everything kodo needs and says what to do
 * when something is wrong. The output holds no key, so it can be shown to
 * whoever helps.
 */
import { count, tr } from "./i18n.ts";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import type { Agent } from "./agent.ts";
import { configPaths, type KodoConfig } from "./config.ts";
import { isGitRepo } from "./git.ts";
import { activePolicy } from "./policy.ts";
import { loadPrefs } from "./prefs.ts";
import { clean } from "./safety.ts";
import { probe } from "./setup.ts";
import { c, out } from "./ui.ts";
import { VERSION, updateNote } from "./version.ts";
import { YouTrack, youtrackAccess } from "./youtrack.ts";

const OLDEST_NODE = 20;
const NARROW_WINDOW = 60;

interface Check {
  /** "bad" = kodo cannot work like this, "warn" = something is missing or could be better */
  state: "ok" | "warn" | "bad";
  text: string;
  /** what to do about it */
  hint?: string;
}

const ok = (text: string): Check => ({ state: "ok", text });
const warn = (text: string, hint?: string): Check => ({ state: "warn", text, hint });
const bad = (text: string, hint?: string): Check => ({ state: "bad", text, hint });

/** Run all checks and print them. `problem` = why no model could be chosen. Returns false if kodo cannot work. */
export async function runDoctor(agent: Agent | null, config: KodoConfig, root: string, signal: AbortSignal, problem?: string): Promise<boolean> {
  out(`\n${c.bold("KODO " + VERSION)}  ${c.gray(`Node ${process.version} · ${os.platform()} ${os.release()} · ${os.arch()}`)}\n\n`);
  const checks = [checkNode, checkVersion, checkPolicy, () => checkSettings(config, root), () => checkModel(agent, problem, signal), () => checkYouTrack(config, signal), () => checkGit(root), checkClipboard, checkWindow];
  const found: Check[] = [];
  for (const check of checks) {
    for (const result of await check()) {
      found.push(result);
      print(result);
    }
    if (signal.aborted) return false;
  }
  const failed = found.filter((x) => x.state === "bad").length;
  const notes = found.filter((x) => x.state === "warn").length;
  if (failed) out(`\n${c.red(tr`${count(failed, tr`Problem`, tr`Probleme`)}: So kann kodo nicht arbeiten.`)}\n`);
  else out(`\n${c.green(notes ? tr`kodo ist einsatzbereit. ${count(notes, tr`Hinweis steht`, tr`Hinweise stehen`)} oben.` : tr`Alles in Ordnung.`)}\n`);
  return !failed;
}

function print({ state, text, hint }: Check) {
  const sign = { ok: c.green("✓"), warn: c.yellow("⚠"), bad: c.red("✗") }[state];
  out(`  ${sign} ${clean(text)}\n`);
  if (hint) out(c.gray(`    → ${clean(hint)}\n`));
}

function checkNode(): Check[] {
  const major = Number(process.versions.node.split(".")[0]);
  return major >= OLDEST_NODE ? [ok(`Node ${process.versions.node}`)] : [bad(tr`Node ${process.versions.node} ist zu alt`, tr`Mindestens Version ${OLDEST_NODE} installieren: https://nodejs.org`)];
}

function checkVersion(): Check[] {
  const note = updateNote(activePolicy());
  return note ? [warn(note)] : [];
}

function checkPolicy(): Check[] {
  const p = activePolicy();
  return [ok(p ? tr`Admin-Freigabeliste aktiv: ${p.source}` : tr`Keine Admin-Freigabeliste (nicht nötig, aber für Firmen empfohlen)`)];
}

async function checkSettings(config: KodoConfig, root: string): Promise<Check[]> {
  const file = configPaths(root)[0]!;
  const exists = await fs.access(file).then(() => true, () => false);
  return [exists ? ok(tr`Einstellungen: ${file}`) : warn(tr`Keine Einstellungen in ${file}`, tr`Anlegen mit: kodo setup`), ...(config.warnings ?? []).map((w) => warn(w))];
}

/** Sends one tiny request, because only that shows whether address, key, model and tools work together. */
async function checkModel(agent: Agent | null, problem: string | undefined, signal: AbortSignal): Promise<Check[]> {
  if (!agent) return [bad(problem ?? tr`Kein Modell eingerichtet`, tr`Einrichten mit: kodo setup`)];
  const { provider, opts } = agent;
  const target = `${provider.label} · ${opts.model} · ${provider.endpoint}`;
  const start = performance.now();
  const trouble = await probe(agent, signal);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  if (!trouble) return [ok(tr`Modell antwortet nach ${seconds} s: ${target}`)];
  return [bad(tr`Modell antwortet nicht: ${target}`, trouble), warn(tr`Mögliche Ursachen: VPN oder Netzwerk, falscher Key, falscher Modellname`, tr`Neu einrichten mit: kodo setup`)];
}

/** Only if it is set up; kodo works without it. */
async function checkYouTrack(config: KodoConfig, signal: AbortSignal): Promise<Check[]> {
  const found = youtrackAccess(config);
  if ("problem" in found) return found.problem ? [warn(found.problem)] : [];
  const { url } = found.access;
  if (loadPrefs().youtrack === false) return [ok(tr`YouTrack: ausgeschaltet, einschalten mit /youtrack on`)];
  try {
    const user = await new YouTrack(found.access, () => () => {}).user(signal);
    return [user ? ok(tr`YouTrack: ${url}, angemeldet als ${user}`) : warn(tr`YouTrack erkennt den Token nicht: ${url}`, tr`Neu eintragen mit: /youtrack setup`)];
  } catch (e) {
    return [warn(tr`YouTrack: ${url}`, (e as Error).message)];
  }
}

const runs = (program: string, args: string[]) =>
  new Promise<boolean>((resolve) => {
    execFile(program, args, { timeout: 5000 }, (e) => resolve(!e));
  });

async function checkGit(root: string): Promise<Check[]> {
  if (!(await runs("git", ["--version"]))) return [warn(tr`Git fehlt`, tr`Ohne Git gibt es kein /diff und /commit, und /undo erfasst keine Befehle.`)];
  if (await isGitRepo(root)) return [ok(tr`Git-Projekt: ${root}`)];
  return [warn(tr`Kein Git-Projekt: ${root}`, tr`Ohne Git gibt es kein /diff und /commit, und /undo erfasst keine Befehle.`)];
}

async function checkClipboard(): Promise<Check[]> {
  if (process.env.SSH_CONNECTION) return [ok(tr`Zwischenablage über das Terminal (SSH)`)];
  const programs = process.platform === "darwin" ? ["pbcopy"] : [process.env.WAYLAND_DISPLAY ? "wl-copy" : "xclip"];
  const folders = (process.env.PATH ?? "").split(":").filter(Boolean);
  const found = await Promise.any(programs.flatMap((p) => folders.map((d) => fs.access(nodePath.join(d, p))))).then(() => true, () => false);
  return [found ? ok(tr`Zwischenablage`) : warn(tr`Kopieren geht nicht: ${programs[0]} fehlt`)];
}

function checkWindow(): Check[] {
  if (!process.stdout.isTTY) return [];
  const { columns, rows } = process.stdout;
  return [columns < NARROW_WINDOW ? warn(tr`Fenster ist schmal: ${columns}×${rows}`, tr`Ab ${NARROW_WINDOW} Spalten passt alles gut.`) : ok(tr`Fenster: ${columns}×${rows}`)];
}
