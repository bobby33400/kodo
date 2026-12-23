/** Setup assistant: address, key and model, tested before they are saved to ~/.kodo/config.json. */
import { tr } from "./i18n.ts";
import type { Agent, AskInfo } from "./agent.ts";
import { loadConfig, updateUserConfig, type KodoConfig, type ProviderConfig } from "./config.ts";
import { activePolicy, directFetch, guardedFetch } from "./policy.ts";
import { AnthropicProvider } from "./providers/anthropic.ts";
import { OpenAIProvider } from "./providers/openai.ts";
import { resolveProvider } from "./providers/resolve.ts";
import type { CompleteArgs, Provider } from "./providers/types.ts";
import { SILENT, UnavailableError } from "./agent/requests.ts";
import { clean } from "./safety.ts";
import { ALL_TOOLS } from "./tools.ts";
import { c, out } from "./ui.ts";

/** Stands in until a model is set up; it never sends anything. */
export function noProvider(): Provider {
  const missing = () => new Error(tr`Noch kein Modell eingerichtet. /setup führt dich durch die Einrichtung.`);
  return {
    missing,
    name: "openai",
    label: "–",
    endpoint: "–",
    defaultModel: "–",
    complete: () => Promise.reject(missing()),
    isRetryable: () => false,
    isAbort: () => false,
    describeError: () => null,
    contextLimit: () => null,
    isContextOverflow: () => false,
    isUnavailable: () => false,
  };
}

/** Clean up a pasted address: no trailing slash, no /chat/completions. Throws a readable error. */
export function cleanURL(text: string): string {
  const t = text.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    throw new Error(tr`Das ist keine gültige Adresse.`);
  }
  if (url.username || url.password) throw new Error(tr`Die Adresse darf keine Zugangsdaten enthalten.`);
  return (url.origin + url.pathname).replace(/\/+$/, "").replace(/\/(chat\/completions|models)$/, "").replace(/\/+$/, "");
}

/** Entered as "env:NAME", a key stays in that variable: only its name is stored. */
export const storedSecret = (text: string) => (/^env:\w+$/.test(text) ? `{${text}}` : text);
/** The key itself; "" if the variable is not set. */
export const actualSecret = (text: string) => (/^env:\w+$/.test(text) ? (process.env[text.slice(4)]?.trim() ?? "") : text);

export const isLocalURL = (url: string) => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);

export interface FoundModel {
  id: string;
  context?: number;
}
export type Discovery = { base: string; models: FoundModel[] } | { error: "key" | "none" | "unreachable"; detail: string };

/** Ask the server for its models; tries the address with /v1 as well. The key only goes to this host. */
export async function discover(base: string, key: string, anthropic = false): Promise<Discovery> {
  let detail = "";
  let reached = false;
  const bases = /\/v\d+$/.test(base) ? [base] : [base, `${base}/v1`];
  for (const b of bases) {
    try {
      const headers: Record<string, string> = anthropic ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : key ? { authorization: `Bearer ${key}` } : {};
      const res = await directFetch(`${b}/models`, { headers, signal: AbortSignal.timeout(10_000) });
      reached = true;
      if (res.status === 401 || res.status === 403) return { error: "key", detail: `HTTP ${res.status}` };
      const body = (await res.json().catch(() => null)) as { data?: unknown } | unknown[] | null;
      const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : null;
      if (!res.ok || !list) {
        detail = `HTTP ${res.status}`;
        continue;
      }
      const models = (list as Record<string, unknown>[]).flatMap((m) => {
        if (typeof m?.id !== "string") return [];
        const n = [m.context_length, m.context_window, m.max_model_len, m.max_input_tokens].find((x) => typeof x === "number" && x > 0);
        return [{ id: clean(m.id), context: n as number | undefined }];
      });
      return { base: b, models: models.sort((x, y) => x.id.localeCompare(y.id)) };
    } catch (e) {
      detail = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message;
    }
  }
  return { error: reached ? "none" : "unreachable", detail };
}

