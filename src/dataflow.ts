/**
 * Data-flow log: for every model request, where it goes and which content is
 * new in it (message text, attached files, file contents the model read,
 * command output …). Kept in memory only; never written to disk or sent
 * anywhere else.
 */
import { language, tr } from "./i18n.ts";
import { cleanLine } from "./safety.ts";
import { ticketName } from "./ticket-id.ts";
import type { MessageParam } from "./session.ts";

export interface FlowItem {
  label: string;
  bytes: number;
  /** short form for the one-line view (file name, command) */
  short?: string;
}

export interface FlowRecord {
  time: Date;
  purpose: "Antwort" | "Zusammenfassung" | "Commit-Nachricht" | "Zwischenfrage" | "Agent" | "Test" | "YouTrack";
  /** name of the sub-agent */
  who?: string;
  /** false: the request failed; its content counts as not delivered and is listed again next time */
  delivered: boolean;
  /** provider name, e.g. "Firmen-KI", or "YouTrack" */
  target: string;
  /** base URL the request goes to */
  endpoint: string;
  /** "" for YouTrack */
  model: string;
  /** content this destination has not received before */
  items: FlowItem[];
  /** size of the whole request body (the full conversation is sent every time) */
  totalBytes: number;
}

const baseName = (p: string) => p.split("/").at(-1)!;
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

export function purposeText({ purpose: p, who }: Pick<FlowRecord, "purpose" | "who">): string {
  return p === "Agent" ? `Agent ${who}` : p === "Test" ? "Test" : p === "YouTrack" ? tr`Abfrage` : p === "Antwort" ? tr`Antwort` : p === "Zusammenfassung" ? tr`Zusammenfassung` : p === "Zwischenfrage" ? tr`Zwischenfrage` : tr`Commit-Nachricht`;
}

export function fmtBytes(n: number): string {
  const dot = (s: string) => (language() === "de" ? s.replace(".", ",") : s);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${dot((n / 1024).toFixed(1))} KB`;
  return `${dot((n / 1024 / 1024).toFixed(1))} MB`;
}

/**
 * Describe a request before it is sent: what in it is new for this destination, by name and size.
 * `parts` are the new pieces; the caller remembers them once the request has arrived.
 */
export function describeFlow(args: {
  purpose: FlowRecord["purpose"];
  who?: string;
  target: string;
  endpoint: string;
  model: string;
  system: string;
  includeSystem: boolean;
  ruleFiles: string[];
  messages: MessageParam[];
  /** parts this destination already received */
  sent: WeakSet<object>;
}): { record: FlowRecord; parts: object[] } {
  const items: FlowItem[] = [];
  const parts: object[] = [];
  let answers = 0;
  let answerBytes = 0;
  if (args.includeSystem) {
    const rules = args.ruleFiles.length ? tr` inkl. ${args.ruleFiles.join(", ")}` : "";
    items.push({ label: tr`Systemprompt (Arbeitsordner, Plattform${rules})`, bytes: bytes(args.system), short: tr`Systemprompt` });
  }

  // tool calls by id, to name tool results
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  for (const m of args.messages) {
    if (m.role !== "assistant" || typeof m.content === "string") continue;
    for (const b of m.content ?? []) {
      if (b.type === "tool_use") calls.set(b.id, { name: b.name, input: (b.input ?? {}) as Record<string, unknown> });
    }
  }

  for (const m of args.messages) {
    const role = m.role as string;
    const blocks: object[] = typeof m.content === "string" ? [m] : (m.content ?? []);
    for (const part of blocks) {
      if (args.sent.has(part)) continue;
      parts.push(part);
      const b = (part === m ? { type: "text", text: m.content } : part) as { type: string; text?: string; tool_use_id?: string; content?: unknown; is_error?: boolean };
      if (role === "assistant") {
        // answers another provider wrote earlier now reach this one as well
        answers++;
        answerBytes += bytes(JSON.stringify(part));
      } else if (role !== "user") continue;
      else if (b.type === "text") items.push(...(args.purpose === "Test" ? [{ label: tr`fester Testtext, keine Daten von dir`, bytes: bytes(b.text ?? "") }] : args.purpose === "Agent" ? [{ label: tr`Auftrag des Modells an den Agenten`, short: tr`Auftrag`, bytes: bytes(b.text ?? "") }] : textItems(b.text ?? "")));
      else if (b.type === "image") items.push({ label: tr`Bild`, bytes: Math.round(((b as { source?: { data?: string } }).source?.data?.length ?? 0) * 0.75) });
      else if (b.type === "tool_result") {
        const content = typeof b.content === "string" ? b.content : ((b.content as { text?: string }[]) ?? []).map((x) => x.text ?? "").join("\n");
        const call = calls.get(b.tool_use_id!);
        const short = call?.name === "read_file" ? baseName(String(call.input.path)) : call?.name === "tasks" ? tr`Aufgabenliste` : undefined;
        items.push({ label: toolResultLabel(call) + (b.is_error ? tr` (Fehler)` : ""), bytes: bytes(content), short });
      }
    }
  }
  if (answers) items.push({ label: tr`bisherige KI-Antworten und Tool-Aufrufe`, bytes: answerBytes });

  const record: FlowRecord = {
    time: new Date(),
    purpose: args.purpose,
    who: args.who,
    delivered: false,
    target: args.target,
    endpoint: args.endpoint,
    model: args.model,
    // paths and commands in it come from the model
    items: items.map((i) => ({ ...i, label: cleanLine(i.label), short: cleanLine(i.short ?? i.label) })),
    totalBytes: bytes(args.system) + bytes(JSON.stringify(args.messages)),
  };
  return { record, parts };
}

/** Entry for a request that asks YouTrack for something. */
export function ticketRequest(endpoint: string, what: string, bytes: number, short = what): FlowRecord {
  const item = { label: cleanLine(what), short: cleanLine(short), bytes };
  return { time: new Date(), purpose: "YouTrack", delivered: false, target: "YouTrack", endpoint, model: "", items: [item], totalBytes: bytes };
}

/** Split a user text block into message, attached files, shell output, notes. */
function textItems(text: string): FlowItem[] {
  const items: FlowItem[] = [];
  let rest = text;
  rest = rest.replace(/<skill name="([\w-]+)">\n([\s\S]*)\n<\/skill>/g, (_m, name: string, body: string) => {
    items.push({ label: `Skill ${name}`, bytes: bytes(body) });
    return "";
  });
  rest = rest.replace(/<file path="([^"]+)"(?: lines="([\d-]+)")?>\n?([\s\S]*?)\n?<\/file>/g, (_m, path: string, lines: string | undefined, body: string) => {
    items.push({ label: lines ? tr`Datei ${path}, Zeile ${lines}` : tr`Datei ${path}`, bytes: bytes(body), short: baseName(path) + (lines ? `#${lines}` : "") });
    return "";
  });
  rest = rest.replace(/<directory path="([^"]+)">([\s\S]*?)<\/directory>/g, (_m, path: string, body: string) => {
    items.push({ label: tr`Ordnerliste ${path}`, bytes: bytes(body) });
    return "";
  });
  rest = rest.replace(/\[(?:Der Benutzer hat im Projektordner|The user ran) `([^`]*)` (?:ausgeführt|in the project folder)[^\]]*\]\n```\n([\s\S]*?)\n?```/g, (_m, cmd: string, body: string) => {
    items.push({ label: tr`Shell-Ausgabe von \`${cmd.slice(0, 40)}\``, bytes: bytes(body) });
    return "";
  });
  rest = rest.trim();
  if (!rest) return items;
  // texts kodo adds itself, in either language
  const starts = (...marks: string[]) => marks.some((m) => rest.startsWith(m));
  let label = tr`Nachricht`;
  if (starts("[Zusammenfassung der bisherigen Unterhaltung", "[Summary of the conversation so far")) label = tr`Zusammenfassung des Verlaufs`;
  else if (starts("Fasse die bisherige Unterhaltung", "Summarize the conversation so far")) label = tr`Auftrag: Verlauf zusammenfassen`;
  else if (starts("[Automatische Prüfung", "[The automatic check")) label = tr`Prüfergebnis`;
  else if (starts("Schreibe eine Commit-Nachricht", "Write a commit message")) label = tr`Git-Diff für die Commit-Nachricht`;
  else if (starts("[Zwischenfrage:", "[Side question:")) label = tr`Zwischenfrage`;
  else if (starts("[Hinweis von kodo", "[Note from kodo")) label = tr`Hinweis von kodo`;
  items.unshift({ label, bytes: bytes(rest) });
  return items;
}

