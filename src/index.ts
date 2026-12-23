/**
 * Entry point: reads the command line, loads policy and settings, and starts
 * one of three things – a single run ("kodo run"), the full-screen interface,
 * or the line-by-line one (--classic).
 */
import { setLanguage, tr } from "./i18n.ts";
import readline from "node:readline/promises";
import { clearLine, cursorTo } from "node:readline";
import { existsSync, statSync } from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { parseArgs } from "node:util";
import type { Provider } from "./providers/types.ts";
import { loadConfig, keyVariables, type KodoConfig } from "./config.ts";
import { DEFAULT_DENY } from "./permissions.ts";
import { MissingKeyError, isRestricted, modelChoices, resolveProvider, policyWarnings } from "./providers/resolve.ts";
import { noProvider } from "./setup.ts";
import { loadPolicy, setActivePolicy } from "./policy.ts";
import { Agent, type Effort } from "./agent.ts";
import { newSession, saveSession, loadSession, listSessions, storage, storageOffHint, type Session } from "./session.ts";
import { COMMANDS, EFFORTS } from "./commands.ts";
import { App, describeError, loadHistory, errorText } from "./app.ts";
import { Tui } from "./tui.ts";
import { Terminal } from "./tui/terminal.ts";
import { InlineMenu } from "./menu.ts";
import { expandMentions } from "./files.ts";
import { clean, isPersonalFolder } from "./safety.ts";
import { banner, c, modeLabel, out, setSink, terminalSink } from "./ui.ts";
import { youtrackAccess } from "./youtrack.ts";
import { loadPrefs } from "./prefs.ts";
import { setTheme } from "./theme.ts";
import { runDoctor } from "./doctor.ts";
import { VERSION, updateNote } from "./version.ts";

const help = () => tr`
${c.bold("kodo")} – Terminal-Coding-Agent

${c.bold(tr`Aufruf`)}
  kodo                       interaktive Sitzung im aktuellen Ordner
  kodo run "<aufgabe>"       einmalig ausführen und beenden
  kodo -c                    letzte Sitzung in diesem Ordner fortsetzen
  kodo setup                 Anbieter, API-Key und Modell einrichten
  kodo doctor                prüfen, ob alles funktioniert

${c.bold(tr`Optionen`)}
  -p, --provider <name>      anthropic | openai | eigener Anbieter aus der Konfiguration
  -m, --model <id>           Modell, auch als "anbieter/modell" (z. B. firma/modell-a)
  -e, --effort <stufe>       low | medium | high | xhigh | max
                             (Claude: Standard high; OpenAI/kompatible: nur wenn angegeben)
  -d, --dir <pfad>           Projektordner (Standard: aktueller Ordner)
  -c, --continue             letzte Sitzung fortsetzen
  -s, --session <id>         bestimmte Sitzung laden
      --plan                 im Plan-Modus starten (nur lesen)
      --yolo                 ohne Rückfragen arbeiten (gesperrte Befehle bleiben gesperrt)
      --classic              zeilenweise Ansicht statt Vollbild (auch: KODO_UI=classic)
  -v, --version              Version anzeigen
  -h, --help

${c.bold(tr`In der Sitzung`)}
  /   Befehlsmenü (${COMMANDS.map((x) => "/" + x.name).join(" ")})
  @   Datei anhängen      !   Shell-Befehl      Tab   Plan/Build wechseln

${c.bold(tr`Anmeldung`)}
  Claude:  ANTHROPIC_API_KEY setzen (oder per \`ant auth login\` anmelden)
  OpenAI:  OPENAI_API_KEY setzen
  Kompatible Server (Ollama, OpenRouter, LM Studio …): zusätzlich OPENAI_BASE_URL,
           z. B. OPENAI_BASE_URL=http://localhost:11434/v1 kodo -p openai -m qwen3-coder
  Eigene Anbieter dauerhaft: ~/.kodo/config.json (gleiches Format wie opencode, siehe README)
`;

let activeProvider: Provider | null = null;

// end background processes and restore the terminal when kodo is closed from outside
for (const sig of ["SIGHUP", "SIGTERM"] as const) process.on(sig, () => process.exit(1));

