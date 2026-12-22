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
  /** notes about settings that were ignored (shown at startup) */
  warnings?: string[];
}

export interface ResolvedCustomProvider {
  id: string;
  label: string;
  baseURL: string;
  apiKey?: string;
  models: string[];
  /** context window per model from "limit.context" */
  contextLimits: Record<string, number>;
}

export function configPaths(root: string): string[] {
  const home = process.env.KODO_HOME ?? nodePath.join(os.homedir(), ".kodo");
  return [nodePath.join(home, "config.json"), nodePath.join(root, "kodo.json")];
}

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
    throw new Error(`Konfiguration ${path} ist kein gültiges JSON: ${(e as Error).message}`);
  }
}

/**
 * User config (~/.kodo/config.json) plus project config (<project>/kodo.json).
 * A project file may only choose the model: providers, endpoints and storage
 * settings from a repository are ignored, so a cloned project cannot redirect
 * prompts and code to another server.
 */
export async function loadConfig(root: string): Promise<KodoConfig> {
  const [userPath, projectPath] = configPaths(root);
  const user = (await readJson(userPath!)) ?? {};
  const project = (await readJson(projectPath!)) ?? {};
  const warnings: string[] = [];
  if (project.provider && Object.keys(project.provider).length) {
    warnings.push(`Anbieter aus ${projectPath} werden ignoriert – Anbieter dürfen nur in ${userPath} oder in der Admin-Richtlinie stehen.`);
  }
  if (project.storeSessions !== undefined || project.storeHistory !== undefined) {
    warnings.push(`Speicher-Einstellungen aus ${projectPath} werden ignoriert.`);
  }
  return {
    model: project.model ?? user.model,
    provider: { ...(user.provider ?? {}) },
    storeSessions: user.storeSessions === true,
    storeHistory: user.storeHistory === true,
    warnings,
  };
}

/** API key for a provider id from the user config ("apiKey" or "{env:VAR}"), if any. */
export function userApiKey(cfg: KodoConfig, id: string): string | undefined {
  const p = cfg.provider?.[id];
  return resolveSecret(id, p?.options?.apiKey ?? p?.apiKey);
}

function resolveSecret(id: string, value: string | undefined): string | undefined {
  if (!value) return undefined;
  const m = value.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (!m) return value;
  const v = process.env[m[1]!]?.trim();
  if (!v) throw new Error(`Anbieter "${id}" erwartet den Key in der Umgebungsvariable ${m[1]}, die ist aber nicht gesetzt: export ${m[1]}=…`);
  return v;
}

export function customProvider(cfg: KodoConfig, id: string): ResolvedCustomProvider | null {
  const p = cfg.provider?.[id];
  if (!p) return null;
  const baseURL = p.options?.baseURL ?? p.baseURL;
  if (!baseURL) throw new Error(`Anbieter "${id}" in der Konfiguration hat keine baseURL.`);
  return {
    id,
    label: p.name ?? id,
    baseURL,
    apiKey: resolveSecret(id, p.options?.apiKey ?? p.apiKey),
    models: Object.keys(p.models ?? {}),
    contextLimits: Object.fromEntries(
      Object.entries(p.models ?? {})
        .filter(([, m]) => typeof m?.limit?.context === "number")
        .map(([id, m]) => [id, m.limit!.context!]),
    ),
  };
}
