import fs from "node:fs/promises";
import nodePath from "node:path";
import { spawn } from "node:child_process";
import type { Agent, Effort } from "./agent.ts";
import type { KodoConfig } from "./config.ts";
import { resolveProvider, providerNames, modelChoices, isRestricted, CLAUDE_MODELS } from "./providers/resolve.ts";
import { newSession, saveSession, loadSession, storage, STORAGE_OFF_HINT, type Session } from "./session.ts";
import { activePolicy } from "./policy.ts";
import { fmtBytes, shortEndpoint } from "./dataflow.ts";
import type { Suggestion } from "./menu.ts";
import { c, modeLabel, out } from "./ui.ts";

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface CommandContext {
  agent: Agent;
  root: string;
  config: KodoConfig;
  /** run a prompt through the agent like a typed message */
  runPrompt(text: string): Promise<void>;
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
  description: string;
  run(ctx: CommandContext, arg: string): Promise<void> | void;
  /** suggestions for the argument */
  complete?(ctx: CommandContext): Suggestion[];
}

const INIT_PROMPT = `Analysiere dieses Projekt und lege im Projektordner eine Datei AGENTS.md an (oder verbessere die vorhandene). Sie ist für Coding-Agents gedacht und soll kurz und konkret enthalten:
- Zweck des Projekts in 1–2 Sätzen
- Aufbau: wichtige Ordner und Dateien
- Befehle für Installation, Build, Tests, Lint und Start (nur solche, die es wirklich gibt)
- Code-Stil und Konventionen, die du im Code siehst
Schau dir dafür zuerst die Projektdateien an (package.json, README, Konfigurationsdateien, einige Quelldateien).`;

