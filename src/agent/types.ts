/** Types shared by the agent, the commands and both interfaces. */
import type { PermissionRules } from "../permissions.ts";
import type { Provider } from "../providers/types.ts";
import type { MessageParam } from "../session.ts";
import type { YouTrackAccess } from "../youtrack.ts";

export type Mode = "build" | "plan";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentOptions {
  provider: Provider;
  model: string;
  effort: Effort;
  /** the user chose the effort explicitly (only then is it sent to OpenAI-compatible servers) */
  effortExplicit?: boolean;
  autoApprove: boolean;
  /** Ask the user a question; resolves with their answer. Undefined = non-interactive. */
  ask?: (question: string, info: AskInfo) => Promise<string>;
  /** shell commands that run without asking / never run */
  rules?: PermissionRules;
  /** commands to run after file changes; failures go back to the model */
  checks?: string[];
  /** names of environment variables that hold provider keys (never passed to commands) */
  hiddenEnv?: string[];
  /** variables that look secret but may be passed to commands */
  passEnv?: string[];
  /** own formatters: file pattern -> command */
  formatters?: Record<string, string>;
  /** the user has named the folder explicitly (-d), so there is no question about it */
  anyFolder?: boolean;
  /** where tickets can be read; undefined = not set up, or not allowed by the admin */
  youtrack?: YouTrackAccess;
  /** may this model of this provider be used? (for sub-agents with their own model) */
  modelAllowed?: (provider: string | undefined, model: string) => boolean;
}

/** A message ready to send: what the user typed, and the text with attachments. */
export interface Prepared {
  typed: string;
  text: string;
  images: ImageInput[];
}

export interface Task {
  title: string;
  status: "pending" | "in_progress" | "done";
  /** part of the work it belongs to, named by the model, e.g. "Umsetzung" */
  phase?: string;
}

export interface ImageInput {
  name: string;
  media: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  /** base64 */
  data: string;
}

/** One message of the user and the state before it, for /rewind. */
export interface Turn {
  /** what the user typed */
  text: string;
  /** where it starts in the full-screen transcript */
  mark?: number;
  undoDepth: number;
  before: { messages: MessageParam[]; modeSent: Mode | null; contextTokens: number; contextEstimated: boolean; pending: string[]; title: string };
}

export interface AskInfo {
  /** short title, e.g. "Bash ausführen?" */
  label: string;
  /** answers to choose from */
  options: { key: string; text: string }[];
  /** what typing something else means, e.g. "oder Feedback tippen" */
  other: string;
  /** approval (default) of an action, a question, or plain text input */
  kind?: "approval" | "question" | "input";
  /** hide what is typed (API keys) */
  secret?: boolean;
  /** text to start with in the input box */
  initial?: string;
  /** typing narrows down the options */
  filter?: boolean;
  signal?: AbortSignal;
}

export const TASK_MARK: Record<Task["status"], string> = { pending: "○", in_progress: "◐", done: "✓" };
