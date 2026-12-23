/**
 * Settings of the user (~/.kodo/config.json) and the project (kodo.json). A
 * project may only suggest harmless things: a cloned repository must not be
 * able to redirect code to another server or allow itself commands.
 */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

/**
 * Config file in the same shape as opencode's, so an opencode "provider"
 * block can be pasted as-is:
 *
 * {
 *   "model": "firma/modell-a",
 *   "provider": {
 *     "firma": {
 *       "name": "Firmen-KI",
 *       "options": { "baseURL": "https://…/api", "apiKey": "{env:FIRMA_API_KEY}" },
 *       "models": { "modell-a": {} }
 *     }
 *   }
 * }
 *
 * Read from ~/.kodo/config.json, then <project>/kodo.json (project wins).
 * apiKey may be "{env:VAR}" to read it from an environment variable.
 */
export interface ProviderConfig {
  name?: string;
  npm?: string;
  /** "anthropic" for Claude's own interface; everything else is OpenAI-compatible */
  type?: string;
  baseURL?: string;
  apiKey?: string;
  options?: { baseURL?: string; apiKey?: string };
  models?: Record<string, { name?: string; limit?: { context?: number; output?: number } }>;
}

export interface KodoConfig {
  model?: string;
  provider?: Record<string, ProviderConfig>;
  /** keep full sessions (prompts, answers, file contents) on disk – off by default */
  storeSessions?: boolean;
  /** keep the input history on disk – off by default */
  storeHistory?: boolean;
  /** shell commands: "allow" runs without asking, "deny" never runs */
  permissions?: { allow?: string[]; deny?: string[] };
  /** commands to run after file changes, e.g. ["npm test"] */
  checks?: string[];
  /** environment variables that look secret but commands may see, e.g. ["GITHUB_TOKEN"] */
  passEnv?: string[];
  /** own formatters, e.g. { "*.sql": "sqlfluff fix $FILE" } */
  formatters?: Record<string, string>;
  /** reading tickets: address and personal token ("{env:NAME}" is possible); `projects` limits what may be read */
  youtrack?: { url?: string; token?: string; projects?: string[] };
  /** notes about settings that were ignored (shown at startup) */
  warnings?: string[];
}

export interface ResolvedCustomProvider {
  anthropic: boolean;
  id: string;
  label: string;
  baseURL: string;
  apiKey?: string;
  models: string[];
  /** context window per model from "limit.context" */
  contextLimits: Record<string, number>;
}

export const kodoHome = () => process.env.KODO_HOME ?? nodePath.join(os.homedir(), ".kodo");

export function configPaths(root: string): string[] {
  return [nodePath.join(kodoHome(), "config.json"), nodePath.join(root, "kodo.json")];
}

/** Content of a settings file, null if there is none. Broken files are an error, not ignored. */
async function readJson(path: string): Promise<KodoConfig | null> {
  let text: string;
  try {
    text = await fs.readFile(path, "utf8");
  } catch {
    return null;
  }
  try {
    // tolerate // comments like opencode's .jsonc
    return JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  } catch (e) {
    throw new Error(tr`Konfiguration ${path} ist kein gültiges JSON: ${(e as Error).message}`);
  }
}

/**
 * User config (~/.kodo/config.json) plus project config (<project>/kodo.json).
 * A project file may only choose the model and suggest checks (which still
 * need approval before they run): providers, endpoints, storage settings and
 * permissions from a repository are ignored, so a cloned project cannot
 * redirect prompts and code or allow itself commands.
 */
