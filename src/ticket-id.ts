/** IDs of YouTrack tickets (ABC-123) and articles (ABC-A-12), also in links. */
import { tr } from "./i18n.ts";

/** ABC-123 is a ticket, ABC-A-12 an article. */
const ID = /^([\p{L}\p{N}][\p{L}\p{N}_.-]*?)(-A)?-\d+$/iu;

/** The ID in a link to a ticket or article: behind "/issue/" or "/articles/", or elsewhere in the address. */
function idInLink(link: URL): string | undefined {
  const usual = link.pathname.match(/\/(?:issues?|articles|tickets)\/([^/]+)/)?.[1] ?? "";
  return [usual, ...link.searchParams.values(), ...link.pathname.split("/")].find((p) => ID.test(p));
}

const asLink = (text: string): URL | null => (/^https?:\/\//i.test(text) && URL.canParse(text) ? new URL(text) : null);

/** Short form for the screen: the ID instead of a whole link. */
export function ticketName(text: string): string {
  const link = asLink(text.trim());
  return (link && idInLink(link)) ?? text.trim().replace(/^[#@]/, "");
}

/** What is meant by an ID or a link. Throws an error with a hint if it is neither, or belongs to another server. */
export function parseId(text: string, url: string): { id: string; article: boolean } {
  const link = asLink(text.trim());
  if (link && link.origin !== new URL(url).origin) throw new Error(tr`Dieser Link gehört nicht zu ${new URL(url).host}: ${text}`);
  const id = ticketName(text);
  const m = id.match(ID);
  if (!m) throw new Error(tr`"${text}" ist keine Ticket-Nummer. Erwartet wird z. B. ABC-123, für Artikel ABC-A-12, oder ein Link.`);
  return { id, article: !!m[2] };
}

/** Is this an ID or a link to a ticket or article, and nothing else? */
export const isTicket = (text: string) => ID.test(ticketName(text));

/** "ABC" for ABC-123 */
export const projectOf = (id: string) => id.match(ID)?.[1]?.toUpperCase() ?? "";

/** Does a text name this ticket, by its ID or in a link? "ABC-12" is not in "ABC-123". */
export function namesTicket(text: string, id: string): boolean {
  const literal = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${literal}(?![\\p{N}]|-\\d)`, "iu").test(text);
}
