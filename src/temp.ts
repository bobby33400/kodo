/**
 * Temporary folders. They can hold the user's code, drafts and pictures, so
 * they are readable only by the user and gone when kodo ends, even if the
 * window is closed in the middle of something.
 */
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

const folders = new Set<string>();
process.on("exit", () => {
  for (const dir of folders) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* the next one still has to go */
    }
  }
});

/** A new, empty folder. `purpose` becomes part of its name. */
export function tempFolder(purpose: string): string {
  const dir = mkdtempSync(nodePath.join(os.tmpdir(), `kodo-${purpose}-`));
  folders.add(dir);
  return dir;
}

export async function removeFolder(dir: string) {
  await fs.rm(dir, { recursive: true, force: true });
  folders.delete(dir);
}