/** What a tool result contains, in words for the user. */
function toolResultLabel(call: { name: string; input: Record<string, unknown> } | undefined): string {
  if (!call) return tr`Tool-Ergebnis`;
  const i = call.input;
  const s = (v: unknown) => String(v ?? "").slice(0, 50);
  switch (call.name) {
    case "read_file": {
      const from = typeof i.offset === "number" ? i.offset : 1;
      const range = typeof i.offset === "number" || typeof i.limit === "number" ? tr` (ab Zeile ${from})` : "";
      return tr`Dateiinhalt ${s(i.path)}${range}`;
    }
    case "agent":
      return tr`Bericht von Agent ${s(i.agent)}`;
    case "changes":
      return tr`Git-Diff der offenen Änderungen`;
    case "ask_user":
      return tr`Deine Antwort auf eine Frage`;
    case "present_plan":
      return tr`Deine Antwort zum Plan`;
    case "skill":
      return `Skill ${s(i.name)}${i.file ? `: ${s(i.file)}` : ""}`;
    case "bash":
      return tr`Befehlsausgabe: ${s(i.command)}`;
    case "grep":
      return tr`Suchtreffer für /${s(i.pattern)}/`;
    case "glob":
      return tr`Dateinamen (${s(i.pattern)})`;
    case "list_dir":
      return tr`Ordnerliste ${s(i.path ?? ".")}`;
    case "write_file":
    case "edit_file":
      return tr`Rückmeldung zu ${s(i.path)}`;
    case "tasks":
      return tr`Bestätigung der Aufgabenliste`;
    case "youtrack_read":
      return tr`YouTrack-Ticket ${s(ticketName(String(i.id ?? "")))}`;
    case "youtrack_search":
      return tr`YouTrack-Suche: ${s(i.query)}`;
    default:
      return tr`Ergebnis ${call.name}`;
  }
}

/** "ki.example.com/v1" */
export function shortEndpoint(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    return (u.host + u.pathname).replace(/\/+$/, "");
  } catch {
    return endpoint;
  }
}
