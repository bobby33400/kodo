/**
 * Decides which provider and model are used: from the command line, the
 * environment, the settings, or – if there is an admin policy – only from what
 * the policy allows.
 */
import { tr } from "../i18n.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { OpenAIProvider } from "./openai.ts";
import type { Provider } from "./types.ts";
import { customProvider, configPaths, userApiKey, type KodoConfig } from "../config.ts";
import { activePolicy, guardedFetch, PolicyError, SYSTEM_POLICY_PATH, type Policy, type PolicyProvider } from "../policy.ts";

export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

/**
 * As soon as the config file defines providers, only those providers and the
 * models listed under them are allowed. The built-in Claude/OpenAI defaults
 * are then not offered and cannot be selected.
 */
export function isRestricted(cfg: KodoConfig): boolean {
  return !!activePolicy() || Object.keys(cfg.provider ?? {}).length > 0;
}

/** Allowed "provider/model" pairs from the config file. */
export function allowedModels(cfg: KodoConfig): { provider: string; model: string; label: string }[] {
  const list: { provider: string; model: string; label: string }[] = [];
  for (const [id, p] of Object.entries(cfg.provider ?? {})) {
    for (const m of Object.keys(p.models ?? {})) list.push({ provider: id, model: m, label: p.name ?? id });
  }
  return list;
}

function notAllowed(what: string, cfg: KodoConfig): Error {
  const list = allowedModels(cfg).map((a) => `${a.provider}/${a.model}`);
  return new Error(
    tr`${what} ist nicht freigegeben. Erlaubt sind nur die Modelle aus ${configPaths(".")[0]}: ${list.join(", ") || tr`(keine)`}`,
  );
}

/**
 * Decide provider + model from (in order): --provider, --model ("id/model"),
 * KODO_MODEL, "model" in the config file, then (only without config
 * providers) the API keys that are set.
 */
export function resolveProvider(flag: string | undefined, modelFlag: string | undefined, cfg: KodoConfig) {
  const policy = activePolicy();
  if (policy) return resolveWithPolicy(policy, flag, modelFlag, cfg);
  const restricted = isRestricted(cfg);

  const custom = (id: string, model?: string) => {
    const p = customProvider(cfg, id)!;
    if (restricted && !p.models.length) {
      throw new Error(tr`Für Anbieter "${id}" sind in der Konfiguration keine Modelle eingetragen ("models").`);
    }
    const m = model ?? p.models[0];
    if (!m) throw new Error(tr`Für Anbieter "${id}" ist kein Modell angegeben (-m oder "models" in der Konfiguration).`);
    if (restricted && !p.models.includes(m)) throw notAllowed(tr`Modell "${id}/${m}"`, cfg);
    return {
      provider: p.anthropic
        ? new AnthropicProvider({ id: p.id, label: p.label, baseURL: p.baseURL, apiKey: p.apiKey, defaultModel: m })
        : new OpenAIProvider({ id: p.id, label: p.label, baseURL: p.baseURL, apiKey: p.apiKey, defaultModel: m, contextLimits: p.contextLimits }),
      model: m,
    };
  };
  const builtin = (name: "anthropic" | "openai", model?: string) => {
    const provider = name === "openai" ? new OpenAIProvider() : new AnthropicProvider();
    return { provider, model: model ?? provider.defaultModel };
  };

  if (flag) {
    if (cfg.provider?.[flag]) {
      // "-p firma -m firma/x" and "-p firma -m x" both work
      const m = modelFlag?.startsWith(flag + "/") ? modelFlag.slice(flag.length + 1) : modelFlag;
      return custom(flag, m);
    }
    if (restricted) throw notAllowed(tr`Anbieter "${flag}"`, cfg);
    if (flag === "anthropic" || flag === "openai") return builtin(flag, modelFlag);
    throw new Error(tr`Unbekannter Anbieter: ${flag} (verfügbar: anthropic, openai). Eigene Anbieter in ${configPaths(".")[0]} eintragen.`);
  }

  const spec = modelFlag ?? process.env.KODO_MODEL ?? cfg.model;
  if (spec?.includes("/")) {
    const [prefix, ...rest] = spec.split("/");
    const model = rest.join("/");
    if (cfg.provider?.[prefix!]) return custom(prefix!, model);
    if (!restricted && (prefix === "anthropic" || prefix === "openai")) return builtin(prefix, model);
  }

  if (restricted) {
    if (spec) {
      // a bare model name is fine if exactly one configured provider lists it
      const matches = allowedModels(cfg).filter((a) => a.model === spec);
      if (matches.length === 1) return custom(matches[0]!.provider, spec);
      throw notAllowed(tr`Modell "${spec}"`, cfg);
    }
    const first = allowedModels(cfg)[0];
    if (!first) throw new Error(tr`In ${configPaths(".")[0]} ist bei keinem Anbieter ein Modell eingetragen ("models").`);
    return custom(first.provider, first.model);
  }

  if (spec) return builtin(spec.startsWith("claude") ? "anthropic" : "openai", spec);
  if (process.env.ANTHROPIC_API_KEY) return builtin("anthropic");
  if (process.env.OPENAI_API_KEY || process.env.OPENAI_BASE_URL) return builtin("openai");
  return builtin("anthropic");
}

/** Provider names a user can pick: only the configured ones if there are any. */
export function providerNames(cfg: KodoConfig): string[] {
  const policy = activePolicy();
  if (policy) return policy.providers.map((p) => p.id);
  return isRestricted(cfg) ? Object.keys(cfg.provider!) : ["anthropic", "openai"];
}

