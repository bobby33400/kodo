/** Shows an answer of the model while it arrives: thinking, text, and which tool call is coming. */
import { tr } from "../i18n.ts";
import { MarkdownStream } from "../markdown.ts";
import type { StreamUI } from "../providers/types.ts";
import { clean } from "../safety.ts";
import { activity, c, hasActivityBar, out, section, toolLabel } from "../ui.ts";

export class AnswerView implements StreamUI {
  private markdown = new MarkdownStream(out);
  /** something was written, so the line has to be ended */
  private written = false;
  private inThinking = false;

  thinkingStart() {
    this.markdown.flush();
    this.inThinking = true;
    out("\n");
    section("thinking");
    activity(tr`denkt nach`);
    out(c.gray("✻ "));
  }

  thinking(delta: string) {
    out(c.italic(c.gray(clean(delta))));
    this.written = true;
  }

  textStart() {
    this.markdown.flush();
    if (this.inThinking) out("\n");
    this.inThinking = false;
    section("assistant");
    activity(tr`schreibt`);
    out("\n");
  }

  text(delta: string) {
    this.markdown.push(clean(delta));
    this.written = true;
  }

  toolStart(name: string) {
    this.markdown.flush();
    this.inThinking = false;
    activity(tr`bereitet ${toolLabel(name)} vor`);
    // without a status bar, show progress in the output
    if (!hasActivityBar()) out(c.gray(`\n… ${name}`));
  }

  notice(message: string) {
    this.markdown.flush();
    section("plain");
    out(c.yellow(`\n${message}\n`));
  }

  /** The request failed: show what is left, an error message follows. */
  failed() {
    this.markdown.flush();
  }

  /** The answer is complete. */
  end() {
    this.markdown.flush();
    if (this.written) out("\n");
    section("plain");
  }
}
