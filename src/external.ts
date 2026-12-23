/** Things outside kodo: the user's own editor, pictures from the clipboard, dropped files. */
import { spawn } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { imageType } from "./files.ts";
import { tr } from "./i18n.ts";

/** Editors that return at once unless told to wait for the file to be closed. */
export function editorCommand(env: NodeJS.ProcessEnv = process.env): string {
  const cmd = (env.VISUAL || env.EDITOR || "vi").trim();
  const name = nodePath.basename(cmd.split(/\s+/)[0]!);
  return /^(code|code-insiders|codium|cursor|windsurf|subl|zed|mate|atom)$/.test(name) && !/\s(--wait|-w)\b/.test(cmd) ? `${cmd} --wait` : cmd;
}

/** Edit text in the user's editor. The file is private and deleted afterwards. Returns null if the editor failed. */
export async function editText(text: string): Promise<string | null> {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-edit-")); // readable only by the user
  const file = nodePath.join(dir, "message.md");
  try {
    await fs.writeFile(file, text, { mode: 0o600 });
    const ok = await new Promise<boolean>((resolve) => {
      const p = spawn("/bin/sh", ["-c", `${editorCommand()} "$1"`, "sh", file], { stdio: "inherit" });
      p.on("error", () => resolve(false));
      p.on("close", (code) => resolve(code === 0));
    });
    return ok ? (await fs.readFile(file, "utf8")).replace(/\n$/, "") : null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** A file dropped onto the terminal arrives as its path, quoted or with "\ " for spaces. */
export function droppedImage(pasted: string): string | null {
  const t = pasted.trim();
  if (!t || t.length > 1000 || t.includes("\n")) return null;
  const path = (/^(['"]).*\1$/.test(t) ? t.slice(1, -1) : t.replace(/\\(.)/g, "$1")).replace(/^file:\/\//, "");
  if (!nodePath.isAbsolute(path) || !imageType(path)) return null;
  return existsSync(path) && statSync(path).isFile() ? path : null;
}

/** Program for the clipboard of this computer. null = there is none to reach: over SSH it is on the other side, a server has none. */
export function clipboardProgram(env: NodeJS.ProcessEnv = process.env): { name: string; installed: boolean } | null {
  const names = env.SSH_CONNECTION ? [] : process.platform === "darwin" ? ["pbcopy"] : [...(env.WAYLAND_DISPLAY ? ["wl-copy"] : []), ...(env.DISPLAY ? ["xclip"] : [])];
  const folders = (env.PATH ?? "").split(":").filter(Boolean);
  const installed = names.find((name) => folders.some((d) => existsSync(nodePath.join(d, name))));
  return names.length ? { name: installed ?? names[0]!, installed: !!installed } : null;
}

/** What every PNG begins with. */
const PNG = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");

/** Save the picture in the clipboard to a private file. null = there is none. */
export async function clipboardImage(): Promise<string | null> {
  const file = nodePath.join(await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-image-")), "screenshot.png");
  // xclip hands out text as well when it is asked for a picture
  const isPicture = (await savePicture(file)) && (await fs.readFile(file).then((data) => data.subarray(0, PNG.length).equals(PNG), () => false));
  if (isPicture) {
    process.on("exit", () => rmSync(nodePath.dirname(file), { recursive: true, force: true }));
    return file;
  }
  await fs.rm(nodePath.dirname(file), { recursive: true, force: true });
  return null;
}

function savePicture(file: string): Promise<boolean> {
  const program = clipboardProgram();
  if (!program?.installed) return Promise.resolve(false);
  if (program.name === "pbcopy") {
    const script = ["set d to (the clipboard as «class PNGf»)", "set f to open for access (POSIX file (item 1 of argv)) with write permission", "write d to f", "close access f"];
    return start(["osascript", "-e", "on run argv", ...script.flatMap((l) => ["-e", l]), "-e", "end run", file]);
  }
  const paste = program.name === "wl-copy" ? "wl-paste --type image/png" : "xclip -selection clipboard -target image/png -out";
  return start(["/bin/sh", "-c", `${paste} > "$1"`, "sh", file]);
}

/**
 * Put text into the clipboard. "asked" = the terminal was asked to do it
 * (OSC 52), because no program can. Not every terminal does, and none says so.
 */
export async function toClipboard(text: string): Promise<"copied" | "asked" | "failed"> {
  const program = clipboardProgram();
  if (program?.installed && (await start(program.name === "xclip" ? ["xclip", "-selection", "clipboard"] : [program.name], text))) return "copied";
  if (!process.stdout.isTTY) return "failed";
  process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  return "asked";
}

/** What to add to "copied" when nobody can tell whether it worked. */
export const askedTerminal = () => tr`über das Terminal · kommt nichts an: /doctor`;

/** Run a small program, with `input` if it reads something. true = it worked. */
function start(command: string[], input = ""): Promise<boolean> {
  return new Promise((resolve) => {
    // without a UTF-8 locale pbcopy garbles umlauts
    const p = spawn(command[0]!, command.slice(1), { stdio: ["pipe", "ignore", "ignore"], timeout: 5000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}
