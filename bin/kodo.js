#!/usr/bin/env node
// In the source checkout (development, `npm link`) run the TypeScript sources
// directly; in a release (Homebrew, npm) run the compiled dist/.
import { existsSync } from "node:fs";

const src = new URL("../src/index.ts", import.meta.url);
const dist = new URL("../dist/index.js", import.meta.url);
await import(existsSync(src) ? src.href : dist.href);
