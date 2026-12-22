/** "@" in a message: suggesting project files, and attaching files, folders, line ranges and pictures. */
import { count, tr } from "./i18n.ts";
import fs from "node:fs/promises";
import nodePath from "node:path";
import { projectFiles } from "./tools.ts";
import { cleanLine, resolveInside, isSensitiveFile } from "./safety.ts";
import type { Suggestion } from "./menu.ts";
import type { ImageInput } from "./agent.ts";

const MAX_ATTACH_BYTES = 200_000;
const MAX_IMAGE_BYTES = 5_000_000;
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" } as const;

export class ImageError extends Error {}

export const imageType = (path: string) => IMAGE_TYPES[(path.split(".").at(-1) ?? "").toLowerCase() as keyof typeof IMAGE_TYPES];

/** Read a picture and check that it is one. Throws ImageError with a message for the user. */
export async function loadImage(path: string): Promise<ImageInput> {
  const buf = await fs.readFile(path);
  const name = path.split("/").at(-1)!;
  // go by the content: a renamed file would be rejected by the provider
  const media =
    buf.subarray(0, 4).toString("latin1") === "\x89PNG" ? "image/png"
    : buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg"
    : buf.subarray(0, 4).toString("latin1") === "GIF8" ? "image/gif"
    : buf.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp"
    : null;
  if (!media) throw new ImageError(tr`${name} ist kein lesbares Bild (PNG, JPEG, GIF oder WebP).`);
  if (buf.length > MAX_IMAGE_BYTES) throw new ImageError(tr`${name} ist zu groß (${Math.round(buf.length / 1e6)} MB, höchstens 5 MB).`);
  return { name, media, data: buf.toString("base64") };
}

/** Project file list for "@" completion, refreshed in the background. */
export class FileIndex {
  private files: string[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Read the list of files again; calls while it is loading share the result. */
  refresh(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const list: string[] = [];
      for await (const f of projectFiles(this.root)) {
        list.push(nodePath.relative(this.root, f).split(nodePath.sep).join("/"));
        if (list.length >= 20_000) break;
      }
      this.files = list.sort();
      this.loadedAt = Date.now();
    })().finally(() => (this.loading = null));
    return this.loading;
  }

  /** Suggestions for an "@token" at the end of the line. */
  suggest(line: string): { items: Suggestion[]; from: number } | null {
    const m = line.match(/(?:^|\s)@([^\s]*)$/);
    if (!m) return null;
    if (Date.now() - this.loadedAt > 15_000) void this.refresh();
    const q = m[1]!.toLowerCase();
    const scored = this.files
      .map((f) => {
        const lower = f.toLowerCase();
        const base = lower.slice(lower.lastIndexOf("/") + 1);
        const score = base.startsWith(q) ? 0 : lower.startsWith(q) ? 1 : lower.includes(q) ? 2 : -1;
        return { f, score };
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score || a.f.length - b.f.length)
      .slice(0, 50);
    if (!scored.length) return null;
    return {
      items: scored.map(({ f }) => ({ value: "@" + f, label: cleanLine(f) })),
      from: line.length - m[1]!.length - 1,
    };
  }
}

const tooBig = (path: string, size: number) => tr`<file path="${path}">(zu groß zum Anhängen: ${size} Bytes – bei Bedarf mit read_file in Teilen lesen)</file>`;

/**
 * Attach files mentioned as "@path" to the message. Returns the text to send
 * and the list of attached paths (to show the user).
 */
export async function expandMentions(
  root: string,
  text: string,
  /** false for text the user did not type (command files): secret files are then not attached */
  typed = true,
): Promise<{ text: string; attached: string[]; missing: string[]; secret: string[]; images: ImageInput[] }> {
  const images: ImageInput[] = [];
  const secret: string[] = [];
  const attached: string[] = [];
  const missing: string[] = [];
  const blocks: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)@([^\s]+)/g)) {
    const mention = m[1]!.replace(/[.,;:!?)]+$/, "");
    if (seen.has(mention)) continue;
    seen.add(mention);
    let rel = mention;
    try {
      let abs = await resolveInside(root, rel);
      // "@src/app.ts#20-45" (or #L20-L45): only these lines, unless a file is really called that
      const range = rel.match(/^(.+)#L?(\d+)(?:-L?(\d+))?$/);
      const lines = range && !(await fs.stat(abs).catch(() => null)) ? { from: Number(range[2]), to: Number(range[3] ?? range[2]) } : null;
      if (lines) abs = await resolveInside(root, (rel = range![1]!));
      if (await isSensitiveFile(root, abs)) {
        secret.push(rel);
        if (!typed) continue;
      }
      const st = await fs.stat(abs);
      if (lines) {
        const all = (await fs.readFile(abs, "utf8")).replace(/\n$/, "").split("\n");
        const to = Math.min(lines.to, all.length);
        if (lines.from < 1 || lines.from > to) {
          missing.push(tr`${mention} (die Datei hat ${count(all.length, tr`Zeile`, tr`Zeilen`)})`);
          continue;
        }
        const part = all.slice(lines.from - 1, to).map((l, i) => `${lines.from + i}\t${l}`).join("\n");
        blocks.push(Buffer.byteLength(part) > MAX_ATTACH_BYTES ? tooBig(rel, part.length) : `<file path="${rel}" lines="${lines.from}-${to}">\n${part}\n</file>`);
        attached.push(`${rel}#${lines.from}-${to}`);
        continue;
      }
      if (st.isFile() && imageType(abs)) {
        images.push(await loadImage(abs));
        attached.push(rel);
        continue;
      }
      if (st.isDirectory()) {
        const entries = await fs.readdir(abs, { withFileTypes: true });
        blocks.push(`<directory path="${rel}">\n${entries.map((e) => (e.isDirectory() ? e.name + "/" : e.name)).join("\n")}\n</directory>`);
      } else if (st.size > MAX_ATTACH_BYTES) {
        blocks.push(tooBig(rel, st.size));
      } else {
        blocks.push(`<file path="${rel}">\n${await fs.readFile(abs, "utf8")}\n</file>`);
      }
      attached.push(rel);
    } catch (e) {
      if (e instanceof ImageError) throw e;
      missing.push(mention);
    }
  }
  return { text: blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text, attached, missing, secret, images };
}
