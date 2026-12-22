/** A conversation and storing it on disk. Storing is off unless the user turned it on and the admin allows it. */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";

export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;

export interface Session {
  id: string;
  title: string;
  root: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  messages: MessageParam[];
}

/**
 * Whether prompts and code may be written to disk. Off by default; turned on
 * by "storeSessions"/"storeHistory" in ~/.kodo/config.json unless the admin
 * policy forbids it. Decided once at startup.
 */
export const storage = { sessions: false, history: false };

export const storageOffHint = () =>
  tr`Sitzungen werden nicht gespeichert (Standard: keine Prompts und kein Code auf der Platte). Einschalten mit "storeSessions": true in ~/.kodo/config.json.`;

const DIR = nodePath.join(process.env.KODO_HOME ?? nodePath.join(os.homedir(), ".kodo"), "sessions");

export function newSession(root: string, model: string): Session {
  const now = new Date().toISOString();
  return { id: randomUUID().slice(0, 8), title: "", root, model, createdAt: now, updatedAt: now, messages: [] };
}

export async function saveSession(s: Session) {
  if (!storage.sessions || s.messages.length === 0) return;
  s.updatedAt = new Date().toISOString();
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(nodePath.join(DIR, `${s.id}.json`), JSON.stringify(s), "utf8");
}

export async function loadSession(id: string): Promise<Session> {
  if (!storage.sessions) throw new Error(storageOffHint());
  return JSON.parse(await fs.readFile(nodePath.join(DIR, `${id}.json`), "utf8"));
}

/** Stored sessions of a project, latest first. */
export async function listSessions(root?: string): Promise<Session[]> {
  if (!storage.sessions) return [];
  let files: string[] = [];
  try {
    files = await fs.readdir(DIR);
  } catch {
    return [];
  }
  const all: Session[] = [];
  for (const f of files.filter((f) => f.endsWith(".json"))) {
    try {
      all.push(JSON.parse(await fs.readFile(nodePath.join(DIR, f), "utf8")));
    } catch {
      /* skip corrupt file */
    }
  }
  return all.filter((s) => !root || s.root === root).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
