/**
 * Reading from YouTrack: tickets with their comments, and articles of the
 * knowledge base. KODO changes nothing there. Every request is a GET, goes to
 * the address in the user's settings or the admin's policy and nowhere else,
 * and is reported to the data-flow log before it is sent.
 *
 * https://www.jetbrains.com/help/youtrack/devportal/youtrack-rest-api.html
 */
import { tr } from "./i18n.ts";
import { secretValue, type KodoConfig } from "./config.ts";
import { fmtBytes, shortEndpoint } from "./dataflow.ts";
import { activePolicy, guardedFetch, normalizeBase, PolicyError } from "./policy.ts";
import { cleanLine } from "./safety.ts";
import { parseId, projectOf } from "./ticket-id.ts";

export interface YouTrackAccess {
  /** address of the service, e.g. "https://youtrack.example.com", without a slash at the end */
  url: string;
  /** permanent token of the user; "" = as a guest */
  token: string;
  /** short names of the projects that may be read; without it all the user can see */
  projects?: string[];
}

/** Called before a request is sent; `short` is for the one-line view. The result is called once it has arrived. */
export type RequestLog = (what: string, bytes: number, short?: string) => () => void;

export interface TicketHit {
  id: string;
  title: string;
  /** state, priority, assignee … as far as they are set */
  fields: string[];
  updated: string;
  resolved: boolean;
}

const TIMEOUT_MS = 30_000;
/** comments per request, and requests at most for one thread */
const PAGE = 100;
const MAX_PAGES = 50;
export const MAX_HITS = 25;
/** what one ticket may take up in the conversation, in characters */
const MAX_TEXT = 40_000;
const MAX_DESCRIPTION = 20_000;
const MAX_COMMENT = 8_000;
const MAX_FIELD = 2_000;
/** linked tickets of one kind */
const MAX_LINKS = 15;

// ------------------------------------------------------------------ settings

