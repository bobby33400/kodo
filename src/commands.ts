/**
 * All "/" commands. Each entry of COMMANDS has a name, a description, an
 * optional argument with suggestions, and what it does. Commands and skills
 * from Markdown files are added at runtime (loadCustomCommands).
 *
 * A new command also has to be put into a topic of /help, see topics().
 */
import { LANGUAGES, count, language, setLanguage, tr } from "./i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";
import { askUser, YES, type Agent, type Effort, type Turn } from "./agent.ts";
import { savePrefs, loadPrefs } from "./prefs.ts";
import { THEMES, setTheme, themeName } from "./theme.ts";
import { kodoHome, type KodoConfig } from "./config.ts";
import { resolveProvider, providerNames, modelChoices, isRestricted, CLAUDE_MODELS } from "./providers/resolve.ts";
import { newSession, saveSession, loadSession, storage, storageOffHint, type Session } from "./session.ts";
import { activePolicy } from "./policy.ts";
import { fmtBytes, purposeText, shortEndpoint } from "./dataflow.ts";
import type { Suggestion } from "./menu.ts";
import { c, clearScreen, getSink, modeLabel, out } from "./ui.ts";
import { clean, cleanLine } from "./safety.ts";
import { HANG, lineCount } from "./text.ts";
import { runDoctor } from "./doctor.ts";
import { runSetup } from "./setup.ts";
import { isTicket, ticketName } from "./ticket-id.ts";
import { MAX_HITS, type TicketHit } from "./youtrack.ts";
import { setupYouTrack } from "./youtrack-setup.ts";
import { askedTerminal, toClipboard } from "./external.ts";
import { createSkill, originText, type Skill } from "./skills.ts";
import { commit, commitPrograms, diffText, gitText, isGitRepo, pendingCommit, uncommitted } from "./git.ts";
import { aboutAgent, agentOrigin, agentsAllowed, createAgent, loadAgents } from "./agent/subagent-files.ts";

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface CommandContext {
  agent: Agent;
  root: string;
  config: KodoConfig;
  /** run a prompt through the agent like a typed message */
  runPrompt(text: string, typed?: boolean): Promise<void>;
  /** show kodo as busy (abortable with Ctrl+C) while a command works */
  busy(work: (signal: AbortSignal) => Promise<void>): Promise<void>;
  /** put text into the input box */
  editInput(text: string): void;
  /** apply the new setting of the sidebar; false = this view has none */
  sidebarChanged(): boolean;
  skills: Skill[];
  /** send a skill's instructions together with what the user typed */
  runSkill(skill: Skill, arg: string): Promise<void>;
  /** look for new command files and skills */
  refreshCommands(): Promise<void>;
  /** commands from .kodo/commands/*.md and skills */
  custom: Command[];
  /** answer a side question without keeping it */
  aside(question: string): Promise<void>;
  /** summarize the conversation (abortable with Ctrl+C) */
  compact(): Promise<void>;
  exit(): void;
  /** recently used sessions, kept fresh for completion */
  sessions: Session[];
  refreshSessions(): Promise<void>;
}

export interface Command {
  name: string;
  aliases?: string[];
  /** shown after the name, e.g. "<id>"; omitted = command takes no argument */
  args?: string;
  /** Enter in the menu runs it right away, although it can take an argument */
  direct?: boolean;
  description: string;
  run(ctx: CommandContext, arg: string): Promise<void> | void;
  /** suggestions for the argument */
  complete?(ctx: CommandContext): Suggestion[];
}

const initPrompt = () => tr`Analysiere dieses Projekt und lege im Projektordner eine Datei AGENTS.md an (oder verbessere die vorhandene). Sie ist für Coding-Agents gedacht und soll kurz und konkret enthalten:
- Zweck des Projekts in 1–2 Sätzen
- Aufbau: wichtige Ordner und Dateien
- Befehle für Installation, Build, Tests, Lint und Start (nur solche, die es wirklich gibt)
- Code-Stil und Konventionen, die du im Code siehst
Schau dir dafür zuerst die Projektdateien an (package.json, README, Konfigurationsdateien, einige Quelldateien).`;

/** File names for the user, on one line. */
const names = (paths: string[]) => paths.map(cleanLine).join(", ");