/** Order matters: the policy comes first, so nothing is read or sent that the admin does not allow. */
async function main() {
  const prefs = loadPrefs();
  setTheme(prefs.theme ?? "auto");
  setLanguage(process.env.KODO_LANG ?? prefs.language);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      provider: { type: "string", short: "p", default: process.env.KODO_PROVIDER },
      model: { type: "string", short: "m", default: process.env.KODO_MODEL },
      effort: { type: "string", short: "e" },
      dir: { type: "string", short: "d" },
      continue: { type: "boolean", short: "c" },
      session: { type: "string", short: "s" },
      plan: { type: "boolean" },
      yolo: { type: "boolean" },
      classic: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) return void out(help());
  if (values.version) return void console.log(VERSION);
  if (values.effort && !EFFORTS.includes(values.effort as Effort)) throw new Error(tr`Unbekannte effort-Stufe: ${values.effort}`);
  const effort = (values.effort ?? "high") as Effort;
  const effortExplicit = !!values.effort;

  const root = nodePath.resolve(values.dir ?? process.cwd());
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(tr`Ordner nicht gefunden: ${root}`);
  // Admin policy first: a broken or unprotected policy stops kodo (fail closed).
  const policy = loadPolicy();
  setActivePolicy(policy);
  const config = await loadConfig(root);
  storage.sessions = config.storeSessions === true && (policy ? policy.allowSessionStorage : true);
  storage.history = config.storeHistory === true && (policy ? policy.allowHistory : true);
  const warnings = [...(config.warnings ?? []), ...policyWarnings(config)];
  if (policy && config.storeSessions && !policy.allowSessionStorage) warnings.push(tr`Sitzungsspeicherung ist durch die Admin-Richtlinie abgeschaltet.`);
  if (policy && config.storeHistory && !policy.allowHistory) warnings.push(tr`Eingabeverlauf ist durch die Admin-Richtlinie abgeschaltet.`);

  const note = updateNote(policy);
  if (note) warnings.push(note);

  if (positionals[0] === "doctor") {
    let agent: Agent | null = null;
    let problem: string | undefined;
    try {
      const { provider, model } = resolveProvider(values.provider, values.model, config);
      if (policy || isConfigured(config, values.provider ?? values.model)) agent = new Agent(newSession(root, model), { provider, model, effort, effortExplicit, autoApprove: false });
    } catch (e) {
      problem = (e as Error).message;
    }
    process.exitCode = (await runDoctor(agent, config, root, new AbortController().signal, problem)) ? 0 : 1;
    return;
  }

  const oneShot = positionals[0] === "run";
  const wantsSetup = positionals[0] === "setup";
  const fullscreen = process.stdin.isTTY && process.stdout.isTTY && !values.classic && process.env.KODO_UI !== "classic";
  let setup = wantsSetup || (!policy && !isConfigured(config, values.provider ?? values.model));
  let chosen: { provider: Provider; model: string } | null = null;
  if (!setup) {
    try {
      chosen = resolveProvider(values.provider, values.model, config);
    } catch (e) {
      if (!(e instanceof MissingKeyError) || oneShot || !fullscreen) throw e;
      setup = true;
    }
  }
  if (setup && (oneShot || !fullscreen)) {
    throw new Error(tr`Noch kein Modell eingerichtet. Starte in einem Terminal: kodo setup`);
  }
  const provider = chosen?.provider ?? noProvider();
  const model = chosen?.model ?? "–";
  activeProvider = provider;
  let session: Session = newSession(root, model);
  if ((values.session || values.continue) && !storage.sessions) throw new Error(storageOffHint());
  if (values.session) session = await loadSession(values.session);
  else if (values.continue) session = (await listSessions(root))[0] ?? session;
  const youtrack = youtrackAccess(config);
  if ("problem" in youtrack && youtrack.problem) warnings.push(youtrack.problem);
  const common = {
    rules: {
      allow: config.permissions?.allow ?? [],
      deny: [...new Set([...(config.permissions?.deny ?? DEFAULT_DENY), ...(policy?.denyCommands ?? [])])],
    },
    checks: config.checks,
    hiddenEnv: [...keyVariables(config), ...(policy?.providers.flatMap((p) => p.apiKeyEnv ?? []) ?? []), ...(policy?.youtrack?.tokenEnv ? [policy.youtrack.tokenEnv] : [])],
    passEnv: config.passEnv,
    formatters: config.formatters,
    youtrack: "access" in youtrack ? youtrack.access : undefined,
    anyFolder: values.dir !== undefined,
    modelAllowed: (provider: string | undefined, model: string) => !isRestricted(config) || modelChoices(config).some((m) => m.value === `${provider}/${model}`),
  };
  const showWarnings = () => warnings.forEach((w) => out(c.yellow(`⚠ ${w}\n`)));

  // ------------------------------------------------------------ one-shot mode
  // "kodo run" without a task (and nothing piped in) just opens the normal session.
  const runPrompt = positionals[0] === "run" ? positionals.slice(1).join(" ") || (await readStdin()) : "";
  if (positionals[0] === "run" && runPrompt.trim()) {
    const prompt = runPrompt;
    if (values.dir === undefined && isPersonalFolder(root)) throw new Error(tr`${root} ist dein persönlicher Ordner, kein Projekt. Erst in den Projektordner wechseln, oder ihn mit -d angeben.`);
    const agent = new Agent(session, { provider, model, effort, effortExplicit, autoApprove: !!values.yolo, ...common });
    if (values.plan) agent.mode = "plan";
    const ac = new AbortController();
    process.on("SIGINT", () => ac.abort());
    if (!session.title) session.title = titleOf(prompt);
    showWarnings();
    const { text, images } = await expandMentions(root, prompt);
    await agent.run(text, ac.signal, { typed: prompt, images });
    await saveSession(session);
    const saved = storage.sessions ? tr` · Sitzung ${session.id}` : "";
    out(c.gray(`\n${[agent.costString(), agent.contextString()].filter(Boolean).join(" · ")}${saved}\n`));
    return;
  }

  // ------------------------------------------------------------ interactive
  const agent = new Agent(session, { provider, model, effort, effortExplicit, autoApprove: !!values.yolo, ...common });
  if (values.plan) agent.mode = "plan";
  const app = new App(agent, root, config);
  const history = await loadHistory();

  if (fullscreen) {
    const tui = new Tui(app, history);
    const started = tui.start();
    showWarnings();
    if (session.messages.length) {
      out(c.gray(tr`Sitzung ${session.id} fortgesetzt: ${session.title}\n`));
      app.replay(session);
    }
    if (setup) tui.begin("/setup");
    await started;
    await app.save();
    if (agent.session.messages.length && storage.sessions) {
      out(c.gray(tr`Sitzung ${agent.session.id} gespeichert · fortsetzen mit: kodo -c\n`));
    }
    process.exit(0);
  }

  showWarnings();
  await classicRepl(app, history);
}