export const COMMANDS: Command[] = [
  {
    name: "help",
    description: "alle Befehle und Tastenkürzel anzeigen",
    run: () => printHelp(),
  },
  {
    name: "new",
    aliases: ["clear"],
    description: "neue Sitzung beginnen",
    async run(ctx) {
      await saveSession(ctx.agent.session);
      ctx.agent.session = newSession(ctx.root, ctx.agent.opts.model);
      ctx.agent.reset();
      await ctx.refreshSessions();
      out(c.gray("Neue Sitzung gestartet.\n"));
    },
  },
  {
    name: "sessions",
    description: "gespeicherte Sitzungen dieses Ordners anzeigen",
    async run(ctx) {
      if (!storage.sessions) return void out(c.gray(STORAGE_OFF_HINT + "\n"));
      await ctx.refreshSessions();
      if (!ctx.sessions.length) return void out(c.gray("Keine gespeicherten Sitzungen für diesen Ordner.\n"));
      for (const s of ctx.sessions.slice(0, 20)) {
        out(`${c.cyan(s.id)}  ${c.gray(s.updatedAt.slice(0, 16).replace("T", " "))}  ${s.title}\n`);
      }
      out(c.gray("Laden mit /load <id>\n"));
    },
  },
  {
    name: "load",
    args: "<id>",
    description: "gespeicherte Sitzung fortsetzen",
    complete: (ctx) =>
      ctx.sessions.slice(0, 30).map((s) => ({ value: s.id, hint: `${s.updatedAt.slice(5, 16).replace("T", " ")}  ${s.title}` })),
    async run(ctx, arg) {
      if (!storage.sessions) return void out(c.gray(STORAGE_OFF_HINT + "\n"));
      if (!arg) return void out(c.red("Welche Sitzung? /load <id> – Liste mit /sessions\n"));
      let loaded: Session;
      try {
        loaded = await loadSession(arg);
      } catch {
        return void out(c.red(`Sitzung ${arg} nicht gefunden.\n`));
      }
      await saveSession(ctx.agent.session);
      ctx.agent.session = newSession(ctx.root, ctx.agent.opts.model);
      ctx.agent.reset();
      ctx.agent.session = loaded;
      out(c.gray(`Sitzung ${arg} geladen: ${loaded.title}\n`));
    },
  },
  {
    name: "plan",
    description: "Plan-Modus: nur lesen und planen (Tab wechselt)",
    run: (ctx) => setMode(ctx, "plan"),
  },
  {
    name: "build",
    description: "Build-Modus: Dateien ändern und Befehle ausführen",
    run: (ctx) => setMode(ctx, "build"),
  },
  {
    name: "model",
    args: "<modell>",
    description: "Modell wechseln (auch anbieter/modell)",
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
      out(c.gray(`Anbieter: ${ctx.agent.provider.label} · Modell: ${ctx.agent.opts.model}\n`));
    },
  },
  {
    name: "provider",
    args: "<name>",
    description: "Anbieter wechseln",
    complete: (ctx) =>
      providerNames(ctx.config).map((n) => ({ value: n, hint: ctx.config.provider?.[n]?.name ?? "" })),
    run(ctx, arg) {
      if (arg) switchProvider(ctx, () => resolveProvider(arg, undefined, ctx.config));
      else out(c.gray(`Verfügbar: ${providerNames(ctx.config).join(", ")}\n`));
      out(c.gray(`Anbieter: ${ctx.agent.provider.label} · Modell: ${ctx.agent.opts.model}\n`));
    },
  },
  {
    name: "effort",
    args: "<stufe>",
    description: "Denktiefe ändern (low … max)",
    complete: () =>
      EFFORTS.map((e) => ({
        value: e,
        hint: { low: "schnell, günstig", medium: "ausgewogen", high: "Standard bei Claude", xhigh: "gründlicher", max: "maximal, langsam" }[e],
      })),
    run(ctx, arg) {
      if (arg && !EFFORTS.includes(arg as Effort)) return void out(c.red(`Erlaubt: ${EFFORTS.join(", ")}\n`));
      if (arg) {
        ctx.agent.opts.effort = arg as Effort;
        ctx.agent.opts.effortExplicit = true;
      }
      out(c.gray(`Effort: ${ctx.agent.opts.effort}\n`));
    },
  },
  {
    name: "compact",
    description: "Verlauf zusammenfassen, um Kontext freizumachen",
    run: (ctx) => ctx.compact(),
  },
  {
    name: "undo",
    description: "Dateiänderungen der letzten Antwort rückgängig machen",
    async run(ctx) {
      if (!ctx.agent.undoAvailable) return void out(c.gray("Nichts rückgängig zu machen.\n"));
      const files = await ctx.agent.undo();
      out(c.green(`↶ Wiederhergestellt: ${files.join(", ")}\n`));
      out(c.gray("Hinweis: Änderungen durch Shell-Befehle (bash) lassen sich so nicht zurücknehmen.\n"));
    },
  },
  {
    name: "init",
    description: "AGENTS.md für dieses Projekt anlegen lassen",
    run: (ctx) => ctx.runPrompt(INIT_PROMPT),
  },
  {
    name: "copy",
    description: "letzte Antwort in die Zwischenablage kopieren",
    async run(ctx) {
      const text = ctx.agent.lastAnswer();
      if (!text) return void out(c.gray("Noch keine Antwort zum Kopieren.\n"));
      const ok = await toClipboard(text);
      out(ok ? c.green("✓ Kopiert.\n") : c.red("Zwischenablage nicht verfügbar (pbcopy/xclip fehlt).\n"));
    },
  },
  {
    name: "export",
    args: "[datei]",
    description: "Unterhaltung als Markdown-Datei speichern",
    async run(ctx, arg) {
      const file = arg || `kodo-${ctx.agent.session.id}.md`;
      const target = nodePath.resolve(ctx.root, file);
      await fs.writeFile(target, toMarkdown(ctx.agent.session), "utf8");
      out(c.green(`✓ Gespeichert: ${nodePath.relative(ctx.root, target)}\n`));
    },
  },
  {
    name: "yolo",
    description: "Rückfragen vor Änderungen an/aus schalten",
    run(ctx) {
      ctx.agent.opts.autoApprove = !ctx.agent.opts.autoApprove;
      out(
        ctx.agent.opts.autoApprove
          ? c.yellow("⚠ Alle Tool-Aufrufe werden jetzt ohne Rückfrage ausgeführt.\n")
          : c.green("Rückfragen vor Änderungen sind wieder an.\n"),
      );
    },
  },
  {
    name: "datenfluss",
    aliases: ["dataflow"],
    description: "zeigen, welche Daten an welchen Dienst gingen",
    run(ctx) {
      const flows = ctx.agent.flows;
      if (!flows.length) return void out(c.gray("Noch keine Anfrage gesendet.\n"));
      out(`\n${c.bold("Datenfluss dieser Sitzung")} ${c.gray("(nur im Arbeitsspeicher, wird nirgends gespeichert)")}\n`);
      flows.forEach((f, n) => {
        const time = f.time.toTimeString().slice(0, 8);
        out(`\n${c.gray(`#${n + 1} ${time}`)}  ${c.bold(f.purpose)} → ${f.target} ${c.gray(`(${shortEndpoint(f.endpoint)})`)} · ${f.model}\n`);
        for (const i of f.items) out(`    ${c.gray("•")} ${i.label} ${c.gray(fmtBytes(i.bytes))}\n`);
        if (!f.items.length) out(c.gray("    (nichts Neues – nur der bisherige Verlauf)\n"));
        out(c.gray(`    gesamt gesendet: ${fmtBytes(f.totalBytes)} (bei jeder Anfrage geht der ganze bisherige Verlauf mit)\n`));
      });
      out(c.gray("\nOb der Anbieter Daten speichert oder zum Training nutzt, regeln seine Bedingungen – nicht kodo.\n"));
    },
  },
  {
    name: "richtlinie",
    aliases: ["policy"],
    description: "Admin-Freigabeliste und Speicher-Einstellungen anzeigen",
    run(ctx) {
      const p = activePolicy();
      out("\n");
      if (!p) {
        out(`${c.bold("Keine Admin-Richtlinie aktiv.")} ${c.gray("Anbieter kommen aus ~/.kodo/config.json.")}\n`);
      } else {
        out(`${c.bold("Admin-Richtlinie aktiv")} ${c.gray(p.source)}${p.system ? "" : c.yellow("  (Testdatei, nicht systemweit geschützt)")}\n`);
        for (const pp of p.providers) {
          out(`  ${c.cyan(pp.name)} ${c.gray(`(${pp.id}, ${pp.type})`)}\n    Endpunkt: ${pp.baseURL}\n    Modelle:  ${pp.models.join(", ")}\n`);
        }
        out(c.gray("  Jede Anfrage wird vor dem Senden gegen diese Liste geprüft; andere Adressen blockiert kodo.\n"));
      }
      out(`\n${c.bold("Aktuelles Ziel")}  ${ctx.agent.provider.label} · ${ctx.agent.provider.endpoint} · ${ctx.agent.opts.model}\n`);
      out(
        `${c.bold("Speicherung")}    Sitzungen: ${storage.sessions ? c.yellow("an") : c.green("aus")} · Eingabeverlauf: ${storage.history ? c.yellow("an") : c.green("aus")} · Telemetrie: ${c.green("keine")}\n`,
      );
    },
  },
  {
    name: "cost",
    description: "Token-Verbrauch, Kosten und Kontext-Auslastung",
    run(ctx) {
      out(c.gray(ctx.agent.costString() + "\n"));
      const ctxStr = ctx.agent.contextString();
      const limit = ctx.agent.contextLimit;
      out(c.gray((ctxStr || "Kontext: noch nicht gemessen") + (limit ? "" : " (Größe des Kontextfensters unbekannt – in der Konfiguration unter limit.context angeben)") + "\n"));
    },
  },
  {
    name: "exit",
    aliases: ["quit"],
    description: "kodo beenden",
    run: (ctx) => ctx.exit(),
  },
];

