/**
 * Admin policy: which providers, endpoints and models kodo may use.
 *
 * The policy lives at a fixed system path that only an administrator can
 * change. When it exists, it is the only source of providers and endpoints:
 * user and project config files can no longer add or redirect providers, and
 * every single HTTP request is checked against the allowed endpoint before it
 * leaves the machine.
 *
 *   macOS: /Library/Application Support/kodo/policy.json
 *   Linux: /etc/kodo/policy.json
 *
 * {
 *   "providers": {
 *     "firma": {
 *       "name": "Firmen-KI",
 *       "type": "openai-compatible",          // or "anthropic"
 *       "baseURL": "https://ki.example.com/v1",
 *       "apiKeyEnv": "FIRMA_API_KEY",         // optional
 *       "models": { "modell-a": { "limit": { "context": 400000 } }, "modell-b": {} }
 *     }
 *   },
 *   "defaultModel": "firma/modell-a",
 *   "allowSessionStorage": false,
 *   "allowHistory": false,
 *   "denyCommands": ["git push *"],
 *   "allowAgents": false,                   // optional: sub-agents for nobody; without it, users decide
 *   "youtrack": {                           // optional: without it, tickets cannot be read
 *     "url": "https://youtrack.example.com",
 *     "projects": ["ABC", "DEF"],           // optional: only these projects
 *     "tokenEnv": "YOUTRACK_TOKEN"          // optional
 *   },
 *   "latestVersion": "0.9.0",               // optional: older versions show a note …
 *   "updateInfo": "Paket im Teamordner"     // … with this text
 * }
 */
import { tr } from "./i18n.ts";
import fs from "node:fs";
import nodePath from "node:path";

export const SYSTEM_POLICY_PATH =
  process.platform === "darwin" ? "/Library/Application Support/kodo/policy.json" : "/etc/kodo/policy.json";

export type ProviderType = "openai-compatible" | "anthropic";

export interface PolicyProvider {
  id: string;
  name: string;
  type: ProviderType;
  /** normalized: no trailing slash */
  baseURL: string;
  apiKeyEnv?: string;
  models: string[];
  contextLimits: Record<string, number>;
}

export interface Policy {
  /** file the policy was read from */
  source: string;
  /** true when read from the protected system path */
  system: boolean;
  providers: PolicyProvider[];
  defaultModel?: string;
  allowSessionStorage: boolean;
  allowHistory: boolean;
  /** shell commands kodo never runs, whatever the user configures */
  denyCommands: string[];
  /** false: nobody can turn on sub-agents, which send up to four requests at once */
  allowAgents: boolean;
  /** the YouTrack that may be read; without it, none */
  youtrack?: { url: string; projects?: string[]; tokenEnv?: string };
  /** version users should have; older ones show a note with `updateInfo` */
  latestVersion?: string;
  updateInfo?: string;
}

let active: Policy | null = null;

/** The policy loaded at startup (null = no admin policy). */
export function activePolicy(): Policy | null {
  return active;
}

export function setActivePolicy(p: Policy | null) {
  active = p;
}

/** A request or setting the admin policy does not allow. */
export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

/**
 * Load the admin policy. A policy at the system path must be owned by root
 * and not writable by anyone else; otherwise kodo refuses to start.
 * KODO_POLICY_FILE is only honoured when there is no system policy, so it can
 * add restrictions (e.g. for testing) but never weaken an admin's policy.
 */
export function loadPolicy(): Policy | null {
  if (policyExists(SYSTEM_POLICY_PATH)) {
    assertProtected(SYSTEM_POLICY_PATH);
    return parsePolicy(SYSTEM_POLICY_PATH, true);
  }
  const override = process.env.KODO_POLICY_FILE;
  if (override) return parsePolicy(nodePath.resolve(override), false);
  return null;
}

const unreadable = (file: string, e: unknown) => new PolicyError(tr`Admin-Richtlinie ${file} kann nicht gelesen werden: ${(e as Error).message}. kodo startet nicht.`);

