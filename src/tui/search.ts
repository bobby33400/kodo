/** Ctrl+F: searching the conversation. The input box holds the search text meanwhile. */
import type { Hit } from "../transcript.ts";
import type { Tui } from "../tui.ts";
import type { Key } from "./keys.ts";

export class Search {
  hits: Hit[] = [];
  /** which hit is shown, -1 = none */
  at = -1;
  private ui: Tui;

  constructor(ui: Tui) {
    this.ui = ui;
  }

  /** The search text changed: find again and show the newest hit. */
  update() {
    this.hits = this.ui.transcript.find(this.ui.input.text);
    this.at = this.hits.length - 1;
    this.show();
  }

  /** Enter and ↑ go to older hits, ↓ to newer ones, Esc ends. false = the key edits the search text. */
  handleKey(key: Key): boolean {
    switch (key.name) {
      case "escape":
        this.ui.endSearch();
        return true;
      case "return":
      case "up":
        this.step(-1);
        return true;
      case "down":
        this.step(1);
        return true;
      default:
        return key.name === "tab";
    }
  }

  private step(by: -1 | 1) {
    const n = this.hits.length;
    if (!n) return;
    this.at = (this.at + by + n) % n;
    this.show();
  }

  private show() {
    const hit = this.hits[this.at];
    if (!hit) return;
    const { ui } = this;
    const row = ui.transcript.reveal(hit, ui.input.text, ui.mainWidth, ui.accent);
    // a third of the way down, so the text around it is visible as well
    ui.scrollTo(hit.line, Math.floor(ui.viewportHeight() / 3) - row);
  }
}
