/** Setup assistant for YouTrack: address and token, tested before they are saved to ~/.kodo/config.json. */
import { tr } from "./i18n.ts";
import { askUser, type Agent, type AskInfo } from "./agent.ts";
import { keyVariables, loadConfig, updateUserConfig, type KodoConfig } from "./config.ts";
import { activePolicy } from "./policy.ts";
import { savePrefs } from "./prefs.ts";
import { actualSecret, cleanURL, isLocalURL, storedSecret } from "./setup.ts";
import { c, out } from "./ui.ts";
import { YouTrack, YouTrackError, youtrackAccess } from "./youtrack.ts";

const MAX_TRIES = 6;
const TEST_TIMEOUT_MS = 45_000;

/** Ask, test, save, and use it right away. Returns false if nothing was set up. */
export async function setupYouTrack(agent: Agent, root: string, config: KodoConfig): Promise<boolean> {
  const { opts } = agent;
  if (!opts.ask) throw new Error(tr`Die Einrichtung braucht ein Terminal.`);
  const ask = async (info: Partial<AskInfo> & { label: string; other: string }) => (await askUser(opts.ask!, { kind: "input", options: [], ...info }).catch(() => "")).trim();
  const cancelled = () => (out(c.gray(tr`Einrichtung abgebrochen, nichts gespeichert.\n`)), false);

  out(`\n${c.bold(tr`YouTrack einrichten`)}\n${c.gray(tr`kodo kann danach Tickets, Kommentare und Artikel lesen. Ändern kann es dort nichts.\n`)}`);
  const policy = activePolicy();
  if (policy && !policy.youtrack) return out(c.yellow(tr`Dein Admin hat YouTrack nicht freigegeben. Er kann es in der Richtlinie eintragen.\n`)), false;
  if (policy) out(c.gray(tr`Dein Admin hat ${policy.youtrack!.url} freigegeben. Es fehlt nur dein Token.\n`));

  let typed = config.youtrack?.url ?? "";
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    let addresses = [policy?.youtrack?.url ?? ""];
    if (!policy) {
      typed = await ask({ label: tr`Adresse von YouTrack`, initial: typed, other: tr`z. B. https://youtrack.example.com, ein Link zu einem Ticket geht auch` });
      if (!typed) return cancelled();
      try {
        addresses = possibleAddresses(typed);
      } catch (e) {
        out(c.red(`✖ ${(e as Error).message}\n`));
        continue;
      }
      if (addresses[0]!.startsWith("http:") && !isLocalURL(addresses[0]!)) {
        out(c.yellow(tr`⚠ http ist unverschlüsselt: Token und Tickets wären im Netz lesbar.\n`));
        const options = [{ key: "1", text: tr`Nein, andere Adresse` }, { key: "2", text: tr`Ja, ich weiß, was ich tue` }];
        if ((await ask({ label: tr`Trotzdem verwenden?`, options, other: tr`oder Nummer tippen` })) !== "2") continue;
      }
    }
    if (!tries) out(c.gray(tr`Token anlegen: in YouTrack auf dein Bild klicken → Profil → Account Security → New token. Als Service reicht „YouTrack“.\n`));
    const secret = await ask({ label: tr`Dein YouTrack-Token`, secret: true, other: tr`einfügen (wird verdeckt) oder env:NAME für eine Umgebungsvariable` });
    if (!secret) return cancelled();
    const token = actualSecret(secret);
    if (!token) {
      out(c.red(tr`✖ Die Variable ${secret.slice(4)} ist nicht gesetzt.\n`));
      continue;
    }
    const found = await connect(addresses, token);
    if ("problem" in found) {
      out(c.red(`✖ ${found.problem}\n`));
      continue;
    }
    await updateUserConfig((raw) => {
      raw.youtrack = { ...raw.youtrack, ...(policy ? {} : { url: found.url }), token: storedSecret(secret) };
    });
    savePrefs({ youtrack: true });
    await useSettings(agent, root, config);
    out(c.green(tr`✓ Fertig: angemeldet als ${found.user}. Gespeichert in ~/.kodo/config.json (nur für dich lesbar).\n`));
    out(c.gray(tr`Ausprobieren: „Lies ABC-123 und setze es um“. /youtrack zeigt deine offenen Tickets.\n`));
    return true;
  }
  return cancelled();
}

/**
 * Where YouTrack may be, from what was entered: often a link to a page inside
 * of it. It can be installed in a folder ("https://example.com/youtrack").
 */
export function possibleAddresses(text: string): string[] {
  const { origin, pathname } = new URL(cleanURL(text));
  const folder = pathname.split("/")[1];
  return [...new Set([...(folder ? [`${origin}/${folder}`] : []), origin, `${origin}/youtrack`])];
}

/** Try the addresses one after the other; they are all on the same server. */
async function connect(addresses: string[], token: string): Promise<{ url: string; user: string } | { problem: string }> {
  let last = "";
  for (const url of addresses) {
    out(c.gray(tr`Frage ${url} …\n`));
    try {
      const user = await new YouTrack({ url, token }, () => () => {}).user(AbortSignal.timeout(TEST_TIMEOUT_MS));
      if (user) return { url, user };
      last = tr`YouTrack erkennt den Token nicht.`;
    } catch (e) {
      const { message } = e as Error;
      if (!(e instanceof YouTrackError)) return { problem: message + (/ERR_SSL/.test(message) ? tr` Falls der Server kein https kann: Adresse mit http:// davor eingeben.` : "") };
      if (e.status === 401) return { problem: tr`YouTrack lehnt den Token ab.` };
      last = message;
    }
  }
  return { problem: last };
}

/** Read the settings again and use them for the next message. */
async function useSettings(agent: Agent, root: string, config: KodoConfig) {
  Object.assign(config, await loadConfig(root));
  const found = youtrackAccess(config);
  agent.opts.youtrack = "access" in found ? found.access : undefined;
  // commands must not see the variable with the token
  agent.opts.hiddenEnv = [...new Set([...(agent.opts.hiddenEnv ?? []), ...keyVariables(config)])];
  agent.refreshInstructions();
}
