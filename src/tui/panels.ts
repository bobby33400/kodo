/** Start screen and the gauges for context and cost. Only drawing, no state. */
import { tr } from "../i18n.ts";
import { fmtTokens, type Agent } from "../agent.ts";
import { shortEndpoint } from "../dataflow.ts";
import { activePolicy } from "../policy.ts";
import { displayWidth, truncatePath } from "../text.ts";
import { accent, c, logoLines, theme } from "../ui.ts";
import { FG0, faint, fg, gauge, muted, shortDir } from "./style.ts";

// ------------------------------------------------------------------ start screen

/** Logo, where requests go, and the most important keys, centered. */
export function welcome(agent: Agent, root: string, width: number, height: number): string[] {
  const key = (k: string, label: string) => `${fg(accent(agent.mode))}${k.padEnd(4)}${FG0}${muted(label.padEnd(18))}`;
  const target = [
    `${c.bold(agent.provider.label)} ${faint("·")} ${agent.opts.model}`,
    faint(`→ ${shortEndpoint(agent.provider.endpoint)}`),
    activePolicy() ? tr`${fg(theme.green)}● Admin-Freigabeliste aktiv${FG0}` : tr`${fg(theme.faint)}○ keine Admin-Freigabeliste${FG0}`,
    faint(truncatePath(shortDir(root), Math.min(56, width - 4))),
  ];
  const keys = [
    key("/", tr`Befehle`) + key("@", tr`Datei anhängen`),
    key("!", tr`Shell-Befehl`) + key("Tab", tr`Plan ↔ Build`),
    key("↑", tr`frühere Eingaben`) + key("Esc", tr`abbrechen`),
  ];
  const tip = tr`${fg(theme.faint)}Tipp: /init legt eine AGENTS.md für dieses Projekt an${FG0}`;
  const slogan = tr`${fg(theme.muted)}dein Coding-Agent im Terminal${FG0}`;
  // the first version that fits: small windows get less
  const versions = [
    [...logoLines(), "", slogan, "", ...target, "", ...keys, "", tip],
    [...logoLines(), "", ...target, "", ...keys],
    [...target, "", ...keys],
    target,
  ];
  return centered(versions.find((v) => v.length <= height) ?? target.slice(0, height), width, height);
}

function centered(block: string[], width: number, height: number): string[] {
  const blockWidth = Math.max(...block.map((l) => displayWidth(l)));
  const left = " ".repeat(Math.max(0, Math.floor((width - blockWidth) / 2)));
  const above = Math.max(0, Math.floor((height - block.length) / 2));
  const rows = [...Array<string>(above).fill(""), ...block.map((l) => (displayWidth(l) ? left + l : ""))];
  while (rows.length < height) rows.push("");
  return rows.slice(0, height);
}

// ------------------------------------------------------------------ gauges

/** e.g. "▰▰▰▱▱▱▱▱▱▱ 32 %  128k/400k"; only the number when the size of the window is unknown */
export function contextGauge(agent: Agent, width: number): string {
  const { contextTokens: tokens, contextLimit: limit } = agent;
  if (!tokens) return "";
  if (!limit) return tr`${fg(theme.muted)}Kontext ${fmtTokens(tokens)}${FG0}`;
  const percent = Math.min(100, Math.round((tokens / limit) * 100));
  const color = percent >= 85 ? theme.red : percent >= 60 ? theme.amber : theme.green;
  return `${gauge(percent / 100, width, color)} ${percent} % ${faint(`${fmtTokens(tokens)}/${fmtTokens(limit)}`)}`;
}

export function costLabel(agent: Agent): string {
  const usd = agent.costUsd();
  return usd ? faint(`  ·  $${usd.toFixed(usd < 1 ? 3 : 2)}`) : "";
}