/** Is there any provider to use? Otherwise the setup assistant starts instead of guessing one. */
function isConfigured(config: KodoConfig, flag: string | undefined): boolean {
  const env = process.env;
  return !!(
    flag ||
    config.model ||
    Object.keys(config.provider ?? {}).length ||
    env.ANTHROPIC_API_KEY ||
    env.ANTHROPIC_AUTH_TOKEN ||
    env.OPENAI_API_KEY ||
    env.OPENAI_BASE_URL ||
    existsSync(nodePath.join(os.homedir(), ".config", "anthropic", "credentials"))
  );
}

/** The original line-by-line interface (kodo --classic, or when not in a terminal). */
async function classicRepl(app: App, history: string[]) {
  const agent = app.agent;
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    history,
    historySize: 500,
    removeHistoryDuplicates: true,
  });
  let closed = false;
  rl.on("close", () => (closed = true));
  agent.opts.ask = (q, info) => (info.signal ? rl.question(q, { signal: info.signal }) : rl.question(q));
  app.onExit = () => rl.close();

  // Live "/" and "@" menu under the input line.
  const menu = new InlineMenu(
    rl,
    (line) => app.suggestions(line),
    (key, line) => {
      // Tab on an empty line toggles plan/build, like opencode.
      if (key.name === "tab" && !app.busy && line.trim() === "") {
        app.toggleMode();
        clearLine(process.stdout, 0);
        cursorTo(process.stdout, 0);
        out(c.gray(tr`Modus: `) + modeLabel(agent.mode) + "\n");
        rl.setPrompt(promptFor(agent));
        rl.prompt(true);
        return true;
      }
      return false;
    },
  );
  const menuInstalled = menu.install();
  app.onChange = () => (menu.enabled = !app.busy);

  // Ctrl+C: abort the running turn; on an empty prompt, exit.
  rl.on("SIGINT", () => {
    if (app.busy) app.abort();
    else {
      menu.clear();
      out("\n");
      rl.close();
    }
  });

  banner(`${agent.opts.model} (${agent.provider.label})`, app.root, agent.mode);
  if (!menuInstalled) out(c.gray(tr`(Auswahlmenü in diesem Terminal nicht verfügbar – /help zeigt alle Befehle)\n`));
  if (agent.session.messages.length) out(c.gray(tr`Sitzung ${agent.session.id} fortgesetzt: ${agent.session.title}\n\n`));

  while (!closed) {
    let line: string;
    try {
      line = await rl.question(promptFor(agent));
    } catch {
      break; // stdin closed (Ctrl+D)
    }
    menu.clear();
    await app.handleInput(line);
  }
  await app.save();
}

function promptFor(agent: Agent) {
  return agent.mode === "plan" ? c.yellow("plan › ") : c.magenta("› ");
}

function titleOf(text: string) {
  return text.slice(0, 60).replace(/\s+/g, " ");
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

// "kodo run … | head" closes the output early; that is no error
process.stdout.on("error", (e: NodeJS.ErrnoException) => process.exit(e.code === "EPIPE" ? 0 : 1));

/** A fault in kodo itself: give the terminal back, say what happened and what to do. */
function crashed(e: unknown) {
  // first out of full screen, otherwise the message would vanish with it
  if (process.listeners("exit").includes(Terminal.close)) {
    process.off("exit", Terminal.close);
    Terminal.close();
  }
  const where = (e as Error)?.stack?.split("\n").find((l) => /^\s+at /.test(l) && !l.includes("node:"))?.trim() ?? "";
  process.stderr.write(
    `\n✖ ${tr`kodo ist abgestürzt: ${clean(describeError(e))}`}\n  ${tr`KODO ${VERSION}, Node ${process.versions.node}`} · ${clean(where)}\n` +
      `  ${tr`Deine Dateien sind nicht betroffen. Bitte melde den Fehler mit diesen Zeilen und dem, was du zuletzt getan hast.`}\n`,
  );
  process.exit(1);
}
process.on("uncaughtException", crashed);
process.on("unhandledRejection", crashed);

main().catch((e) => {
  setSink(terminalSink);
  out(errorText(e, activeProvider?.describeError(e)).replace(/^\n/, ""));
  process.exit(1);
});