export async function loadConfig(root: string): Promise<KodoConfig> {
  const [userPath, projectPath] = configPaths(root);
  const user = (await readJson(userPath!)) ?? {};
  const project = (await readJson(projectPath!)) ?? {};
  const warnings: string[] = [];
  if (project.provider && Object.keys(project.provider).length) {
    warnings.push(tr`Anbieter aus ${projectPath} werden ignoriert – Anbieter dürfen nur in ${userPath} oder in der Admin-Richtlinie stehen.`);
  }
  if (project.storeSessions !== undefined || project.storeHistory !== undefined) {
    warnings.push(tr`Speicher-Einstellungen aus ${projectPath} werden ignoriert.`);
  }
  if (project.permissions !== undefined || project.passEnv !== undefined || project.formatters !== undefined) {
    warnings.push(tr`Befehlsregeln aus ${projectPath} werden ignoriert – sie dürfen nur in ${userPath} stehen.`);
  }
  if (project.youtrack !== undefined) {
    warnings.push(tr`YouTrack-Einstellungen aus ${projectPath} werden ignoriert – sie dürfen nur in ${userPath} stehen.`);
  }
  const secrets = [...Object.values(user.provider ?? {}).map((p) => p.options?.apiKey ?? p.apiKey), user.youtrack?.token];
  if (secrets.some((s) => /^(?!\{env:)./.test(s ?? ""))) {
    const mode = await fs.stat(userPath!).then((st) => st.mode, () => 0);
    if (mode & 0o077) warnings.push(tr`${userPath} enthält einen API-Key und ist für andere Benutzer zugänglich. Abhilfe: chmod 600 ${userPath}`);
  }
  return {
    permissions: {
      allow: list(user.permissions?.allow, "permissions.allow", userPath!) ?? [],
      deny: list(user.permissions?.deny, "permissions.deny", userPath!),
    },
    checks: list(project.checks, "checks", projectPath!) ?? list(user.checks, "checks", userPath!) ?? [],
    passEnv: list(user.passEnv, "passEnv", userPath!) ?? [],
    formatters: commands(user.formatters, userPath!),
    youtrack: youtrackSettings(user.youtrack, userPath!),
    model: project.model ?? user.model,
    provider: { ...(user.provider ?? {}) },
    storeSessions: user.storeSessions === true,
    storeHistory: user.storeHistory === true,
    warnings,
  };
}

function youtrackSettings(v: unknown, file: string): KodoConfig["youtrack"] {
  if (v === undefined) return undefined;
  const y = v as Record<string, unknown> | null;
  if (!y || typeof y !== "object" || ![y.url, y.token].every((x) => x === undefined || typeof x === "string") || (typeof y.url === "string" && !URL.canParse(y.url))) {
    throw new Error(tr`${file}: "youtrack" braucht eine Adresse und einen Token, z. B. {"url": "https://youtrack.example.com", "token": "{env:YOUTRACK_TOKEN}"}.`);
  }
  return { url: y.url as string, token: y.token as string, projects: list(y.projects, "youtrack.projects", file) };
}

function commands(v: unknown, file: string): Record<string, string> {
  if (v === undefined) return {};
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.values(v).every((x) => typeof x === "string" && x.trim())) {
    throw new Error(tr`${file}: "formatters" muss Dateimuster und Befehle enthalten, z. B. {"*.sql": "sqlfluff fix $FILE"}.`);
  }
  return v as Record<string, string>;
}

function list(v: unknown, name: string, file: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Error(tr`${file}: "${name}" muss eine Liste von Texten sein, z. B. ["npm test"].`);
  return v.map((x: string) => x.trim()).filter(Boolean);
}

/** Environment variables the config reads keys and tokens from. */
export function keyVariables(cfg: KodoConfig): string[] {
  const secrets = [...Object.values(cfg.provider ?? {}).map((p) => p.options?.apiKey ?? p.apiKey), cfg.youtrack?.token];
  return secrets.flatMap((s) => s?.match(/^\{env:(\w+)\}$/)?.[1] ?? []);
}

/** API key for a provider id from the user config ("apiKey" or "{env:VAR}"), if any. */
export function userApiKey(cfg: KodoConfig, id: string): string | undefined {
  const p = cfg.provider?.[id];
  return secretValue(tr`Anbieter "${id}"`, p?.options?.apiKey ?? p?.apiKey);
}

/** A key or token from the settings; "{env:NAME}" is looked up. `who` needs it, for the message when the variable is missing. */
export function secretValue(who: string, value: string | undefined): string | undefined {
  if (!value) return undefined;
  const m = value.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (!m) return value;
  const v = process.env[m[1]!]?.trim();
  if (!v) throw new Error(tr`${who} erwartet den Key in der Umgebungsvariable ${m[1]}, die ist aber nicht gesetzt: export ${m[1]}=…`);
  return v;
}

/** Provider from the settings with its key looked up, null if it is not defined there. */
export function customProvider(cfg: KodoConfig, id: string): ResolvedCustomProvider | null {
  const p = cfg.provider?.[id];
  if (!p) return null;
  const baseURL = p.options?.baseURL ?? p.baseURL;
  if (!baseURL) throw new Error(tr`Anbieter "${id}" in der Konfiguration hat keine baseURL.`);
  return {
    anthropic: p.type === "anthropic",
    id,
    label: p.name ?? id,
    baseURL,
    apiKey: secretValue(tr`Anbieter "${id}"`, p.options?.apiKey ?? p.apiKey),
    models: Object.keys(p.models ?? {}),
    contextLimits: Object.fromEntries(
      Object.entries(p.models ?? {})
        .filter(([, m]) => typeof m?.limit?.context === "number")
        .map(([id, m]) => [id, m.limit!.context!]),
    ),
  };
}

/**
 * Change ~/.kodo/config.json; everything `change` does not touch stays. The
 * file is readable only by the user and replaced in one step.
 */
export async function updateUserConfig(change: (raw: KodoConfig) => void) {
  const file = configPaths(".")[0]!;
  let raw: KodoConfig = {};
  const text = await fs.readFile(file, "utf8").catch(() => "");
  if (text.trim()) {
    const bare = text.replace(/^\s*\/\/.*$/gm, "");
    raw = JSON.parse(bare) as KodoConfig;
    // comments cannot be kept, so keep the old file
    if (bare !== text) await fs.writeFile(`${file}.bak`, text, { mode: 0o600 });
  }
  change(raw);
  await fs.mkdir(nodePath.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  await fs.rename(tmp, file);
}

/** Allow a kind of command for good, e.g. "npm test *". */
export const allowForever = (rule: string) =>
  updateUserConfig((raw) => {
    const allow = raw.permissions?.allow ?? [];
    if (!allow.includes(rule)) raw.permissions = { ...raw.permissions, allow: [...allow, rule] };
  });