export function findCommand(name: string): Command | undefined {
  return COMMANDS.find((c) => c.name === name || c.aliases?.includes(name));
}

/** Suggestions for the "/" menu, or null if the line is not a command. */
export function commandSuggestions(ctx: CommandContext, line: string): { items: Suggestion[]; from: number } | null {
  const nameOnly = line.match(/^\/(\S*)$/);
  if (nameOnly) {
    const q = nameOnly[1]!.toLowerCase();
    const score = (cmd: Command) =>
      cmd.name.startsWith(q) || cmd.aliases?.some((a) => a.startsWith(q)) ? 0 : cmd.name.includes(q) ? 1 : 2;
    const items = COMMANDS.filter((cmd) => score(cmd) < 2)
      .sort((a, b) => score(a) - score(b))
      .map((cmd) => ({
        value: "/" + cmd.name,
        label: "/" + cmd.name + (cmd.args ? " " + cmd.args : ""),
        hint: cmd.description,
        submit: !cmd.args,
      }));
    return { items, from: 0 };
  }
  const withArg = line.match(/^\/(\S+)\s+(.*)$/);
  if (withArg) {
    const cmd = findCommand(withArg[1]!);
    if (!cmd?.complete) return null;
    const q = withArg[2]!.toLowerCase();
    const items = cmd
      .complete(ctx)
      .filter((s) => s.value.toLowerCase().includes(q) || (s.hint ?? "").toLowerCase().includes(q))
      .map((s) => ({ ...s, submit: true }));
    return { items, from: line.length - withArg[2]!.length };
  }
  return null;
}

