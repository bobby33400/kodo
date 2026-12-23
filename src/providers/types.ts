/** What every provider has to offer, so the rest of kodo does not depend on which one is used. */
import type Anthropic from "@anthropic-ai/sdk";
import type { MessageParam } from "../session.ts";

/**
 * The conversation is always stored in Anthropic's message format (it is the
 * richer one: thinking blocks, fallbacks). Each provider translates it.
 */
export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type ToolSpec = Anthropic.Beta.Messages.BetaTool;

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "pause_turn" | "other";

export interface Completion {
  content: ContentBlock[];
  stopReason: StopReason;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** Callbacks for rendering the stream as it arrives. */
export interface StreamUI {
  thinkingStart(): void;
  thinking(delta: string): void;
  textStart(): void;
  text(delta: string): void;
  toolStart(name: string): void;
  notice(msg: string): void;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface CompleteArgs {
  model: string;
  effort: Effort;
  /** the user picked the effort (-e or /effort); otherwise it is only kodo's default */
  effortExplicit: boolean;
  system: string;
  tools: ToolSpec[];
  messages: MessageParam[];
}

export interface Provider {
  name: "anthropic" | "openai";
  /** provider id from the config / admin policy (undefined for built-in defaults) */
  id?: string;
  /** base URL every request goes to */
  readonly endpoint: string;
  /** shown to the user, e.g. "Firmen-KI" for a custom provider */
  label: string;
  defaultModel: string;
  /** Only the stand-in used while no model is set up has this: the reason why nothing can be sent. */
  missing?(): Error;
  /** `alive` is called with every piece that arrives, so a silent server can be told from a busy one. */
  complete(args: CompleteArgs, ui: StreamUI, signal: AbortSignal, alive?: () => void): Promise<Completion>;
  /** true for errors worth one automatic retry (dropped connection, unparseable tool JSON). */
  isRetryable(err: unknown): boolean;
  isAbort(err: unknown): boolean;
  describeError(err: unknown): string | null;
  /** Context window of the model in tokens, or null if unknown. */
  contextLimit(model: string): number | null;
  /** The request failed because the conversation no longer fits into the context window. */
  isContextOverflow(err: unknown): boolean;
  /** The model/endpoint cannot be reached or does not exist (connection, 404, 5xx, overloaded). */
  isUnavailable(err: unknown): boolean;
}
