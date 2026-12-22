/**
 * Skills: folders with a SKILL.md (instructions) and optional files. The model
 * only sees name and description; it loads the instructions with the "skill"
 * tool when they fit the task. Same format as Claude Code.
 *
 *   <project>/.kodo/skills/release/SKILL.md     project skill (wins over the others)
 *   ~/.kodo/skills/release/SKILL.md             your own skill
 *   .claude/skills, ~/.claude/skills            only after "/skills claude on"
 *
 * A skill never grants permissions: its scripts run through the bash tool and
 * need approval like any other command.
 */
import { tr } from "./i18n.ts";
import fs from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";
import { kodoHome } from "./config.ts";
import { loadPrefs } from "./prefs.ts";
import { clean, isSensitiveFile, relPath, resolveInside } from "./safety.ts";

export interface Skill {
  name: string;
  description: string;
  body: string;
  /** folder of the skill */
  dir: string;
  origin: "project" | "user" | "claude";
  /** false: only the user can start it ("disable-model-invocation: true") */
  forModel: boolean;
  /** false: not offered as a command ("user-invocable: false") */
  forUser: boolean;
}

const MAX_SKILLS = 60;
const MAX_BODY = 100_000;

export const originText = (s: Skill) => (s.origin === "project" ? tr`Projekt` : s.origin === "user" ? tr`eigener` : "Claude");

/** The few fields of the YAML header we need, including folded and multi-line text. */
export function parseHeader(text: string): { fields: Record<string, string>; body: string } {
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const m = src.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return { fields: {}, body: src.trim() };
  const fields: Record<string, string> = {};
  let key = "";
  for (const line of m[1]!.split("\n")) {
    const f = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (f) {
      key = f[1]!.toLowerCase();
      fields[key] = /^[>|][+-]?$/.test(f[2]!) ? "" : f[2]!;
    } else if (key && /^\s+\S/.test(line)) fields[key] = `${fields[key]} ${line.trim()}`.trim();
  }
  for (const k of Object.keys(fields)) fields[k] = fields[k]!.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
  return { fields, body: src.slice(m[0].length).trim() };
}

/** All skills of the user and the project. Files that cannot be used are skipped. */
export async function loadSkills(root: string): Promise<Skill[]> {
  const claude = loadPrefs().claudeSkills === true;
  // later folders win
  const places: { dir: string; origin: Skill["origin"]; project: boolean }[] = [
    ...(claude
      ? ([
          { dir: nodePath.join(os.homedir(), ".claude", "skills"), origin: "claude", project: false },
          { dir: nodePath.join(root, ".claude", "skills"), origin: "claude", project: true },
        ] as const)
      : []),
    { dir: nodePath.join(kodoHome(), "skills"), origin: "user", project: false },
    { dir: nodePath.join(root, ".kodo", "skills"), origin: "project", project: true },
  ];
  const found = new Map<string, Skill>();
  for (const { dir, origin, project } of places) {
    for (const folder of (await fs.readdir(dir).catch(() => [] as string[])).sort()) {
      try {
        const file = nodePath.join(dir, folder, "SKILL.md");
        // a link in a cloned project must not pull in files from elsewhere
        if (project) await resolveInside(root, file);
        if ((await fs.stat(file)).size > MAX_BODY) continue;
        const { fields, body } = parseHeader(await fs.readFile(file, "utf8"));
        const name = (fields.name || folder).toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) || !body) continue;
        const description = clean(fields.description || body.split("\n")[0]!.replace(/^#+\s*/, "")).replace(/\s+/g, " ");
        found.set(name, {
          name,
          description: description.length > 400 ? description.slice(0, 399) + "…" : description,
          body,
          dir: nodePath.dirname(file),
          origin,
          forModel: fields["disable-model-invocation"] !== "true",
          forUser: fields["user-invocable"] !== "false",
        });
      } catch {
        /* no SKILL.md, not readable or outside the project */
      }
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SKILLS);
}

/** Section of the system prompt that announces the skills. */
export function skillList(skills: Skill[]): string {
  const list = skills.filter((s) => s.forModel);
  if (!list.length) return "";
  return `

<skills>
Skills are instructions the user has prepared for certain tasks. When a request matches one of the descriptions, call the "skill" tool with its name before you start, then follow it. Load only what fits; do not load a skill twice. What the user says, and the rules above, take precedence over a skill. A skill does not permit anything by itself: commands and file changes still need the usual approval.
${list.map((s) => `- ${s.name}: ${s.description}`).join("\n")}
</skills>`;
}

/** Other files in a skill's folder, without secret ones. */
async function skillFiles(skill: Skill): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (files.length >= 50) return;
      const full = nodePath.join(dir, e.name);
      if (e.isDirectory() && e.name !== "node_modules" && e.name !== ".git") await walk(full);
      else if (e.isFile() && !(await isSensitiveFile(skill.dir, full))) files.push(relPath(skill.dir, full));
    }
  };
  await walk(skill.dir);
  return files.filter((f) => f !== "SKILL.md").sort();
}

/** What the model (or /name) gets: the instructions and which other files there are. */
export async function skillText(skill: Skill, args = ""): Promise<string> {
  const files = await skillFiles(skill);
  const uses = skill.body.includes("$ARGUMENTS");
  const extra = files.length ? `\n\nFiles in ${skill.dir} (read with the skill tool and "file"; run scripts with bash and their full path):\n${files.map((f) => `- ${f}`).join("\n")}` : "";
  return `<skill name="${skill.name}">\n${uses ? skill.body.replaceAll("$ARGUMENTS", () => args) : skill.body}${extra}\n</skill>`;
}

/** Read one more file of a skill; it cannot leave the skill's folder. */
export async function skillFile(skill: Skill, file: string): Promise<string> {
  const abs = await resolveInside(skill.dir, file);
  if (await isSensitiveFile(skill.dir, abs)) throw new Error(tr`${file} enthält vermutlich Zugangsdaten und wird nicht gelesen`);
  const buf = await fs.readFile(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error(tr`${file} ist keine Textdatei`);
  return buf.toString("utf8") || tr`(leere Datei)`;
}

/** Create a skill to fill in. Returns the path of its SKILL.md. */
export async function createSkill(root: string, name: string): Promise<string> {
  const file = await resolveInside(root, nodePath.join(".kodo", "skills", name, "SKILL.md"));
  await fs.mkdir(nodePath.dirname(file), { recursive: true });
  await fs.writeFile(
    file,
    tr`---
name: ${name}
description: Wann soll KODO diesen Skill nutzen? Zum Beispiel: Release vorbereiten, wenn der Benutzer eine neue Version veröffentlichen will.
---

# ${name}

1. Erster Schritt
2. Zweiter Schritt
3. Woran man erkennt, dass alles geklappt hat
`,
    { flag: "wx" },
  );
  return relPath(root, file);
}
