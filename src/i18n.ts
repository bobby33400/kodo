/**
 * German and English texts. Texts are written in German in the code, marked
 * with tr`…`; en.ts holds the English version of each. A test makes sure none
 * is missing.
 */
import { en } from "./en.ts";

export type Language = "de" | "en";
export const LANGUAGES: Record<Language, string> = { de: "Deutsch", en: "English" };

let lang: Language = "de";

export const language = () => lang;

export function setLanguage(l: string | undefined): boolean {
  if (l !== "de" && l !== "en") return false;
  lang = l;
  return true;
}

/** "1 Datei", "3 Dateien" */
export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** tr`Datei ${name} fehlt` – looked up as "Datei {0} fehlt". */
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  const key = parts.reduce((s, p, i) => s + (i ? `{${i - 1}}` : "") + p, "");
  if (lang === "en" && en[key] !== undefined) return en[key].replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
  return parts.reduce((s, p, i) => s + (i ? String(values[i - 1]) : "") + p, "");
}