/** Add or replace one provider in the settings; what is known about it already is kept. */
export async function saveProvider(id: string, p: ProviderConfig, model?: string) {
  await updateUserConfig((raw) => {
    const old = raw.provider?.[id];
    const models = p.models || old?.models ? { models: { ...old?.models, ...p.models } } : {};
    raw.provider = { ...raw.provider, [id]: { ...old, ...p, options: { ...old?.options, ...p.options }, ...models } };
    if (model) raw.model = model;
  });
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "ki";

/**
 * /setup: ask for server, key and model, test them, save them and use them right away.
 * With an admin policy only the key is asked for. Returns false if the user cancelled.
 */
export async function runSetup(agent: Agent, root: string, config: KodoConfig): Promise<boolean> {
  if (!agent.opts.ask) throw new Error(tr`Die Einrichtung braucht ein Terminal.`);
  const ask = async (info: Omit<AskInfo, "kind" | "options" | "other"> & { options?: AskInfo["options"]; other?: string }) =>
    (await agent.opts.ask!(`${info.label} `, { kind: "input", options: [], other: "", ...info }).catch(() => "")).trim();
  /** Number of the chosen answer; "" = cancelled. */
  const choose = async (label: string, options: [string, string][]) => {
    for (;;) {
      const answer = await ask({ label, options: options.map(([key, text]) => ({ key, text })), other: tr`oder Nummer tippen` });
      if (!answer || options.some(([key]) => key === answer)) return answer;
      out(c.yellow(tr`Bitte mit ↑ ↓ wählen oder eine Nummer von 1 bis ${options.length} tippen.\n`));
    }
  };
  const cancelled = () => (out(c.gray(tr`Einrichtung abgebrochen, nichts gespeichert.\n`)), false);
  const askKey = (label: string) => ask({ label, secret: true, other: tr`einfügen (wird verdeckt) oder env:NAME für eine Umgebungsvariable` });

  out(`\n${c.bold(tr`Einrichtung`)}\n`);
  const policy = activePolicy();
  if (policy) {
    // address and models are the admin's decision; only the key is personal
    const list = policy.providers;
    const pick = list.length === 1 ? "1" : await choose(tr`Welcher Anbieter?`, list.map((p, i) => [String(i + 1), p.name]));
    const p = list[Number(pick) - 1];
    if (!p) return cancelled();
    out(c.gray(tr`Dein Admin hat ${p.name} (${p.baseURL}) freigegeben. Es fehlt nur dein API-Key.\n`));
    const key = await askKey(tr`API-Key für ${p.name}`);
    if (!key) return cancelled();
    const found = await discover(p.baseURL, actualSecret(key), p.type === "anthropic");
    if ("error" in found && found.error === "key") return out(c.red(tr`✖ Der Server hat den Key abgelehnt. Nichts gespeichert.\n`)), false;
    await saveProvider(p.id, { options: { apiKey: storedSecret(key) } });
    return activate(agent, root, config);
  }

  const kind = await choose(tr`Womit soll kodo arbeiten?`, [
    ["1", tr`Firmen-Server oder anderer OpenAI-kompatibler Server`],
    ["2", tr`Ollama auf diesem Rechner`],
    ["3", "OpenAI"],
    ["4", "Claude (Anthropic)"],
  ]);
  if (!kind) return cancelled();
  const anthropic = kind === "4";
  let name = { "2": "Ollama", "3": "OpenAI", "4": "Claude" }[kind] ?? "";
  let base = { "2": "http://localhost:11434/v1", "3": "https://api.openai.com/v1", "4": "https://api.anthropic.com/v1" }[kind] ?? "";

  if (kind === "1") {
    name = await ask({ label: tr`Name, z. B. Firmen-KI`, other: tr`frei wählbar, nur zur Anzeige` });
    if (!name) return cancelled();
  }
  let found: Discovery | null = null;
  let key = "";
  for (let tries = 0; tries < 6 && !found; tries++) {
    if (kind === "1") {
      const text = await ask({ label: tr`Adresse des Servers`, initial: base, other: tr`z. B. https://ki.example.com/v1` });
      if (!text) return cancelled();
      try {
        base = cleanURL(text);
      } catch (e) {
        out(c.red(`✖ ${(e as Error).message}\n`));
        continue;
      }
      if (base.startsWith("http:") && !isLocalURL(base)) {
        out(c.yellow(tr`⚠ http ist unverschlüsselt: Key, Prompts und Code wären im Netz lesbar.\n`));
        if ((await choose(tr`Trotzdem verwenden?`, [["1", tr`Nein, andere Adresse`], ["2", tr`Ja, ich weiß, was ich tue`]])) !== "2") continue;
      }
    }
    if (kind !== "2") {
      key = await askKey(tr`API-Key für ${name}`);
      if (!key) return cancelled();
      if (/^env:/.test(key) && !actualSecret(key)) {
        out(c.red(tr`✖ Die Variable ${key.slice(4)} ist nicht gesetzt.\n`));
        continue;
      }
    }
    out(c.gray(tr`Frage ${base} nach den Modellen …\n`));
    const r = await discover(base, actualSecret(key), anthropic);
    if ("error" in r && r.error !== "none") {
      out(c.red(r.error === "key" ? tr`✖ Der Server hat den Key abgelehnt (${r.detail}).\n` : tr`✖ Keine Verbindung zu ${base} (${r.detail}).\n`));
      if (kind === "2") return out(c.gray(tr`Läuft Ollama? Starte es mit: ollama serve\n`)), false;
      continue;
    }
    found = r;
  }
  if (!found) return cancelled();

  let model: FoundModel;
  if ("models" in found && found.models.length) {
    base = found.base;
    const models = found.models;
    const answer = await ask({ label: tr`Welches Modell? (${models.length})`, options: models.map((m) => ({ key: m.id, text: m.id })), filter: true, other: tr`tippen zum Filtern` });
    if (!answer) return cancelled();
    model = models.find((m) => m.id === answer) ?? { id: answer };
  } else {
    out(c.gray(tr`Der Server verrät seine Modelle nicht.\n`));
    const answer = await ask({ label: tr`Name des Modells`, other: tr`genau so, wie der Server es nennt` });
    if (!answer) return cancelled();
    model = { id: answer };
  }

  // Claude's SDK adds /v1 itself
  const baseURL = anthropic ? base.replace(/\/v1$/, "") : base;
  const provider: Provider = anthropic
    ? new AnthropicProvider({ label: name, baseURL, apiKey: actualSecret(key), fetch: guardedFetch(baseURL) })
    : new OpenAIProvider({ label: name, baseURL, apiKey: actualSecret(key) || "local", ignoreEnv: true, fetch: guardedFetch(baseURL) });
  out(c.gray(tr`Teste ${model.id} mit einer kurzen Anfrage (ohne deine Daten) …\n`));
  const problem = await testModel(provider, model.id);
  if (problem) {
    out(c.red(`✖ ${problem}\n`));
    if ((await choose(tr`Trotzdem speichern?`, [["1", tr`Nein, abbrechen`], ["2", tr`Ja, trotzdem speichern`]])) !== "2") return cancelled();
  } else out(c.green(tr`✓ ${model.id} antwortet.\n`));

  if (anthropic || kind === "3") {
    // built in: kodo knows the address already
    await saveProvider(slug(name), { name, type: anthropic ? "anthropic" : undefined, options: { baseURL, apiKey: storedSecret(key) }, models: { [model.id]: limits(model) } }, `${slug(name)}/${model.id}`);
  } else {
    await saveProvider(slug(name), { name, options: { baseURL, ...(key ? { apiKey: storedSecret(key) } : {}) }, models: { [model.id]: limits(model) } }, `${slug(name)}/${model.id}`);
  }
  return activate(agent, root, config);
}

const limits = (m: FoundModel) => (m.context ? { limit: { context: m.context } } : {});

/** Tiny request with a tool, because kodo cannot work without tools. Holds none of the user's data. */
const testRequest = (model: string): CompleteArgs => ({
  model,
  effort: "low",
  effortExplicit: false,
  system: "Reply with OK.",
  tools: ALL_TOOLS.filter((t) => t.name === "list_dir").map((t) => t.spec),
  messages: [{ role: "user", content: [{ type: "text", text: "Reply with OK. Do not call a tool." }] }],
});
const TEST_TIMEOUT_MS = 60_000;

/** Try a model that is not in use yet. Returns the problem, or null. */
export async function testModel(provider: Provider, model: string): Promise<string | null> {
  return problemOf(provider, model, () => provider.complete(testRequest(model), SILENT, AbortSignal.timeout(TEST_TIMEOUT_MS)));
}

/** Try the model in use, with policy check and data-flow log like any request. Returns the problem, or null. */
export async function probe(agent: Agent, signal: AbortSignal): Promise<string | null> {
  const { provider, opts, requests } = agent;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TEST_TIMEOUT_MS)]);
  return problemOf(provider, opts.model, () => requests.send(provider, testRequest(opts.model), SILENT, limit, { purpose: "Test", show() {} }));
}

async function problemOf(provider: Provider, model: string, request: () => Promise<unknown>): Promise<string | null> {
  try {
    await request();
    return null;
  } catch (e) {
    const text = e instanceof UnavailableError ? e.detail : (provider.describeError(e) ?? (e as Error).message);
    return /tool|function/i.test(text) ? tr`${model} unterstützt offenbar keine Tools; damit kann kodo weder Dateien lesen noch ändern. (${text})` : text;
  }
}

/** Use the new settings right away. */
async function activate(agent: Agent, root: string, config: KodoConfig): Promise<boolean> {
  Object.assign(config, await loadConfig(root));
  const r = resolveProvider(undefined, undefined, config);
  agent.provider = agent.opts.provider = r.provider;
  agent.opts.model = agent.session.model = r.model;
  out(c.green(tr`✓ Fertig: ${r.provider.label} · ${r.model}. Gespeichert in ~/.kodo/config.json (nur für dich lesbar).\n`));
  out(c.gray(tr`Weitere Modelle: /setup erneut ausführen. Wechseln: /model\n`));
  return true;
}
