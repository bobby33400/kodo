/**
 * Working with the list of messages. Messages and their parts are replaced,
 * never changed in place: /rewind keeps old lists, and the data-flow log
 * recognizes parts it has already seen by their identity.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { ContentBlock } from "../providers/types.ts";
import type { MessageParam } from "../session.ts";
import type { ImageInput } from "./types.ts";

export type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

/** Copy that can be extended without changing the original; the content parts stay the same objects. */
export function copyMessages(messages: MessageParam[]): MessageParam[] {
  return messages.map((m) => (Array.isArray(m.content) ? ({ ...m, content: [...m.content] } as MessageParam) : m));
}

/** Append user content, merging into a trailing user message. */
export function appendUser(messages: MessageParam[], content: MessageParam["content"]) {
  const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : (content ?? []);
  const last = messages.at(-1);
  if (last && last.role === "user") {
    const prev = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : (last.content ?? []);
    messages[messages.length - 1] = { ...last, content: [...prev, ...blocks] };
  } else {
    messages.push({ role: "user", content: blocks });
  }
}

/** A message of the user with its pictures. */
export const userContent = (text: string, images: ImageInput[]): MessageParam["content"] => [
  { type: "text", text },
  ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.media, data: i.data } })),
];

/** The written part of an answer, without thinking and tool calls. */
export const textOf = (content: ContentBlock[]) => content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");

export const toolCallsIn = (content: ContentBlock[]) => content.filter((b): b is ToolUse => b.type === "tool_use");

export const toolResult = (use: ToolUse, content: string, isError = false): ToolResult => ({
  type: "tool_result",
  tool_use_id: use.id,
  content,
  ...(isError ? { is_error: true } : {}),
});

/** Mode changes are announced as system messages in the middle of the conversation. */
export const isSystem = (m: MessageParam | undefined) => (m?.role as string) === "system";

/** Answer tool calls of a trailing assistant turn that never got results; providers insist on one for each call. */
export function closeDangling(messages: MessageParam[], note: string) {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant" || typeof last.content === "string") return;
  const open = toolCallsIn(last.content as ContentBlock[]);
  if (open.length) messages.push({ role: "user", content: open.map((use) => toolResult(use, note, true)) });
}

/** Take all pictures out. Returns false if there were none. */
export function removeImages(messages: MessageParam[]): boolean {
  let found = false;
  messages.forEach((m, i) => {
    if (!Array.isArray(m.content) || !m.content.some((b) => b.type === "image")) return;
    found = true;
    messages[i] = { ...m, content: m.content.filter((b) => b.type !== "image") } as MessageParam;
  });
  return found;
}

/**
 * Keep roughly the newer half of a conversation, starting at a plain user
 * message (not a tool result) so the history stays valid.
 */
export function dropOldestHalf(messages: MessageParam[]): MessageParam[] {
  const isPlainUser = (m: MessageParam) =>
    m.role === "user" && (typeof m.content === "string" || !(m.content ?? []).some((b) => b.type === "tool_result"));
  for (let i = Math.floor(messages.length / 2); i < messages.length; i++) {
    if (isPlainUser(messages[i]!)) {
      // thinking blocks belong to the full conversation; drop them from the shortened copy
      return messages.slice(i).map((m) =>
        m.role === "assistant" && typeof m.content !== "string"
          ? { ...m, content: (m.content ?? []).filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") }
          : m,
      );
    }
  }
  return [];
}