function setMode(ctx: CommandContext, mode: "plan" | "build") {
  ctx.agent.mode = mode;
  out(c.gray("Modus: ") + modeLabel(mode) + "\n");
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

export function printHelp() {
  const w = Math.max(...COMMANDS.map((x) => x.name.length + (x.args ? x.args.length + 1 : 0))) + 3;
  out(`\n${c.bold("Befehle")}  ${c.gray("(tippe / für das Auswahlmenü)")}\n`);
  for (const cmd of COMMANDS) {
    const name = `/${cmd.name}${cmd.args ? " " + cmd.args : ""}`;
    out(`  ${c.cyan(name.padEnd(w))}${cmd.description}\n`);
  }
  out(`
${c.bold("Eingabe")}
  ${c.cyan("@datei".padEnd(w))}Datei an die Nachricht anhängen (mit Vorschlägen)
  ${c.cyan("!befehl".padEnd(w))}Shell-Befehl direkt ausführen; die Ausgabe geht mit der nächsten Nachricht ans Modell
  ${c.cyan("Tab".padEnd(w))}bei leerer Zeile: Plan/Build wechseln
  ${c.cyan("↑ ↓".padEnd(w))}im Menü auswählen, sonst Verlauf früherer Eingaben
  ${c.cyan("Strg+C".padEnd(w))}laufende Antwort abbrechen (bei leerer Zeile: beenden)
`);
}

function toClipboard(text: string): Promise<boolean> {
  const cmd = process.platform === "darwin" ? ["pbcopy"] : ["xclip", "-selection", "clipboard"];
  return new Promise((resolve) => {
    const p = spawn(cmd[0]!, cmd.slice(1));
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
    p.stdin.end(text);
  });
}

function toMarkdown(s: Session): string {
  let md = `# ${s.title || "kodo-Sitzung"}\n\n_Sitzung ${s.id} · ${s.model} · ${s.updatedAt.slice(0, 16).replace("T", " ")}_\n\n`;
  for (const m of s.messages as Array<{ role: string; content: unknown }>) {
    const blocks: Array<Record<string, unknown>> =
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : ((m.content as Array<Record<string, unknown>>) ?? []);
    if (m.role === "system") continue;
    if (m.role === "user") {
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      if (text) md += `## Du\n\n${text}\n\n`;
    } else if (m.role === "assistant") {
      const parts: string[] = [];
      for (const b of blocks) {
        if (b.type === "text" && b.text) parts.push(String(b.text));
        if (b.type === "tool_use") parts.push(`> ⚙ \`${b.name}\` ${JSON.stringify(b.input).slice(0, 200)}`);
      }
      if (parts.length) md += `## kodo\n\n${parts.join("\n\n")}\n\n`;
    }
  }
  return md;
}