/** Suggestions for /model: only allowed models if the config defines providers. */
export function modelChoices(cfg: KodoConfig): { value: string; hint: string }[] {
  const policy = activePolicy();
  if (policy) return policy.providers.flatMap((p) => p.models.map((m) => ({ value: `${p.id}/${m}`, hint: tr`${p.name} · freigegeben` })));
  if (isRestricted(cfg)) return allowedModels(cfg).map((a) => ({ value: `${a.provider}/${a.model}`, hint: a.label }));
  return CLAUDE_MODELS.map((m) => ({ value: m, hint: "Claude" }));
}

/** The admin has chosen the provider, only the personal key is missing. */
export class MissingKeyError extends Error {}

// ------------------------------------------------------------------ admin policy

function policyList(policy: Policy): string {
  return policy.providers.flatMap((p) => p.models.map((m) => `${p.id}/${m}`)).join(", ");
}

function notAllowedByPolicy(what: string, policy: Policy): PolicyError {
  return new PolicyError(tr`${what} ist durch die Admin-Richtlinie nicht freigegeben. Erlaubt: ${policyList(policy)}`);
}

/** Build a provider that can only talk to the endpoint the admin allowed. */
function policyProvider(pp: PolicyProvider, model: string, cfg: KodoConfig) {
  if (!pp.models.includes(model)) throw new PolicyError(tr`Modell "${pp.id}/${model}" ist durch die Admin-Richtlinie nicht freigegeben.`);
  const apiKey = userApiKey(cfg, pp.id) ?? (pp.apiKeyEnv ? process.env[pp.apiKeyEnv]?.trim() || undefined : undefined);
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(pp.baseURL + "/");
  if (!apiKey && !local) {
    throw new MissingKeyError(
      tr`Kein API-Key für "${pp.name}". Trag ihn in ~/.kodo/config.json unter provider.${pp.id}.options.apiKey ein` +
        (pp.apiKeyEnv ? tr` oder setze ${pp.apiKeyEnv}.` : "."),
    );
  }
  const common = { id: pp.id, label: pp.name, baseURL: pp.baseURL, apiKey, defaultModel: model, fetch: guardedFetch(pp.baseURL) };
  const provider =
    pp.type === "anthropic"
      ? new AnthropicProvider(common)
      : new OpenAIProvider({ ...common, contextLimits: pp.contextLimits, ignoreEnv: true });
  return { provider, model };
}

/**
 * With an admin policy only its providers, endpoints and models exist.
 * Explicit choices (-p, -m, KODO_MODEL, /model) that are not allowed fail;
 * a stale "model" in the user's config falls back to the policy default.
 */
function resolveWithPolicy(policy: Policy, flag: string | undefined, modelFlag: string | undefined, cfg: KodoConfig) {
  const byId = (id: string) => policy.providers.find((p) => p.id === id);

  if (flag) {
    const pp = byId(flag);
    if (!pp) throw notAllowedByPolicy(tr`Anbieter "${flag}"`, policy);
    const m = modelFlag?.startsWith(flag + "/") ? modelFlag.slice(flag.length + 1) : modelFlag;
    return policyProvider(pp, m ?? pp.models[0]!, cfg);
  }

  const pick = (spec: string) => {
    if (spec.includes("/")) {
      const [prefix, ...rest] = spec.split("/");
      const pp = byId(prefix!);
      if (pp && pp.models.includes(rest.join("/"))) return policyProvider(pp, rest.join("/"), cfg);
      return null;
    }
    const matches = policy.providers.filter((p) => p.models.includes(spec));
    return matches.length === 1 ? policyProvider(matches[0]!, spec, cfg) : null;
  };

  const explicit = modelFlag ?? process.env.KODO_MODEL;
  if (explicit) return pick(explicit) ?? (() => { throw notAllowedByPolicy(tr`Modell "${explicit}"`, policy); })();
  if (cfg.model) {
    const r = pick(cfg.model);
    if (r) return r;
  }
  if (policy.defaultModel) return pick(policy.defaultModel)!;
  const first = policy.providers[0]!;
  return policyProvider(first, first.models[0]!, cfg);
}

/** Notes for the user when their config tries something the policy overrides. */
export function policyWarnings(cfg: KodoConfig): string[] {
  const policy = activePolicy();
  if (!policy) return [];
  const warnings: string[] = [];
  for (const [id, p] of Object.entries(cfg.provider ?? {})) {
    const pp = policy.providers.find((x) => x.id === id);
    const url = p.options?.baseURL ?? p.baseURL;
    if (!pp) warnings.push(tr`Anbieter "${id}" aus ~/.kodo/config.json wird ignoriert – nicht in der Admin-Richtlinie.`);
    else if (url && url.replace(/\/+$/, "") !== pp.baseURL) {
      warnings.push(tr`Adresse für "${id}" aus ~/.kodo/config.json wird ignoriert – es gilt ${pp.baseURL} aus der Admin-Richtlinie.`);
    }
  }
  if (policy.youtrack && cfg.youtrack?.url && cfg.youtrack.url.replace(/\/+$/, "") !== policy.youtrack.url) {
    warnings.push(tr`YouTrack-Adresse aus ~/.kodo/config.json wird ignoriert – es gilt ${policy.youtrack.url} aus der Admin-Richtlinie.`);
  }
  if (cfg.model && !modelChoices(cfg).some((m) => m.value === cfg.model || m.value.endsWith("/" + cfg.model))) {
    warnings.push(tr`Modell "${cfg.model}" aus der Konfiguration ist nicht freigegeben – es gilt der Standard der Admin-Richtlinie.`);
  }
  return warnings;
}

export { SYSTEM_POLICY_PATH };
export type { Provider };
