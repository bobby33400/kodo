/**
 * Data-flow log: for every model request, where it goes and which content is
 * new in it (message text, attached files, file contents the model read,
 * command output …). Kept in memory only; never written to disk or sent
 * anywhere else.
 */
import type { MessageParam } from "./session.ts";

export interface FlowItem {
  label: string;
  bytes: number;
}

export interface FlowRecord {
  time: Date;
  purpose: "Antwort" | "Zusammenfassung" | "Commit-Nachricht";
  /** false: the request failed; its content counts as not delivered and is listed again next time */
  delivered: boolean;
  /** provider name, e.g. "Firmen-KI" */
  target: string;
  /** base URL the request goes to */
  endpoint: string;
  model: string;
  /** content this destination has not received before */
  items: FlowItem[];
  /** size of the whole request body (the full conversation is sent every time) */
  totalBytes: number;
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(".", ",")} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

export function describeFlow(args: {
  purpose: FlowRecord["purpose"];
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
    const rules = args.ruleFiles.length ? ` inkl. ${args.ruleFiles.join(", ")}` : "";
    items.push({ label: `Systemprompt (Arbeitsordner, Plattform${rules})`, bytes: bytes(args.system) });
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
      else if (b.type === "text") items.push(...textItems(b.text ?? ""));
      else if (b.type === "tool_result") {
        const content = typeof b.content === "string" ? b.content : ((b.content as { text?: string }[]) ?? []).map((x) => x.text ?? "").join("\n");
        items.push({ label: toolResultLabel(calls.get(b.tool_use_id!)) + (b.is_error ? " (Fehler)" : ""), bytes: bytes(content) });
      }
    }
  }
  if (answers) items.push({ label: "bisherige KI-Antworten und Tool-Aufrufe", bytes: answerBytes });

  const record: FlowRecord = {
    time: new Date(),
    purpose: args.purpose,
    delivered: false,
    target: args.target,
    endpoint: args.endpoint,
    model: args.model,
    items,
    totalBytes: bytes(args.system) + bytes(JSON.stringify(args.messages)),
  };
  return { record, parts };
}

/** Split a user text block into message, attached files, shell output, notes. */
function textItems(text: string): FlowItem[] {
  const items: FlowItem[] = [];
  let rest = text;
  rest = rest.replace(/<file path="([^"]+)">\n?([\s\S]*?)\n?<\/file>/g, (_m, path: string, body: string) => {
    items.push({ label: `Datei ${path}`, bytes: bytes(body) });
    return "";
  });
  rest = rest.replace(/<directory path="([^"]+)">([\s\S]*?)<\/directory>/g, (_m, path: string, body: string) => {
    items.push({ label: `Ordnerliste ${path}`, bytes: bytes(body) });
    return "";
  });
  rest = rest.replace(/\[Der Benutzer hat im Projektordner `([^`]*)` ausgeführt[^\]]*\]\n```\n([\s\S]*?)\n?```/g, (_m, cmd: string, body: string) => {
    items.push({ label: `Shell-Ausgabe von \`${cmd.slice(0, 40)}\``, bytes: bytes(body) });
    return "";
  });
  rest = rest.trim();
  if (!rest) return items;
  let label = "Nachricht";
  if (rest.startsWith("[Zusammenfassung der bisherigen Unterhaltung")) label = "Zusammenfassung des Verlaufs";
  else if (rest.startsWith("Fasse die bisherige Unterhaltung")) label = "Auftrag: Verlauf zusammenfassen";
  else if (rest.startsWith("[Automatische Prüfung")) label = "Prüfergebnis";
  else if (rest.startsWith("Schreibe eine Commit-Nachricht")) label = "Git-Diff für die Commit-Nachricht";
  else if (rest.startsWith("[Hinweis von kodo")) label = "Hinweis von kodo";
  items.unshift({ label, bytes: bytes(rest) });
  return items;
}

function toolResultLabel(call: { name: string; input: Record<string, unknown> } | undefined): string {
  if (!call) return "Tool-Ergebnis";
  const i = call.input;
  const s = (v: unknown) => String(v ?? "").slice(0, 50);
  switch (call.name) {
    case "read_file": {
      const from = typeof i.offset === "number" ? i.offset : 1;
      const range = typeof i.offset === "number" || typeof i.limit === "number" ? ` (ab Zeile ${from})` : "";
      return `Dateiinhalt ${s(i.path)}${range}`;
    }
    case "bash":
      return `Befehlsausgabe: ${s(i.command)}`;
    case "grep":
      return `Suchtreffer für /${s(i.pattern)}/`;
    case "glob":
      return `Dateinamen (${s(i.pattern)})`;
    case "list_dir":
      return `Ordnerliste ${s(i.path ?? ".")}`;
    case "write_file":
    case "edit_file":
      return `Rückmeldung ${call.name} ${s(i.path)}`;
    default:
      return `Ergebnis ${call.name}`;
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