export const COMMANDS: Command[] = [
  {
    name: "help",
    get args() {
      return tr`[thema|befehl]`;
    },
    get description() {
      return tr`Übersicht; mit Thema oder Befehl: Einzelheiten`;
    },
    direct: true,
    complete: () => [...topics().map((t) => ({ value: t.name, hint: t.about })), { value: tr`alles`, hint: tr`alle Befehle und Tasten` }],
    run: printHelp,
  },
  {
    name: "help-all",
    get description() {
      return tr`alle Befehle und Tasten mit Beschreibung`;
    },
    run: (ctx) => printHelp(ctx, tr`alles`),
  },
  {
    name: "clear",
    aliases: ["new"],
    get description() {
      return tr`Verlauf und Bildschirm leeren, neue Sitzung beginnen`;
    },
    async run(ctx) {
      await saveSession(ctx.agent.session);
      ctx.agent.session = newSession(ctx.root, ctx.agent.opts.model);
      ctx.agent.reset();
      await ctx.refreshSessions();
      // the full-screen view goes back to its start screen; nothing more to say there
      if (!clearScreen()) out(c.gray(tr`Neue Sitzung gestartet.\n`));
    },
  },
  {
    name: "sessions",
    get description() {
      return tr`gespeicherte Sitzungen dieses Ordners anzeigen`;
    },
    async run(ctx) {
      if (!storage.sessions) return void out(c.gray(storageOffHint() + "\n"));
      await ctx.refreshSessions();
      if (!ctx.sessions.length) return void out(c.gray(tr`Keine gespeicherten Sitzungen für diesen Ordner.\n`));
      for (const s of ctx.sessions.slice(0, 20)) {
        out(`${c.cyan(s.id)}  ${c.gray(s.updatedAt.slice(0, 16).replace("T", " "))}  ${s.title}\n`);
      }
      out(c.gray(tr`Laden mit /load <id>\n`));
    },
  },
  {
    name: "load",
    args: "<id>",
    get description() {
      return tr`gespeicherte Sitzung fortsetzen`;
    },
    complete: (ctx) =>
      ctx.sessions.slice(0, 30).map((s) => ({ value: s.id, hint: `${s.updatedAt.slice(5, 16).replace("T", " ")}  ${s.title}` })),
    async run(ctx, arg) {
      if (!storage.sessions) return void out(c.gray(storageOffHint() + "\n"));
      if (!arg) return void out(c.red(tr`Welche Sitzung? /load <id> – Liste mit /sessions\n`));
      let loaded: Session;
      try {
        loaded = await loadSession(arg);
      } catch {
        return void out(c.red(tr`Sitzung ${arg} nicht gefunden.\n`));
      }
      await saveSession(ctx.agent.session);
      ctx.agent.session = newSession(ctx.root, ctx.agent.opts.model);
      ctx.agent.reset();
      ctx.agent.session = loaded;
      out(c.gray(tr`Sitzung ${arg} geladen: ${loaded.title}\n`));
    },
  },
  {
    name: "plan",
    get description() {
      return tr`Plan-Modus: nur lesen und planen (Tab wechselt)`;
    },
    run: (ctx) => setMode(ctx, "plan"),
  },
  {
    name: "build",
    get description() {
      return tr`Build-Modus: Dateien ändern und Befehle ausführen`;
    },
    run: (ctx) => setMode(ctx, "build"),
  },
  {
    name: "go",
    get description() {
      return tr`den Plan umsetzen (wechselt in den Build-Modus)`;
    },
    run(ctx) {
      if (ctx.agent.mode !== "plan" || !ctx.agent.messages.length) return void out(c.gray(tr`/go setzt einen Plan um: erst mit Tab in den Plan-Modus wechseln und planen lassen.\n`));
      ctx.agent.mode = "build";
      return ctx.runPrompt(tr`Setze den Plan jetzt um.`);
    },
  },
  {
    name: "rewind",
    aliases: ["edit"],
    get description() {
      return tr`zu einer früheren Nachricht zurück und sie ändern (auch: Esc Esc)`;
    },
    run: runRewind,
  },
  {
    name: "btw",
    get args() {
      return tr`<frage>`;
    },
    get description() {
      return tr`Zwischenfrage, die nicht in der Unterhaltung landet (auch während kodo arbeitet)`;
    },
    run: (ctx, arg) => (arg ? ctx.aside(arg) : void out(c.gray(tr`Beispiel: /btw Warum ist der Test vorhin fehlgeschlagen?\n`))),
  },
  {
    name: "setup",
    get description() {
      return tr`Anbieter, API-Key und Modell einrichten`;
    },
    run: async (ctx) => void (await runSetup(ctx.agent, ctx.root, ctx.config)),
  },
  {
    name: "doctor",
    get description() {
      return tr`prüfen, ob alles funktioniert: Server, Key, Modell, Git`;
    },
    run: (ctx) => ctx.busy(async (signal) => void (await runDoctor(ctx.agent, ctx.config, ctx.root, signal))),
  },
  {
    name: "model",
    get args() {
      return tr`<modell>`;
    },
    get description() {
      return tr`Modell wechseln (auch anbieter/modell)`;
    },
    complete: (ctx) => modelChoices(ctx.config),
    run(ctx, arg) {
      if (arg) {
        if (isRestricted(ctx.config)) {
          // only models from the config file; a bare name is resolved to its provider
          switchProvider(ctx, () => resolveProvider(undefined, arg, ctx.config));
        } else if (arg.includes("/") && ["anthropic", "openai"].includes(arg.split("/")[0]!)) {
          switchProvider(ctx, () => resolveProvider(undefined, arg, ctx.config));
        } else if (CLAUDE_MODELS.includes(arg) && ctx.agent.provider.name !== "anthropic") {
          // picking a Claude model from the list also switches to Claude
          switchProvider(ctx, () => resolveProvider("anthropic", arg, ctx.config));
        } else {
          ctx.agent.opts.model = ctx.agent.session.model = arg;
        }
      }
      out(c.gray(tr`Anbieter: ${ctx.agent.provider.label} · Modell: ${ctx.agent.opts.model}\n`));
    },
  },
  {
    name: "provider",
    args: "<name>",
    get description() {
      return tr`Anbieter wechseln`;
    },
    complete: (ctx) =>
      providerNames(ctx.config).map((n) => ({ value: n, hint: ctx.config.provider?.[n]?.name ?? "" })),
    run(ctx, arg) {
      if (arg) switchProvider(ctx, () => resolveProvider(arg, undefined, ctx.config));
      else out(c.gray(tr`Verfügbar: ${providerNames(ctx.config).join(", ")}\n`));
      out(c.gray(tr`Anbieter: ${ctx.agent.provider.label} · Modell: ${ctx.agent.opts.model}\n`));
    },
  },
  {
    name: "effort",
    get args() {
      return tr`<stufe>`;
    },
    get description() {
      return tr`Denktiefe ändern (low … max)`;
    },
    complete: () =>
      EFFORTS.map((e) => ({
        value: e,
        hint: { low: tr`schnell, günstig`, medium: tr`ausgewogen`, high: tr`Standard bei Claude`, xhigh: tr`gründlicher`, max: tr`maximal, langsam` }[e],
      })),
    run(ctx, arg) {
      if (arg && !EFFORTS.includes(arg as Effort)) return void out(c.red(tr`Erlaubt: ${EFFORTS.join(", ")}\n`));
      if (arg) {
        ctx.agent.opts.effort = arg as Effort;
        ctx.agent.opts.effortExplicit = true;
      }
      out(c.gray(tr`Effort: ${ctx.agent.opts.effort}\n`));
    },
  },
  {
    name: "compact",
    get description() {
      return tr`Verlauf zusammenfassen, um Kontext freizumachen`;
    },
    run: (ctx) => ctx.compact(),
  },
  {
    name: "undo",
    args: "[force]",
    get description() {
      return tr`Dateiänderungen der letzten Antwort rückgängig machen`;
    },
    async run(ctx, arg) {
      if (!ctx.agent.undoAvailable) return void out(c.gray(tr`Nichts rückgängig zu machen.\n`));
      const { restored, conflicts } = await ctx.agent.undo(arg === "force");
      if (restored.length) out(c.green(tr`↶ Wiederhergestellt: ${names(restored)}\n`));
      if (conflicts.length) {
        out(c.yellow(tr`⚠ Nicht angetastet, weil danach noch geändert: ${names(conflicts)}\n`));
        out(c.gray(tr`  /undo force stellt auch diese Dateien wieder her – spätere Änderungen darin gehen dann verloren.\n`));
      }
      if (!(await isGitRepo(ctx.root))) out(c.gray(tr`Hinweis: Änderungen durch Shell-Befehle lassen sich nur in Git-Projekten zurücknehmen.\n`));
    },
  },
  {
    name: "redo",
    get description() {
      return tr`das letzte /undo wieder rückgängig machen`;
    },
    async run(ctx) {
      if (!ctx.agent.redoAvailable) return void out(c.gray(tr`Es gibt kein /undo, das sich zurücknehmen lässt.\n`));
      const { restored, conflicts } = await ctx.agent.redo();
      if (restored.length) out(c.green(tr`↷ Änderungen wieder da: ${names(restored)}\n`));
      if (conflicts.length) out(c.yellow(tr`⚠ Nicht angetastet, weil danach noch geändert: ${names(conflicts)}\n`));
    },
  },
  {
    name: "diff",
    get description() {
      return tr`alle noch nicht committeten Änderungen anzeigen (Git)`;
    },
    async run(ctx) {
      if (!(await isGitRepo(ctx.root))) return void out(c.gray(tr`Kein Git-Projekt.\n`));
      const { staged, rest, skipped } = await uncommitted(ctx.root);
      if (!staged && !rest && !skipped.length) return void out(c.gray(tr`Keine Änderungen.\n`));
      if (staged) out(`\n${c.bold(tr`Vorgemerkt (staged)`)}\n${colorDiff(staged)}`);
      if (rest) out(`\n${c.bold(staged ? tr`Nicht vorgemerkt` : tr`Änderungen`)}\n${colorDiff(rest)}`);
      if (skipped.length) out(c.yellow(tr`Nicht gezeigt (mögliche Zugangsdaten): ${skipped.join(", ")}\n`));
    },
  },
  {
    name: "commit",
    get args() {
      return tr`[nachricht]`;
    },
    get description() {
      return tr`Änderungen committen; ohne Text schreibt das Modell die Nachricht`;
    },
    run: (ctx, arg) => ctx.busy((signal) => runCommit(ctx, arg, signal)),
  },
  {
    name: "check",
    get args() {
      return tr`[befehl|off]`;
    },
    get description() {
      return tr`Prüfung nach Dateiänderungen festlegen, z. B. npm test`;
    },
    run(ctx, arg) {
      if (arg) ctx.agent.opts.checks = arg === "off" ? [] : [arg];
      const checks = ctx.agent.opts.checks ?? [];
      out(c.gray(checks.length ? tr`Nach Dateiänderungen läuft: ${clean(checks.join(" · "))}\n` : tr`Keine automatische Prüfung. Beispiel: /check npm test\n`));
    },
  },
  {
    name: "format",
    args: "[on|off]",
    get description() {
      return tr`geänderte Dateien mit dem Formatierer des Projekts formatieren (Prettier, Ruff …)`;
    },
    complete: () => [{ value: "on" }, { value: "off" }],
    run(ctx, arg) {
      if (arg === "on" || arg === "off") savePrefs({ format: arg === "on" });
      const own = Object.keys(ctx.agent.opts.formatters ?? {});
      const state = loadPrefs().format;
      if (state === true) out(c.gray(tr`Formatierer: an. Unterstützt werden Biome, Prettier, Ruff, Black, gofmt, rustfmt und clang-format, wenn das Projekt sie nutzt.\n`));
      else out(c.gray(state === undefined && own.length ? tr`Formatierer: nur deine eigenen.\n` : tr`Formatierer: aus. Einschalten mit /format on\n`));
      if (own.length && state !== false) out(c.gray(tr`Eigene: ${clean(own.join(", "))}\n`));
    },
  },
  {
    name: "skills",
    args: "[new <name>]",
    get description() {
      return tr`Skills anzeigen oder anlegen (Anleitungen, die KODO bei Bedarf lädt)`;
    },
    complete: () => [
      { value: "new", hint: tr`neuen Skill im Projekt anlegen: new <name>`, submit: false },
      { value: "claude on", hint: tr`auch Skills von Claude Code laden` },
      { value: "claude off", hint: tr`Skills von Claude Code nicht laden` },
    ],
    run: runSkills,
  },
  {
    name: "agents",
    args: "[new|on|off]",
    get description() {
      return tr`Sub-Agenten anzeigen oder anlegen (Helfer, die suchen und prüfen, aber nichts ändern)`;
    },
    complete: () => (agentsAllowed() ? [{ value: "new", hint: tr`neuen Agenten im Projekt anlegen: new <name>` }, { value: "on" }, { value: "off", hint: tr`keine Sub-Agenten einsetzen` }] : []),
    run: runAgents,
  },
  {
    name: "youtrack",
    aliases: ["tickets"],
    get args() {
      return tr`[ticket|suche]`;
    },
    get description() {
      return tr`Tickets aus YouTrack auswählen, suchen, einrichten`;
    },
    direct: true,
    complete: (ctx) => [
      { value: "setup", hint: ctx.agent.opts.youtrack ? tr`Adresse oder Token ändern` : tr`Adresse und Token eintragen` },
      ...(ctx.agent.opts.youtrack ? [{ value: ctx.agent.canReadTickets ? "off" : "on", hint: ctx.agent.canReadTickets ? tr`keine Tickets mehr lesen` : tr`Tickets wieder lesen` }] : []),
    ],
    run: runYouTrack,
  },
  {
    name: "init",
    get description() {
      return tr`AGENTS.md für dieses Projekt anlegen lassen`;
    },
    run: (ctx) => ctx.runPrompt(initPrompt()),
  },
  {
    name: "copy",
    args: "[code]",
    get description() {
      return tr`letzte Antwort oder einen Code-Block daraus kopieren`;
    },
    complete: (ctx) => {
      const blocks = codeBlocks(ctx.agent.lastAnswer()).map((b, i) => ({ value: `code ${i + 1}`, hint: `${b.lang ? `${b.lang}: ` : ""}${b.text.split("\n")[0]!.trim().slice(0, 50)}` }));
      // first, so that Enter after "/copy code" does not pick block 1
      return blocks.length ? [{ value: "code", hint: tr`der letzte Code-Block` }, ...blocks] : [];
    },
    async run(ctx, arg) {
      let text = ctx.agent.lastAnswer();
      if (!text) return void out(c.gray(tr`Noch keine Antwort zum Kopieren.\n`));
      const m = arg.match(/^code\s*(\d*)$/);
      if (arg && !m) return void out(c.red("/copy · /copy code · /copy code 2\n"));
      if (m) {
        const blocks = codeBlocks(text);
        // without a number the last one: usually the finished version
        const b = blocks[m[1] ? Number(m[1]) - 1 : blocks.length - 1];
        if (!b) return void out(c.gray(blocks.length ? tr`Die Antwort hat nur ${count(blocks.length, tr`Code-Block`, tr`Code-Blöcke`)}.\n` : tr`Die letzte Antwort enthält keinen Code-Block.\n`));
        text = b.text;
      }
      const how = await toClipboard(text);
      if (how === "failed") return void out(c.red(tr`Zwischenablage nicht verfügbar` + "\n"));
      out(c.green(tr`✓ Kopiert (${count(lineCount(text), tr`Zeile`, tr`Zeilen`)}).`) + (how === "asked" ? c.gray(` ${askedTerminal()}`) : "") + "\n");
    },
  },
  {
    name: "export",
    get args() {
      return tr`[datei]`;
    },
    get description() {
      return tr`Unterhaltung als Markdown-Datei speichern`;
    },
    async run(ctx, arg) {
      const file = arg || `kodo-${ctx.agent.session.id}.md`;
      const target = nodePath.resolve(ctx.root, file);
      await fs.writeFile(target, toMarkdown(ctx.agent.session), "utf8");
      out(c.green(tr`✓ Gespeichert: ${nodePath.relative(ctx.root, target)}\n`));
    },
  },
  {
    name: "yolo",
    args: "[on|off]",
    direct: true,
    get description() {
      return tr`Rückfragen vor Änderungen an/aus schalten`;
    },
    complete: () => [
      { value: "on", hint: tr`alles ohne Rückfrage ausführen` },
      { value: "off", hint: tr`wieder bei allem nachfragen, auch wo du „Immer“ gewählt hast` },
    ],
    run(ctx, arg) {
      const { opts, approvals } = ctx.agent;
      if (arg && arg !== "on" && arg !== "off") return void out(c.red("/yolo on · /yolo off\n"));
      opts.autoApprove = arg ? arg === "on" : !opts.autoApprove;
      if (opts.autoApprove) return void out(c.yellow(tr`⚠ Alle Tool-Aufrufe werden jetzt ohne Rückfrage ausgeführt.\n`));
      // "ask again" means all of it, also what was allowed with "always" in this session
      const allowed = approvals.granted;
      approvals.forget();
      out(c.green(tr`Rückfragen vor Änderungen sind wieder an.\n`));
      if (allowed.length) out(c.gray(tr`Zurückgenommen: ${clean(allowed.join(", "))}\n`));
    },
  },
  {
    name: "theme",
    args: "<name>",
    get description() {
      return tr`Farbschema wechseln (auto folgt dem Terminal)`;
    },
    complete: () => THEMES.map((t) => ({ value: t.name, hint: { auto: tr`folgt dem Terminal`, dark: tr`dunkel`, light: tr`hell`, ocean: tr`Blau`, forest: tr`Grün`, mono: tr`ohne Farben` }[t.name] })),
    run(_ctx, arg) {
      if (arg && !setTheme(arg)) return void out(c.red(tr`Verfügbar: ${THEMES.map((t) => t.name).join(", ")}\n`));
      if (arg) savePrefs({ theme: arg });
      out(c.gray(tr`Farbschema: ${themeName()}\n`));
    },
  },
  {
    name: "language",
    aliases: ["sprache"],
    args: "<de|en>",
    get description() {
      return tr`Sprache der Oberfläche wechseln (Deutsch, English)`;
    },
    complete: () => Object.entries(LANGUAGES).map(([value, hint]) => ({ value, hint })),
    run(_ctx, arg) {
      if (arg && !setLanguage(arg)) return void out(c.red(tr`Verfügbar: ${Object.keys(LANGUAGES).join(", ")}\n`));
      if (arg) savePrefs({ language: arg });
      out(c.gray(tr`Sprache: ${LANGUAGES[language()]}\n`));
    },
  },
  {
    name: "sidebar",
    aliases: ["seitenleiste"],
    args: "[auto|on|off]",
    get description() {
      return tr`Seitenleiste mit Schritten und geänderten Dateien (auch: Strg+B)`;
    },
    complete: () => [
      { value: "auto", hint: tr`in breiten Fenstern, sonst sobald ein Auftrag läuft` },
      { value: "on", hint: tr`immer, wenn das Fenster breit genug ist` },
      { value: "off", hint: tr`nie; Schritte stehen dann über dem Eingabefeld` },
    ],
    run(ctx, arg) {
      if (arg && !["auto", "on", "off"].includes(arg)) return void out(c.red("/sidebar auto · /sidebar on · /sidebar off\n"));
      if (arg) savePrefs({ sidebar: arg as "auto" | "on" | "off" });
      const there = ctx.sidebarChanged();
      const setting = { auto: tr`automatisch`, on: tr`an`, off: tr`aus` }[loadPrefs().sidebar ?? "auto"];
      out(c.gray(tr`Seitenleiste: ${setting}\n`));
      if (!there) out(c.gray(tr`Es gibt sie nur in der Vollbild-Ansicht.\n`));
    },
  },
  {
    name: "notify",
    args: "[on|off]",
    get description() {
      return tr`Signal, wenn kodo fertig ist oder eine Freigabe braucht`;
    },
    complete: () => [{ value: "on" }, { value: "off" }],
    run(_ctx, arg) {
      if (arg === "on" || arg === "off") savePrefs({ notify: arg === "on" });
      out(c.gray(tr`Signal: ${loadPrefs().notify === false ? tr`aus` : tr`an, wenn das Fenster im Hintergrund ist`}\n`));
    },
  },
  {
    get name() {
      return language() === "en" ? "dataflow" : "datenfluss";
    },
    aliases: ["datenfluss", "dataflow"],
    get description() {
      return tr`zeigen, welche Daten an welchen Dienst gingen`;
    },
    run(ctx) {
      const flows = ctx.agent.flows;
      if (!flows.length) return void out(c.gray(tr`Noch keine Anfrage gesendet.\n`));
      out(`\n${c.bold(tr`Datenfluss dieser Sitzung`)} ${c.gray(tr`(nur im Arbeitsspeicher, wird nirgends gespeichert)`)}\n`);
      flows.forEach((f, n) => {
        const time = f.time.toTimeString().slice(0, 8);
        out(`\n${c.gray(`#${n + 1} ${time}`)}  ${c.bold(purposeText(f))} → ${f.target} ${c.gray(`(${shortEndpoint(f.endpoint)})`)}${f.model ? ` · ${f.model}` : ""}${f.delivered ? "" : c.yellow(tr`  nicht zugestellt`)}\n`);
        for (const i of f.items) out(`    ${c.gray("•")} ${i.label} ${c.gray(fmtBytes(i.bytes))}\n`);
        if (f.purpose === "YouTrack") return; // no conversation goes along
        if (!f.items.length) out(c.gray(tr`    (nichts Neues – nur der bisherige Verlauf)\n`));
        out(c.gray(tr`    gesamt gesendet: ${fmtBytes(f.totalBytes)} (bei jeder Anfrage geht der ganze bisherige Verlauf mit)\n`));
      });
      out(c.gray(tr`\nOb der Anbieter Daten speichert oder zum Training nutzt, regeln seine Bedingungen – nicht kodo.\n`));
    },
  },
  {
    get name() {
      return language() === "en" ? "policy" : "richtlinie";
    },
    aliases: ["richtlinie", "policy"],
    get description() {
      return tr`Admin-Freigabeliste und Speicher-Einstellungen anzeigen`;
    },
    run(ctx) {
      const p = activePolicy();
      out("\n");
      if (!p) {
        out(`${c.bold(tr`Keine Admin-Richtlinie aktiv.`)} ${c.gray(tr`Anbieter kommen aus ~/.kodo/config.json.`)}\n`);
      } else {
        out(`${c.bold(tr`Admin-Richtlinie aktiv`)} ${c.gray(p.source)}${p.system ? "" : c.yellow(tr`  (Testdatei, nicht systemweit geschützt)`)}\n`);
        for (const pp of p.providers) {
          out(tr`  ${c.cyan(pp.name)} ${c.gray(`(${pp.id}, ${pp.type})`)}\n    Endpunkt: ${pp.baseURL}\n    Modelle:  ${pp.models.join(", ")}\n`);
        }
        const { youtrack: y } = p;
        out(y ? `  ${c.cyan("YouTrack")} ${c.gray(tr`(nur lesen)`)}\n${tr`    Adresse:  ${y.url}`}\n${tr`    Projekte: ${y.projects?.join(", ") ?? tr`alle, die der Nutzer sehen darf`}`}\n` : c.gray(tr`  YouTrack ist nicht freigegeben.\n`));
        out(c.gray(p.allowAgents ? tr`  Sub-Agenten darf jeder für sich einschalten.\n` : tr`  Sub-Agenten sind nicht freigegeben.\n`));
        out(c.gray(tr`  Jede Anfrage wird vor dem Senden gegen diese Liste geprüft; andere Adressen blockiert kodo.\n`));
      }
      out(`\n${c.bold(tr`Aktuelles Ziel`)}  ${ctx.agent.provider.label} · ${ctx.agent.provider.endpoint} · ${ctx.agent.opts.model}\n`);
      if (ctx.agent.canReadTickets) out(`${c.bold(tr`Liest auch`)}      YouTrack · ${ctx.agent.opts.youtrack!.url}\n`);
      out(
        tr`${c.bold(tr`Befehlsregeln`)}  ohne Rückfrage: ${clean([...new Set([...(ctx.agent.opts.rules?.allow ?? []), ...ctx.agent.approvals.rules])].join(", ") || tr`keine`)} · gesperrt: ${clean(ctx.agent.opts.rules?.deny.join(", ") || tr`keine`)}\n${c.bold(tr`Speicherung`)}    Sitzungen: ${storage.sessions ? c.yellow(tr`an`) : c.green(tr`aus`)} · Eingabeverlauf: ${storage.history ? c.yellow(tr`an`) : c.green(tr`aus`)} · Telemetrie: ${c.green(tr`keine`)}\n`,
      );
    },
  },
  {
    name: "cost",
    get description() {
      return tr`Token-Verbrauch, Kosten und Kontext-Auslastung`;
    },
    run(ctx) {
      out(c.gray(ctx.agent.costString() + "\n"));
      const ctxStr = ctx.agent.contextString();
      const limit = ctx.agent.contextLimit;
      out(c.gray((ctxStr || tr`Kontext: noch nicht gemessen`) + (limit ? "" : tr` (Größe des Kontextfensters unbekannt – in der Konfiguration unter limit.context angeben)`) + "\n"));
    },
  },
  {
    name: "exit",
    aliases: ["quit"],
    get description() {
      return tr`kodo beenden`;
    },
    run: (ctx) => ctx.exit(),
  },
];

export function findCommand(name: string, custom: Command[] = []): Command | undefined {
  return [...COMMANDS, ...custom].find((c) => c.name === name || c.aliases?.includes(name));
}

/**
 * Commands from Markdown files: ~/.kodo/commands/review.md and
 * <project>/.kodo/commands/review.md become /review (project wins). The text is
 * sent as a message; $ARGUMENTS is replaced by what follows the command.
 */
export async function loadCustomCommands(root: string, skills: Skill[] = []): Promise<Command[]> {
  const found = new Map<string, Command>();
  for (const [dir, where] of [[nodePath.join(kodoHome(), "commands"), tr`eigener Befehl`], [nodePath.join(root, ".kodo", "commands"), tr`Projekt-Befehl`]] as const) {
    for (const file of (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith(".md")).sort()) {
      const name = file.slice(0, -3).toLowerCase();
      if (!/^[a-z0-9][\w-]*$/.test(name) || findCommand(name)) continue; // built-in commands cannot be replaced
      const text = await fs.readFile(nodePath.join(dir, file), "utf8").catch(() => "");
      const front = text.match(/^---\n([\s\S]*?)\n---\n?/);
      const body = (front ? text.slice(front[0].length) : text).trim();
      if (!body) continue;
      const about = front?.[1]!.match(/^description:\s*(.+)$/m)?.[1]!.trim().replace(/^["']|["']$/g, "");
      found.set(name, {
        name,
        args: body.includes("$ARGUMENTS") ? "[text]" : undefined,
        description: clean(about ?? body.split("\n")[0]!.replace(/^#+\s*/, "").slice(0, 60)) + ` (${where})`,
        run: (ctx, arg) => ctx.runPrompt(body.includes("$ARGUMENTS") ? body.replaceAll("$ARGUMENTS", () => arg) : arg ? `${body}\n\n${arg}` : body, false),
      });
    }
  }
  for (const s of skills) {
    if (!s.forUser || found.has(s.name) || findCommand(s.name)) continue;
    found.set(s.name, { name: s.name, args: "[text]", description: `${s.description} (Skill, ${originText(s)})`, run: (ctx, arg) => ctx.runSkill(s, arg) });
  }
  return [...found.values()];
}

/** Fenced code blocks of an answer. */
export function codeBlocks(text: string): { lang: string; text: string }[] {
  return [...text.matchAll(/^([ \t]*)(`{3,9}|~{3,9})([^\n`]*)\n([\s\S]*?)^[ \t]*\2[ \t]*$/gm)].map((m) => ({
    lang: m[3]!.trim().split(/\s/)[0] ?? "",
    text: m[4]!.replace(/\n$/, "").split("\n").map((l) => (l.startsWith(m[1]!) ? l.slice(m[1]!.length) : l)).join("\n"),
  }));
}

/** /rewind: choose an earlier message, optionally undo files, and put its text into the input box. */
async function runRewind(ctx: CommandContext) {
  const { agent } = ctx;
  if (!agent.opts.ask) return;
  const turns = [...agent.turns].reverse();
  if (!turns.length) return void out(c.gray(tr`Noch keine Nachricht, zu der du zurück könntest.\n`));
  const line = (t: Turn) => clean(t.text).replace(/\s+/g, " ").slice(0, 200) + (agent.changedSince(t) ? tr`  (danach Dateien geändert)` : "");
  const pick = async (label: string, options: string[]) => {
    const list = options.map((text, i) => ({ key: String(i + 1), text }));
    const answer = await askUser(agent.opts.ask!, { label, options: list, other: tr`Esc bricht ab`, kind: "input" }).catch(() => "");
    return Number(answer.trim()) - 1;
  };
  const turn = turns[await pick(tr`Zu welcher Nachricht zurück?`, turns.map(line))];
  if (!turn) return void out(c.gray(tr`Nichts geändert.\n`));
  let files = false;
  if (agent.changedSince(turn)) {
    const how = await pick(tr`Was zurücksetzen?`, [tr`Nur die Unterhaltung, Dateien bleiben`, tr`Unterhaltung und Dateiänderungen seitdem`]);
    if (how !== 0 && how !== 1) return void out(c.gray(tr`Nichts geändert.\n`));
    files = how === 1;
  }
  const { restored, conflicts } = await agent.rewind(turn, files);
  if (turn.mark !== undefined) getSink().cut?.(turn.mark);
  if (restored.length) out(c.green(tr`↶ Wiederhergestellt: ${names(restored)}\n`));
  if (conflicts.length) out(c.yellow(tr`⚠ Nicht angetastet, weil danach noch geändert: ${names(conflicts)}\n`));
  ctx.editInput(turn.text);
}

/** What /youtrack shows without a search. The words work in every language of YouTrack. */
const MY_TICKETS = "for: me #Unresolved sort by: updated desc";

/** /youtrack: set up, turn on and off, sum up one ticket, or choose from a list. */
async function runYouTrack(ctx: CommandContext, arg: string) {
  const { agent } = ctx;
  if ((arg === "on" || arg === "off") && agent.opts.youtrack) {
    savePrefs({ youtrack: arg === "on" });
    agent.refreshInstructions();
    return void out(c.gray(arg === "on" ? tr`kodo kann wieder Tickets lesen.\n` : tr`kodo liest keine Tickets mehr. Wieder einschalten mit /youtrack on\n`));
  }
  if (arg === "setup" || !agent.opts.youtrack) return void (await setupYouTrack(agent, ctx.root, ctx.config));
  const youtrack = agent.youtrack();
  if (!youtrack) return void out(c.gray(tr`YouTrack ist ausgeschaltet. Einschalten mit /youtrack on\n`));

  if (isTicket(arg)) {
    return ctx.runPrompt(tr`Lies ${ticketName(arg)} aus YouTrack mit allen Kommentaren. Sag kurz, worum es geht, was besprochen und entschieden wurde und was noch zu tun ist. Ändere noch nichts.`);
  }
  let found: TicketHit[] | undefined;
  await ctx.busy(async (signal) => void (found = await youtrack.search(arg || MY_TICKETS, signal)));
  if (!found) return; // stopped
  const hits: TicketHit[] = found;
  if (!hits.length) return void out(c.gray(arg ? tr`Keine Tickets gefunden.\n` : tr`Keine offenen Tickets, die dir zugewiesen sind. Suchen: /youtrack <text>\n`));
  if (!agent.opts.ask) return;
  // only shown here; nothing of it goes to the model
  const width = Math.max(...hits.map((h) => h.id.length));
  const options = hits.slice(0, MAX_HITS).map((h) => ({ key: h.id, text: `${h.id.padEnd(width)}  ${h.title}${h.fields.length ? `  · ${h.fields.join(" · ")}` : ""}` }));
  const answer = await askUser(agent.opts.ask, { label: arg ? tr`Welches Ticket?` : tr`Deine offenen Tickets`, options, other: tr`tippen zum Filtern, Esc bricht ab`, filter: true, kind: "input" }).catch(() => "");
  const chosen = hits.find((h) => h.id === answer.trim());
  if (chosen) ctx.editInput(`${chosen.id} `);
}

/** /agents: list, create, turn on and off. */
async function runAgents(ctx: CommandContext, arg: string) {
  if (!agentsAllowed()) return void out(c.yellow(tr`Sub-Agenten sind durch die Admin-Richtlinie abgeschaltet.` + "\n"));
  const [what, name] = arg.split(/\s+/);
  if (what === "on" || what === "off") {
    savePrefs({ agents: what === "on" });
    ctx.agent.refreshInstructions();
  } else if (what === "new") {
    if (!name || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name)) return void out(c.red(tr`Name fehlt oder ist ungültig. Erlaubt sind Kleinbuchstaben, Ziffern und Bindestriche, z. B. /agents new security\n`));
    try {
      out(c.green(tr`✓ Angelegt: ${await createAgent(ctx.root, name)}\n`));
      out(c.gray(tr`Trag dort Beschreibung und Anleitung ein. Mit "model: …" im Kopf nutzt er ein anderes Modell desselben Anbieters.\n`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      out(c.red(tr`Den Agenten "${name}" gibt es schon.\n`));
    }
    if (loadPrefs().agents !== true) out(c.gray(tr`Sub-Agenten: aus. Einschalten mit /agents on\n`));
    return ctx.agent.refreshInstructions();
  } else if (what) return void out(c.red("/agents · /agents new <name> · /agents on|off\n"));
  if (loadPrefs().agents !== true) return void out(c.gray(tr`Sub-Agenten: aus. Einschalten mit /agents on\n`));
  // files may have changed since the last message
  ctx.agent.refreshInstructions();
  out("\n");
  for (const a of await loadAgents(ctx.root)) out(`${c.cyan(a.name)}  ${c.gray(`${agentOrigin(a)}${a.model ? ` · ${clean(a.model)}` : ""}`)}\n  ${aboutAgent(a)}\n`);
  out(c.gray(tr`\nkodo setzt sie bei Bedarf selbst ein, oder du sagst es, z. B. "Lass review meine Änderungen prüfen". Sie lesen nur und kosten eigene Tokens.\n`));
}

/** /skills: list, create, and whether skills of Claude Code are loaded. */
async function runSkills(ctx: CommandContext, arg: string) {
  const [what, value] = arg.split(/\s+/);
  if (what === "claude" && (value === "on" || value === "off")) {
    savePrefs({ claudeSkills: value === "on" });
    ctx.agent.refreshInstructions();
    out(c.gray(value === "on" ? tr`Skills aus ~/.claude/skills und .claude/skills werden jetzt mit geladen. Namen und Beschreibungen gehen ab der nächsten Nachricht an ${ctx.agent.provider.label}.\n` : tr`Claude-Skills werden nicht mehr geladen.\n`));
  } else if (what === "new") {
    if (!value || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) return void out(c.red(tr`Name fehlt oder ist ungültig. Erlaubt sind Kleinbuchstaben, Ziffern und Bindestriche, z. B. /skills new release\n`));
    try {
      out(c.green(tr`✓ Angelegt: ${await createSkill(ctx.root, value)}\n`));
      out(c.gray(tr`Trag dort Beschreibung und Schritte ein. KODO erkennt an der Beschreibung, wann der Skill passt.\n`));
      ctx.agent.refreshInstructions();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      out(c.red(tr`Den Skill "${value}" gibt es schon.\n`));
    }
    return ctx.refreshCommands();
  } else if (what) return void out(c.red("/skills · /skills new <name> · /skills claude on|off\n"));
  await ctx.refreshCommands();
  if (!ctx.skills.length) return void out(c.gray(tr`Noch keine Skills. Mit /skills new <name> legst du einen im Projekt an.\n`));
  out("\n");
  for (const s of ctx.skills) {
    const limits = !s.forModel ? tr`nur mit /${s.name}` : !s.forUser ? tr`nur automatisch` : "";
    out(`${c.cyan(s.name)}  ${c.gray(`${originText(s)}${limits ? ` · ${limits}` : ""}`)}\n  ${s.description}\n`);
  }
  out(c.gray(tr`\nKODO lädt passende Skills selbst; mit /name startest du einen direkt.\n`));
}

const commitPrompt = () => tr`Schreibe eine Commit-Nachricht für den folgenden Diff. Erste Zeile höchstens 72 Zeichen, im Imperativ, ohne Punkt am Ende. Danach nur wenn nötig eine Leerzeile und kurze Stichpunkte zum Warum. Richte dich in Sprache und Stil nach den letzten Commits. Antworte nur mit der Nachricht, ohne Anführungszeichen oder Code-Block.`;

/** /commit: show what will be committed, let the model write the message if there is none, ask, commit. */
async function runCommit(ctx: CommandContext, arg: string, signal: AbortSignal) {
  if (!(await isGitRepo(ctx.root))) return void out(c.gray(tr`Kein Git-Projekt.\n`));
  const p = await pendingCommit(ctx.root);
  if (p.outside) return void out(c.yellow(tr`${count(p.outside, tr`vorgemerkte Datei liegt`, tr`vorgemerkte Dateien liegen`)} außerhalb dieses Projektordners. Bitte im Hauptordner des Repositorys committen.\n`));
  if (p.skipped.length) out(c.yellow(tr`Nicht dabei (mögliche Zugangsdaten): ${p.skipped.join(", ")}\n`));
  if (!p.files.length) return void out(c.gray(tr`Nichts zu committen.\n`));
  const programs = await commitPrograms(ctx.root);
  if (programs.filters.length) {
    return void out(c.yellow(tr`⚠ Dieser Ordner bringt eigene Git-Filter mit (${clean(programs.filters.join(", "))}). Das sind Programme, die kodo nicht ausführt. Wenn du dem Ordner vertraust, committe selbst mit git.\n`));
  }
  let message = arg;
  if (!message) {
    const diff = await diffText(ctx.root, p);
    const log = await gitText(ctx.root, ["log", "-5", "--format=%s"]).catch(() => "");
    const cut = diff.length > 60_000 ? diff.slice(0, 60_000) + tr`\n[… Diff gekürzt]` : diff;
    message = await ctx.agent.draft(tr`${commitPrompt()}\n\nLetzte Commits:\n${log || tr`(keine)`}\n\nDateien:\n${p.files.join("\n")}\n\nDiff:\n${cut}`, "Commit-Nachricht", signal);
    message = message.replace(/^```\w*\n?|\n?```$/g, "").trim();
    if (!message) return void out(c.red(tr`Das Modell hat keine Nachricht geliefert. Mit /commit <nachricht> selbst angeben.\n`));
  }
  out(`\n${c.bold(p.staged ? tr`Vorgemerkte Dateien` : tr`Alle Änderungen`)} (${p.files.length})\n${p.files.map((f) => `  ${clean(f)}`).join("\n")}\n`);
  if (p.stagedSecrets.length) out(c.yellow(tr`⚠ Darunter mögliche Zugangsdaten: ${p.stagedSecrets.join(", ")}\n`));
  out(`\n${c.bold(tr`Nachricht`)}\n${clean(message).split("\n").map((l) => `  ${l}`).join("\n")}\n`);
  if (programs.hooks.length) out(c.yellow(tr`⚠ Beim Commit starten Programme dieses Projekts: ${clean(programs.hooks.join(", "))}\n`));
  if (!ctx.agent.opts.ask) return;
  let answer = "";
  while (!answer) {
    try {
      answer = (
        await askUser(ctx.agent.opts.ask, {
          label: tr`So committen?`,
          options: [
            { key: YES, text: tr`Ja` },
            { key: "n", text: tr`Nein` },
          ],
          other: tr`oder eigene Nachricht tippen`,
          signal,
        })
      ).trim();
    } catch {
      answer = "n";
    }
    if (signal.aborted) answer = "n";
  }
  if (["n", "nein", "no"].includes(answer.toLowerCase())) return void out(c.gray(tr`Nicht committet.\n`));
  if (!["j", "ja", "y", "yes"].includes(answer.toLowerCase())) message = answer;
  out(c.green(`✓ ${await commit(ctx.root, p, message)}\n`));
}

/** Colors for the output of "git diff". */
function colorDiff(text: string): string {
  return (
    clean(text)
      .trimEnd()
      .split("\n")
      .map((l) => {
        if (/^(diff --git|index |new file|deleted file|--- |\+\+\+ )/.test(l)) return c.faint(l);
        if (l.startsWith("@@")) return c.cyan(l);
        if (l.startsWith("+")) return c.green(l);
        if (l.startsWith("-")) return c.red(l);
        return c.gray(l);
      })
      .join("\n") + "\n"
  );
}

/** Suggestions for the "/" menu, or null if the line is not a command. */
export function commandSuggestions(ctx: CommandContext, line: string): { items: Suggestion[]; from: number } | null {
  const nameOnly = line.match(/^\/(\S*)$/);
  if (nameOnly) {
    const q = nameOnly[1]!.toLowerCase();
    const score = (cmd: Command) =>
      cmd.name.startsWith(q) || cmd.aliases?.some((a) => a.startsWith(q)) ? 0 : cmd.name.includes(q) ? 1 : 2;
    const items = [...COMMANDS, ...ctx.custom].filter((cmd) => score(cmd) < 2)
      .sort((a, b) => score(a) - score(b))
      .map((cmd) => ({
        value: "/" + cmd.name,
        label: "/" + cmd.name + (cmd.args ? " " + cmd.args : ""),
        hint: cmd.description,
        submit: !cmd.args || cmd.direct,
      }));
    return { items, from: 0 };
  }
  const withArg = line.match(/^\/(\S+)\s+(.*)$/);
  if (withArg) {
    const cmd = findCommand(withArg[1]!, ctx.custom);
    if (!cmd?.complete) return null;
    const q = withArg[2]!.toLowerCase();
    const items = cmd
      .complete(ctx)
      .filter((s) => s.value.toLowerCase().includes(q) || (s.hint ?? "").toLowerCase().includes(q))
      .map((s) => ({ submit: true, ...s }));
    return { items, from: line.length - withArg[2]!.length };
  }
  return null;
}

function setMode(ctx: CommandContext, mode: "plan" | "build") {
  ctx.agent.mode = mode;
  out(c.gray(tr`Modus: `) + modeLabel(mode) + "\n");
}

function switchProvider(ctx: CommandContext, make: () => ReturnType<typeof resolveProvider>) {
  try {
    const r = make();
    ctx.agent.provider = ctx.agent.opts.provider = r.provider;
    ctx.agent.opts.model = ctx.agent.session.model = r.model;
  } catch (e) {
    out(c.red(`${(e as Error).message}\n`));
  }
}

/** Sections of /help. Every command belongs to exactly one (checked by a test). */
export function topics(): { name: string; about: string; commands: string[] }[] {
  return [
    { name: tr`unterhaltung`, about: tr`neu anfangen, zurückgehen, nachfragen`, commands: ["clear", "rewind", "btw", "copy", "export", "compact", "sessions", "load"] },
    { name: tr`arbeiten`, about: tr`planen, umsetzen, Freigaben`, commands: ["plan", "build", "go", "yolo", "init"] },
    { name: tr`änderungen`, about: tr`ansehen, zurücknehmen, prüfen, committen`, commands: ["diff", "undo", "redo", "check", "format", "commit"] },
    { name: tr`modell`, about: tr`Anbieter, Modell, Denktiefe, Kosten`, commands: ["model", "provider", "effort", "cost", "setup", "doctor"] },
    { name: tr`erweitern`, about: tr`YouTrack, Skills, Sub-Agenten, eigene Befehle`, commands: ["youtrack", "skills", "agents"] },
    { name: tr`datenschutz`, about: tr`was wohin geht und was erlaubt ist`, commands: ["dataflow", "policy"] },
    { name: tr`oberfläche`, about: tr`Farben, Sprache, Signal`, commands: ["theme", "language", "sidebar", "notify", "help", "help-all", "exit"] },
    { name: tr`tasten`, about: tr`Tastenkürzel und Eingabe`, commands: [] },
  ];
}

const keys = (): [string, string][] => [
  [tr`@datei`, tr`Datei anhängen; @datei#20-45 schickt nur diese Zeilen`],
  [tr`!befehl`, tr`Shell-Befehl ausführen; die Ausgabe geht mit der nächsten Nachricht ans Modell`],
  ["Tab", tr`bei leerer Zeile: Plan/Build wechseln`],
  ["Esc", tr`laufende Antwort abbrechen`],
  ["Esc Esc", tr`zu einer früheren Nachricht zurück und sie ändern`],
  [tr`Strg+C`, tr`abbrechen; bei leerer Zeile zweimal: beenden`],
  [tr`Strg+J`, tr`neue Zeile`],
  ["↑ ↓", tr`im Menü auswählen, sonst frühere Eingaben`],
  ["PgUp PgDn", tr`im Verlauf scrollen`],
  [tr`Maus`, tr`Text markieren kopiert ihn; Doppelklick: Wort, Dreifachklick: Zeile`],
  [tr`Strg+O`, tr`Tool-Ausgaben und Datenfluss auf- und zuklappen`],
  [tr`Strg+B`, tr`Seitenleiste ein- und ausblenden`],
  [tr`Strg+F`, tr`im Verlauf suchen`],
  [tr`Strg+P / N`, tr`zur vorigen / nächsten eigenen Nachricht`],
  [tr`Strg+G`, tr`Nachricht im eigenen Editor schreiben ($EDITOR)`],
  [tr`Strg+V`, tr`Bild aus der Zwischenablage anhängen; Bilddateien lassen sich ins Fenster ziehen`],
  [tr`Strg+L`, tr`Bildschirm neu zeichnen`],
];

const usage = (cmd: Command) => `/${cmd.name}${cmd.args ? " " + cmd.args : ""}`;

/** One very long name of an own command must not push everything to the right. */
const columnWidth = (rows: [string, string][]) => Math.min(26, Math.max(...rows.map(([a]) => a.length)) + 2);

/** Two columns; HANG tells the line wrapper where the second one starts. */
function columns(rows: [string, string][], w = columnWidth(rows)) {
  for (const [a, b] of rows) out(`  ${c.cyan(a.padEnd(w))}${HANG}${b}\n`);
}

/** /help: without argument an overview on one screen, otherwise a topic, a command, or everything. */
function printHelp(ctx: CommandContext, arg: string) {
  const list = topics();
  const members = (t: (typeof list)[number]) => [...t.commands.map((n) => findCommand(n)!), ...(t.commands.includes("skills") ? ctx.custom : [])];
  const rows = (t: (typeof list)[number]): [string, string][] => (t.commands.length ? members(t).map((cmd) => [usage(cmd), cmd.description]) : keys());
  // the text next to a heading starts in the same column as the descriptions below
  const title = (t: (typeof list)[number], w: number) => `\n${c.bold(c.yellow((t.name[0]!.toUpperCase() + t.name.slice(1)).padEnd(w)))}${c.gray(t.about)}\n`;
  const show = (some: typeof list) => {
    const w = columnWidth(some.flatMap(rows));
    for (const t of some) {
      out(title(t, w + 3));
      columns(rows(t), w);
    }
  };
  const q = arg.trim().toLowerCase();

  if (!q) {
    const w = Math.max(...list.map((t) => t.name.length)) + 2;
    for (const t of list) {
      out(title(t, w));
      // the important keys only, so that everything fits on one screen
      const names = t.commands.length ? members(t).map((cmd) => `/${cmd.name}`) : [tr`@datei`, tr`!befehl`, tr`Tab Modus`, tr`Esc abbrechen`, tr`Esc Esc zurück`, tr`Strg+O Details`, tr`Strg+F suchen`];
      out(`  ${names.map((n) => c.cyan(n)).join(c.faint(" · "))}\n`);
    }
    return out(`\n${c.gray(tr`Mehr dazu: /help ${list[0]!.name} · /help btw · /help-all`)}\n`);
  }
  if (q === tr`alles`) return show(list);

  // "/help /model" always means the command, "/help modell" the section
  const t = q.startsWith("/") ? undefined : list.find((x) => x.name === q);
  if (t) return show([t]);
  const cmd = findCommand(q.replace(/^\//, "").split(/\s/)[0]!, ctx.custom);
  if (!cmd) return void out(c.red(tr`Kein Thema und kein Befehl: ${clean(arg)}. Übersicht: /help\n`));
  out(`\n${c.bold(c.cyan(usage(cmd)))}\n  ${cmd.description}\n`);
  const others = (cmd.aliases ?? []).filter((a) => a !== cmd.name);
  const values = (cmd.complete?.(ctx) ?? []).slice(0, 12);
  if (values.length) {
    out("\n");
    columns(values.map((v) => [v.value, v.hint ?? ""]));
  }
  if (others.length) out(c.gray(tr`\n  Auch: ${others.map((a) => "/" + a).join(", ")}\n`));
}

/** The conversation as a Markdown document, for /export. */
function toMarkdown(s: Session): string {
  let md = tr`# ${s.title || tr`kodo-Sitzung`}\n\n_Sitzung ${s.id} · ${s.model} · ${s.updatedAt.slice(0, 16).replace("T", " ")}_\n\n`;
  for (const m of s.messages as Array<{ role: string; content: unknown }>) {
    const blocks: Array<Record<string, unknown>> =
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : ((m.content as Array<Record<string, unknown>>) ?? []);
    if (m.role === "system") continue;
    if (m.role === "user") {
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      if (text) md += tr`## Du\n\n${text}\n\n`;
    } else if (m.role === "assistant") {
      const parts: string[] = [];
      for (const b of blocks) {
        if (b.type === "text" && b.text) parts.push(String(b.text));
        if (b.type === "tool_use" && b.name !== "tasks") parts.push(`> ⚙ \`${b.name}\` ${JSON.stringify(b.input).slice(0, 200)}`);
      }
      if (parts.length) md += `## kodo\n\n${parts.join("\n\n")}\n\n`;
    }
  }
  return md;
}
