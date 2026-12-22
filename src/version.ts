/** Version of this installation. KODO never asks a server for updates; an admin can announce one in the policy. */
import { tr } from "./i18n.ts";
import fs from "node:fs";
import type { Policy } from "./policy.ts";

export const VERSION = (JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** "0.10.0" is newer than "0.9.1": compared number by number. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map((n) => parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) > (y![i] ?? 0);
  return false;
}

/** Note for the user when the admin has announced a newer version, otherwise null. */
export function updateNote(policy: Policy | null): string | null {
  if (!policy?.latestVersion || !isNewer(policy.latestVersion, VERSION)) return null;
  return tr`KODO ${policy.latestVersion} ist verfügbar, du hast ${VERSION}. ${policy.updateInfo ?? ""}`.trim();
}
