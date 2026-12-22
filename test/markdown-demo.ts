// Streams sample Markdown in random small chunks through the renderer (visual check).
// Usage: node test/markdown-demo.ts
import { MarkdownStream } from "../src/markdown.ts";

const sample = `# Überschrift
Das ist **fett**, das *kursiv*, das \`code\` und ein [Link](https://example.com).

## Liste
- erster Punkt mit \`inline code\`
- zweiter Punkt, der so lang ist, dass er im Terminal garantiert in die nächste Zeile umbrechen muss, wirklich lang
  - eingerückt
1. eins
2. zwei
- [x] erledigt
- [ ] offen

> Ein Zitat mit **Betonung**

| Fall | gesendet |
|---|---|
| ohne \`-e\` | nichts |
| \`-e max\`, Server bis high | max → xhigh → high |

\`\`\`ts
const x = 1; // **kein** Markdown hier
\`\`\`
---
Ende ohne Zeilenumbruch`;

const md = new MarkdownStream((s) => process.stdout.write(s), true);
let i = 0;
let seed = 7;
const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
while (i < sample.length) {
  const n = 1 + Math.floor(rand() * 12);
  md.push(sample.slice(i, i + n));
  i += n;
  await new Promise((r) => setTimeout(r, 3));
}
md.flush();
process.stdout.write("\n");
