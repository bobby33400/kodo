/**
 * The only way requests reach a model. Every request is checked against the
 * admin policy, shown to the user (where it goes, what is new in it) and
 * logged – also background work such as summarizing.
 */
import { tr } from "../i18n.ts";
import { describeFlow, type FlowRecord } from "../dataflow.ts";
import { activePolicy, checkRequest, PolicyError } from "../policy.ts";
import type { CompleteArgs, Completion, Provider, StreamUI } from "../providers/types.ts";
import { flowLine } from "../ui.ts";

/** The chosen model could not be reached. The request is not sent anywhere else. */
export class UnavailableError extends Error {
  detail: string;
  constructor(detail: string) {
    super(tr`Modell nicht verfügbar. Die Anfrage wurde nicht weitergeleitet.`);
    this.name = "UnavailableError";
    this.detail = detail;
  }
}

/** For requests whose answer is not shown while it arrives. */
export const SILENT: StreamUI = {
  thinkingStart() {},
  thinking() {},
  textStart() {},
  text() {},
  toolStart() {},
  notice() {},
};

export interface RequestInfo {
  purpose: FlowRecord["purpose"];
  /** name of the sub-agent that asks */
  who?: string;
  /** the system prompt, for the log: `id` recognizes it, `contents` is what of the project is in it. Without it, it is not mentioned. */
  prompt?: { id: object; contents: string[] };
  /** where the data flow is shown; normally a line in the conversation */
  show?: (record: FlowRecord) => void;
}

export class Requests {
  /** every request of this run (memory only, never written to disk) */
  log: FlowRecord[] = [];
  /** per destination: message parts it has already received (to tell what is new) */
  private sentTo = new Map<string, WeakSet<object>>();

  /** Send one request. An unreachable model is a clear stop – there is no fallback to another one. */
  async send(provider: Provider, args: CompleteArgs, ui: StreamUI, signal: AbortSignal, info: RequestInfo): Promise<Completion> {
    const policy = activePolicy();
    if (policy) checkRequest(policy, provider.id, provider.endpoint, args.model);

    const { record, received } = this.record(provider, args, info);
    (info.show ?? flowLine)(record);
    try {
      const answer = await provider.complete(args, ui, signal);
      record.delivered = true;
      received(answer.content);
      return answer;
    } catch (err) {
      throw explain(err, provider, signal);
    }
  }

  /** Add the request to the log. `received` is called once it has arrived: only then its parts count as known there. */
  private record(provider: Provider, args: CompleteArgs, { purpose, who, prompt }: RequestInfo) {
    const sent = this.sentTo.get(provider.endpoint) ?? new WeakSet<object>();
    this.sentTo.set(provider.endpoint, sent);
    const { record, parts } = describeFlow({
      purpose,
      who,
      target: provider.label,
      endpoint: provider.endpoint,
      model: args.model,
      system: args.system,
      includeSystem: !!prompt && !sent.has(prompt.id),
      ruleFiles: prompt?.contents ?? [],
      messages: args.messages,
      sent,
    });
    this.log.push(record);
    const received = (answer: object[]) => {
      for (const part of [...parts, ...answer, ...(prompt ? [prompt.id] : [])]) sent.add(part);
    };
    return { record, received };
  }
}

/** Turn what a provider throws into errors with a clear meaning. */
function explain(err: unknown, provider: Provider, signal: AbortSignal): unknown {
  const blocked = findPolicyError(err);
  if (blocked) return blocked;
  if (provider.isAbort(err) || signal.aborted || !provider.isUnavailable(err)) return err;
  return new UnavailableError(provider.describeError(err) ?? (err as Error)?.message ?? String(err));
}

/** The SDKs wrap errors thrown by fetch (our policy guard) as connection errors. */
function findPolicyError(err: unknown): PolicyError | null {
  for (let e: unknown = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof PolicyError) return e;
  }
  return null;
}