/**
 * Only "there is nothing" counts as no policy. A folder this user may not open
 * or a link that leads nowhere is an error: a wrong file permission must not
 * switch the policy off without anyone noticing. Exported for tests.
 */
export function policyExists(file: string): boolean {
  for (const p of [nodePath.dirname(file), file]) {
    let link = false;
    try {
      link = fs.lstatSync(p).isSymbolicLink();
      fs.statSync(p);
    } catch (e) {
      if (!link && (e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw unreadable(file, e);
    }
  }
  return true;
}

/** exported for tests */
export function assertProtected(file: string) {
  // the file can be a link; then the folder it is really in counts as well
  for (const p of new Set([file, nodePath.dirname(file), nodePath.dirname(fs.realpathSync(file))])) {
    const st = fs.statSync(p);
    if (st.uid !== 0 || (st.mode & 0o022) !== 0) {
      throw new PolicyError(
        tr`Die Admin-Richtlinie ${file} ist nicht vor Änderungen geschützt: ${p} muss root gehören und darf nur von root beschreibbar sein. kodo startet aus Sicherheitsgründen nicht.`,
      );
    }
  }
}

/** Read and check the policy. Anything wrong in it is an error, so a typo never means "no restrictions". */
function parsePolicy(file: string, system: boolean): Policy {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  } catch (e) {
    throw unreadable(file, e);
  }
  const fail = (msg: string): never => {
    throw new PolicyError(tr`Admin-Richtlinie ${file}: ${msg}. kodo startet nicht.`);
  };
  /** An address that is encrypted or on this computer, normalized. */
  const address = (value: unknown, who: string, key: string): string => {
    if (typeof value !== "string") return fail(tr`${who}: "${key}" fehlt`);
    if (!URL.canParse(value)) return fail(tr`${who}: "${key}" ist keine gültige Adresse`);
    const { protocol, hostname } = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    if (protocol !== "https:" && !(protocol === "http:" && local)) fail(tr`${who}: nur https-Adressen sind erlaubt`);
    return normalizeBase(value);
  };
  const providersRaw = raw.providers as Record<string, Record<string, unknown>> | undefined;
  if (!providersRaw || typeof providersRaw !== "object" || !Object.keys(providersRaw).length) fail(tr`"providers" fehlt oder ist leer`);

  const providers: PolicyProvider[] = Object.entries(providersRaw!).map(([id, p]) => {
    const type = (p.type ?? "openai-compatible") as ProviderType;
    if (type !== "openai-compatible" && type !== "anthropic") fail(tr`Anbieter "${id}": unbekannter type "${String(p.type)}"`);
    const baseURL = address(p.baseURL, tr`Anbieter "${id}"`, "baseURL");
    const modelsRaw = p.models;
    const models: string[] = Array.isArray(modelsRaw) ? modelsRaw.map(String) : Object.keys((modelsRaw as object) ?? {});
    if (!models.length) fail(tr`Anbieter "${id}": keine Modelle freigegeben ("models")`);
    const contextLimits: Record<string, number> = {};
    if (modelsRaw && !Array.isArray(modelsRaw)) {
      for (const [m, v] of Object.entries(modelsRaw as Record<string, { limit?: { context?: number } }>)) {
        if (typeof v?.limit?.context === "number") contextLimits[m] = v.limit.context;
      }
    }
    return {
      id,
      name: typeof p.name === "string" ? p.name : id,
      type,
      baseURL,
      apiKeyEnv: typeof p.apiKeyEnv === "string" ? p.apiKeyEnv : undefined,
      models,
      contextLimits,
    };
  });

  const youtrack = (): Policy["youtrack"] => {
    if (raw.youtrack === undefined) return undefined;
    const y = (raw.youtrack ?? {}) as Record<string, unknown>;
    return {
      url: address(y.url, "youtrack", "url"),
      projects: y.projects === undefined ? undefined : stringList(y.projects) ?? fail(tr`youtrack: "projects" muss eine Liste von Projekt-Kürzeln sein, z. B. ["ABC"]`),
      tokenEnv: typeof y.tokenEnv === "string" ? y.tokenEnv : undefined,
    };
  };
  /** optional text: "" when missing, null when it is something else */
  const text = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? v : null);
  const defaultModel = typeof raw.defaultModel === "string" ? raw.defaultModel : undefined;
  const policy: Policy = {
    source: file,
    system,
    providers,
    defaultModel,
    allowSessionStorage: raw.allowSessionStorage === true,
    allowHistory: raw.allowHistory === true,
    latestVersion: text(raw.latestVersion) ?? fail(tr`"latestVersion" muss ein Text sein, z. B. "0.9.0"`),
    updateInfo: text(raw.updateInfo) ?? fail(tr`"updateInfo" muss ein Text sein`),
    youtrack: youtrack(),
    denyCommands: raw.denyCommands === undefined ? [] : stringList(raw.denyCommands) ?? fail(tr`"denyCommands" muss eine Liste von Texten sein`),
    allowAgents: raw.allowAgents === undefined ? true : typeof raw.allowAgents === "boolean" ? raw.allowAgents : fail(tr`"allowAgents" muss true oder false sein`),
  };
  if (defaultModel && !isModelAllowed(policy, defaultModel.split("/")[0]!, defaultModel.split("/").slice(1).join("/"))) {
    fail(tr`"defaultModel" ${defaultModel} ist selbst nicht freigegeben`);
  }
  return policy;
}

