/** Things outside kodo: the user's own editor, pictures from the clipboard, dropped files. */
import { execFile, spawn } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { imageType } from "./files.ts";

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

/** Save the picture in the clipboard (macOS) to a private file. null = there is none. */
export async function clipboardImage(): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  const file = nodePath.join(await fs.mkdtemp(nodePath.join(os.tmpdir(), "kodo-image-")), "screenshot.png");
  const script = ['set d to (the clipboard as «class PNGf»)', "set f to open for access (POSIX file (item 1 of argv)) with write permission", "write d to f", "close access f"];
  const ok = await new Promise<boolean>((resolve) => {
    execFile("osascript", ["-e", "on run argv", ...script.flatMap((l) => ["-e", l]), "-e", "end run", file], { timeout: 5000 }, (e) => resolve(!e));
  });
  if (ok && existsSync(file) && statSync(file).size) {
    process.on("exit", () => rmSync(nodePath.dirname(file), { recursive: true, force: true }));
    return file;
  }
  await fs.rm(nodePath.dirname(file), { recursive: true, force: true });
  return null;
}

/** Put text into the clipboard. Over SSH the terminal is asked to do it (OSC 52), because the clipboard is on the other side. */
export async function toClipboard(text: string): Promise<boolean> {
  const viaTerminal = () => {
    if (!process.stdout.isTTY) return false;
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
    return true;
  };
  if (process.env.SSH_CONNECTION) return viaTerminal();
  const cmd = process.platform === "darwin" ? ["pbcopy"] : process.env.WAYLAND_DISPLAY ? ["wl-copy"] : ["xclip", "-selection", "clipboard"];
  return new Promise((resolve) => {
    // without a UTF-8 locale pbcopy garbles umlauts
    const p = spawn(cmd[0]!, cmd.slice(1), { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
    p.stdin.on("error", () => {});
    p.stdin.end(text);
  });
}