/** Address and token, or why there are none. With an admin policy the address and the projects come from there. */
export function youtrackAccess(cfg: KodoConfig): { access: YouTrackAccess } | { problem: string | null } {
  const policy = activePolicy();
  const own = cfg.youtrack;
  if (policy && !policy.youtrack) return { problem: own ? tr`YouTrack ist in der Admin-Richtlinie nicht freigegeben.` : null };
  const url = policy?.youtrack?.url ?? own?.url;
  if (!url) return { problem: null };
  try {
    const { tokenEnv } = policy?.youtrack ?? {};
    const token = secretValue("YouTrack", own?.token) ?? (tokenEnv ? process.env[tokenEnv]?.trim() : undefined);
    if (!token) return { problem: tr`YouTrack: Es fehlt noch dein Token. Einrichten mit /youtrack` };
    return { access: { url: normalizeBase(url), token, projects: policy?.youtrack?.projects ?? own?.projects } };
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

// ------------------------------------------------------------------ requests

interface User {
  fullName?: string;
  login?: string;
}
type FieldValue = null | string | number | { name?: string; fullName?: string; login?: string; presentation?: string; text?: string };
interface Field {
  $type: string;
  name: string;
  value: FieldValue | FieldValue[];
}
interface Ref {
  idReadable: string;
  summary?: string;
  resolved?: number | null;
}
interface Attachment {
  name: string;
  size?: number;
  mimeType?: string;
  removed?: boolean;
}
interface Comment {
  text: string | null;
  created: number;
  updated?: number | null;
  deleted?: boolean;
  author?: User | null;
  visibility?: { $type: string; permittedGroups?: { name: string }[]; permittedUsers?: User[] } | null;
}
/** A ticket or an article; only what was asked for with FIELDS. */
interface Entry extends Ref {
  description?: string | null;
  content?: string | null;
  created: number;
  updated: number;
  reporter?: User | null;
  project?: { shortName: string; name: string };
  tags?: { name: string }[];
  customFields?: Field[];
  links?: { direction: string; linkType: { sourceToTarget?: string; targetToSource?: string; name: string }; issues: Ref[] }[];
  attachments?: Attachment[];
  parentArticle?: Ref | null;
  childArticles?: Ref[];
}

const COMMON_FIELDS = "idReadable,summary,created,updated,reporter(fullName,login),project(shortName,name),tags(name),attachments(name,size,mimeType,removed)";
const VALUE_FIELDS = "customFields($type,name,value(name,fullName,login,presentation,text))";
const TICKET_FIELDS = `${COMMON_FIELDS},description,resolved,${VALUE_FIELDS},links(direction,linkType(name,sourceToTarget,targetToSource),issues(idReadable,summary,resolved))`;
const ARTICLE_FIELDS = `${COMMON_FIELDS},content,parentArticle(idReadable,summary),childArticles(idReadable,summary)`;
const COMMENT_FIELDS = "text,created,updated,deleted,author(fullName,login),visibility($type,permittedGroups(name),permittedUsers(fullName,login))";

export class YouTrack {
  readonly access: YouTrackAccess;
  private log: RequestLog;

  constructor(access: YouTrackAccess, log: RequestLog) {
    this.access = access;
    this.log = log;
  }

  /** e.g. "youtrack.example.com" */
  get host() {
    return shortEndpoint(this.access.url);
  }

  /** Name of the user the token belongs to; null for a guest. */
  async user(signal: AbortSignal): Promise<string | null> {
    const me = await this.get<User & { guest?: boolean }>("users/me", { fields: "fullName,login,guest" }, tr`Anmeldung prüfen`, signal);
    return me.guest ? null : person(me);
  }

  /** A ticket or article with its comments, as text for the model. `from` = number of the first comment to show. */
  async read(text: string, signal: AbortSignal, from?: number): Promise<string> {
    const { id, article } = parseId(text, this.access.url);
    this.checkProject(id);
    const path = `${article ? "articles" : "issues"}/${encodeURIComponent(id)}`;
    const entry = await this.get<Entry>(path, { fields: article ? ARTICLE_FIELDS : TICKET_FIELDS }, id, signal);
    // a ticket that was moved answers under its old ID as well
    this.checkProject(entry.idReadable);
    // counted by what arrives: "commentsCount" can differ from it
    const comments: Comment[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const next = await this.get<Comment[]>(`${path}/comments`, { fields: COMMENT_FIELDS, $skip: page * PAGE, $top: PAGE }, tr`Kommentare zu ${id}`, signal, tr`Kommentare`);
      comments.push(...next);
      if (next.length < PAGE) break;
    }
    return this.describe(entry, article, comments.filter((c) => !c.deleted && c.text), from);
  }

  /** Tickets that match a search in YouTrack's own syntax, the latest first. At most MAX_HITS + 1, so the caller can tell whether there are more. */
  async search(query: string, signal: AbortSignal): Promise<TicketHit[]> {
    const { projects } = this.access;
    // "sort by" has to stand inside of the brackets; hits of other projects are dropped below in any case
    const limited = projects ? `(project: ${projects.map((p) => `{${p}}`).join(", ")}) and (${query})` : query;
    const found = await this.get<Entry[]>("issues", { query: limited, fields: `idReadable,summary,updated,resolved,${VALUE_FIELDS}`, $top: MAX_HITS + 1 }, tr`Suche: ${query}`, signal);
    return found
      .filter((t) => this.allowed(t.idReadable))
      .map((t) => ({
        id: t.idReadable,
        title: cleanLine(t.summary ?? ""),
        fields: (t.customFields ?? []).filter((f) => /^(State|Single(Enum|User))/.test(f.$type)).flatMap((f) => fieldText(f) || []),
        updated: when(t.updated).slice(0, 10),
        resolved: !!t.resolved,
      }));
  }

  private allowed(id: string): boolean {
    const { projects } = this.access;
    return !projects || projects.some((p) => p.toUpperCase() === projectOf(id));
  }

  private checkProject(id: string) {
    if (!this.allowed(id)) throw new Error(tr`Das Projekt ${projectOf(id)} ist für kodo nicht freigegeben (erlaubt: ${this.access.projects!.join(", ")}).`);
  }

  /** The only place that talks to YouTrack. */
  private async get<T>(path: string, params: Record<string, string | number>, what: string, signal: AbortSignal, short?: string): Promise<T> {
    const { url, token } = this.access;
    checkAllowed(url);
    const target = `${url}/api/${path}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
    const arrived = this.log(what, Buffer.byteLength(target), short);
    let res: Response;
    try {
      res = await guardedFetch(url)(target, {
        headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
    } catch (e) {
      if (e instanceof PolicyError || signal.aborted) throw e;
      const { cause, message } = e as { cause?: { code?: string; message?: string }; message: string };
      throw new Error(tr`YouTrack ist nicht erreichbar (${this.host}: ${cause?.code ?? cause?.message ?? message}). VPN oder Netzwerk prüfen.`);
    }
    arrived();
    const body = (await res.json().catch(() => null)) as { error_description?: string } | null;
    if (res.ok && body) return body as T;
    throw new YouTrackError(res.status, problem(res.status, body?.error_description, this.host, what));
  }

  // ---------------------------------------------------------------- as text

  /** English, because the model reads it. Older comments are left out first when there is too much. */
  private describe(e: Entry, article: boolean, comments: Comment[], from?: number): string {
    const tag = article ? "youtrack_article" : "youtrack_ticket";
    const links = (e.links ?? []).filter((l) => l.issues?.length).map((l) => {
      const name = (l.direction === "INWARD" ? l.linkType.targetToSource : l.linkType.sourceToTarget) || l.linkType.name;
      return `${name}: ${shortList(l.issues.map((i) => this.refText(i)))}`;
    });
    const files = (e.attachments ?? []).filter((a) => !a.removed).map((a) => `${cleanLine(a.name)} (${[a.mimeType, a.size ? fmtBytes(a.size) : ""].filter(Boolean).join(", ")})`);
    const facts = [
      ["Title", cleanLine(e.summary ?? "")],
      ["Project", e.project ? `${cleanLine(e.project.name)} (${e.project.shortName})` : ""],
      ["Fields", (e.customFields ?? []).map((f) => [f.name, fieldText(f)]).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" · ")],
      ["Created", `${when(e.created)} by ${person(e.reporter)} · updated ${when(e.updated)}${article ? "" : e.resolved ? ` · resolved ${when(e.resolved)}` : " · not resolved"}`],
      ["Tags", (e.tags ?? []).map((t) => cleanLine(t.name)).join(", ")],
      ["Parent article", e.parentArticle ? this.refText(e.parentArticle) : ""],
      ["Sub-articles", shortList((e.childArticles ?? []).map((a) => this.refText(a)))],
      ["Links", links.join("; ")],
      ["Attachments, not loaded", files.join(", ")],
    ].filter(([, v]) => v);
    const body = shorten(plainText(e.description ?? e.content ?? "").trim(), MAX_DESCRIPTION) || "(empty)";
    const head = `${facts.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${article ? "Text" : "Description"}:\n${body}`;
    const text = `${head}\n\n${commentText(comments, MAX_TEXT - head.length, from)}`;
    // nothing in the ticket may look like its end
    return `<${tag} id="${e.idReadable}" url="${this.access.url}/${article ? "articles" : "issue"}/${encodeURIComponent(e.idReadable)}">\n${text.replace(/<(?=\/?youtrack_)/gi, "‹")}\n</${tag}>`;
  }

  /** ABC-7 "Title" (open); of projects that may not be read only the ID. */
  private refText(r: Ref): string {
    if (!this.allowed(r.idReadable)) return r.idReadable;
    return `${r.idReadable} "${cleanLine(r.summary ?? "")}"${r.resolved === undefined ? "" : r.resolved ? " (resolved)" : " (open)"}`;
  }
}

/** YouTrack has answered, but not with what was asked for. */
export class YouTrackError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "YouTrackError";
    this.status = status;
  }
}

function problem(status: number, detail: string | undefined, host: string, what: string): string {
  if (status === 401) return tr`YouTrack lehnt den Token ab. Neuen eintragen mit: /youtrack setup`;
  if (status === 403) return tr`YouTrack erlaubt dir den Zugriff nicht: ${what}`;
  if (status === 404 && detail) return tr`${what}: gibt es nicht, oder du darfst es nicht sehen.`;
  if (detail) return tr`YouTrack meldet einen Fehler (HTTP ${status}): ${cleanLine(detail).slice(0, 300)}`;
  return tr`Unter ${host} antwortet kein YouTrack (HTTP ${status}).`;
}

/** With an admin policy, only the YouTrack named there. Checked before every request. */
function checkAllowed(url: string) {
  const policy = activePolicy();
  if (policy && policy.youtrack?.url !== url) throw new PolicyError(tr`YouTrack unter ${url} ist nicht freigegeben. Die Anfrage wurde nicht gesendet.`);
}

/** The hits of a search as text for the model. */
export function hitList(hits: TicketHit[], query: string): string {
  if (!hits.length) return `No tickets found for: ${query}`;
  const rows = hits.slice(0, MAX_HITS).map((h) => `${h.id} | ${h.title} | ${h.fields.join(" · ")}${h.resolved ? " · resolved" : ""} | updated ${h.updated}`);
  return `${rows.join("\n")}${hits.length > MAX_HITS ? `\n(more than ${MAX_HITS}: narrow the search to see the others)` : ""}`;
}

// ------------------------------------------------------------------ small parts

const person = (u: User | null | undefined) => cleanLine(u?.fullName || u?.login || "?");

/** "2026-12-23 14:05" in local time */
function when(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Value of a field in words; "" if it is not set. */
function fieldText(f: Field): string {
  const one = (v: FieldValue): string => {
    if (v === null || v === undefined) return "";
    // dates are numbers: milliseconds since 1970
    if (typeof v === "number") return f.$type.startsWith("Date") ? when(v).slice(0, 10) : v > 1e12 ? when(v) : String(v);
    const text = cleanLine(typeof v === "string" ? v : (v.presentation ?? v.fullName ?? v.name ?? v.text ?? v.login ?? ""));
    return text.length > MAX_FIELD ? `${text.slice(0, MAX_FIELD)} [… cut]` : text;
  };
  return Array.isArray(f.value) ? f.value.map(one).filter(Boolean).join(", ") : one(f.value);
}

const shortList = (items: string[]) => (items.length > MAX_LINKS ? `${items.slice(0, MAX_LINKS).join(", ")}, … ${items.length - MAX_LINKS} more` : items.join(", "));

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n[… ${s.length - max} characters cut]` : s);

/** All comments, or those from number `from` on, or the latest – as many as there is room for. */
function commentText(comments: Comment[], room: number, from?: number): string {
  const total = comments.length;
  if (!total) return "Comments: none";
  const blocks = comments.map((c, i) => {
    const only = [...(c.visibility?.permittedGroups ?? []).map((g) => g.name), ...(c.visibility?.permittedUsers ?? []).map(person)];
    const seen = c.visibility?.$type === "LimitedVisibility" ? `, visible only to: ${cleanLine(only.join(", "))}` : "";
    return `[${i + 1}] ${person(c.author)}, ${when(c.created)}${c.updated ? " (edited)" : ""}${seen}:\n${shorten(plainText(c.text!).trim(), MAX_COMMENT)}`;
  });
  let first = from ? Math.min(from, total) - 1 : total;
  let last = from ? first : total;
  const fits = (i: number) => {
    if (!blocks[i]) return false;
    room -= blocks[i].length + 2;
    // the first one always fits, otherwise a long comment could never be read
    return room > 0 || first === last;
  };
  if (from) while (fits(last)) last++;
  else while (fits(first - 1)) first--;
  const all = last - first === total;
  const note = all ? "" : `, showing ${first + 1} to ${last}; read others with comments_from`;
  return `Comments (${total}${note}):\n${blocks.slice(first, last).join("\n\n")}`;
}

// ------------------------------------------------------------------ old tickets are HTML

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };

/** Texts are Markdown, except those from before YouTrack used it: they arrive as HTML. Read in one pass, so no text can make it slow. */
export function plainText(text: string): string {
  if (!/^\s*<div class="wiki text/.test(text)) return text;
  const out: string[] = [];
  /** open link: its address, and where its text begins in `out` */
  let link: { to: string; from: number } | null = null;
  let inPre = false;
  for (let pos = 0; pos < text.length; ) {
    const open = text.indexOf("<", pos);
    const close = open < 0 ? -1 : text.indexOf(">", open);
    if (close < 0) {
      out.push(text.slice(pos));
      break;
    }
    out.push(text.slice(pos, open));
    pos = close + 1;
    const tag = text.slice(open + 1, close);
    const name = tag.match(/^\/?\w+/)?.[0].toLowerCase() ?? "";
    if (name === "pre" || name === "/pre") {
      inPre = name === "pre";
      out.push("\n```\n");
    } else if (/^\/?code$/.test(name)) out.push(inPre ? "" : "`");
    else if (name === "li") out.push("\n- ");
    else if (/^(br|\/(p|div|h\d|tr|ul|ol|blockquote))$/.test(name)) out.push("\n");
    else if (name === "a") link = { to: /data-user-id/.test(tag) ? "" : (tag.match(/href="([^"]*)"/)?.[1] ?? ""), from: out.length };
    else if (name === "/a" && link) {
      if (link.to && out.slice(link.from).join("") !== link.to) out.push(` (${link.to})`);
      link = null;
    }
  }
  return out
    .join("")
    .replace(/&(#\d{1,7}|#x[\da-f]{1,6}|\w{1,10});/gi, (whole, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\n{3,}/g, "\n\n");
}