const stringList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);

export function normalizeBase(url: string): string {
  const u = new URL(url);
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

export function isModelAllowed(policy: Policy, providerId: string, model: string): boolean {
  return !!policy.providers.find((p) => p.id === providerId)?.models.includes(model);
}

/** true if `url` lies under the allowed base URL (same origin, same path prefix) */
export function isUnderBase(url: string, base: string): boolean {
  let target: URL;
  let allowed: URL;
  try {
    target = new URL(url);
    allowed = new URL(base);
  } catch {
    return false;
  }
  if (target.origin !== allowed.origin) return false;
  const prefix = allowed.pathname.replace(/\/+$/, "");
  return target.pathname === prefix || target.pathname.startsWith(prefix + "/") || prefix === "";
}

/**
 * Check a request before it is sent: provider, endpoint and model must all
 * be on the admin's list. Called for every model request, including
 * background work such as summarizing the conversation.
 */
export function checkRequest(policy: Policy, providerId: string | undefined, endpoint: string, model: string) {
  const p = policy.providers.find((x) => x.id === providerId);
  if (!p) throw new PolicyError(tr`Anbieter "${providerId ?? "?"}" ist nicht freigegeben. Die Anfrage wurde nicht gesendet.`);
  if (normalizeBase(endpoint) !== p.baseURL) {
    throw new PolicyError(tr`Endpunkt ${endpoint} ist für "${p.id}" nicht freigegeben (erlaubt: ${p.baseURL}). Die Anfrage wurde nicht gesendet.`);
  }
  if (!p.models.includes(model)) {
    throw new PolicyError(tr`Modell "${p.id}/${model}" ist nicht freigegeben. Die Anfrage wurde nicht gesendet.`);
  }
}

/**
 * fetch that never follows redirects. A redirect (307/308) would send the
 * whole prompt again to whatever address the server names.
 */
export const directFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, { ...init, redirect: "manual" });
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400 && res.status !== 304)) {
    const to = res.headers.get("location") ?? tr`eine andere Adresse`;
    await res.body?.cancel().catch(() => {});
    throw new PolicyError(tr`Blockiert: Der Server wollte die Anfrage an ${to} weiterleiten. Sie wurde dort nicht gesendet.`);
  }
  return res;
};

/**
 * fetch wrapper for the SDK clients: refuses any HTTP request that does not
 * go to the allowed endpoint (covers retries and anything the SDK does on its
 * own) and any redirect away from it.
 */
export function guardedFetch(allowedBase: string): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isUnderBase(url, allowedBase)) {
      return Promise.reject(new PolicyError(tr`Blockiert: ${url} liegt außerhalb des freigegebenen Endpunkts ${allowedBase}.`));
    }
    return directFetch(input, init);
  };
}
