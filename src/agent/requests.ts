/**
 * The only way requests reach a model. Every request is checked against the
 * admin policy, shown to the user (where it goes, what is new in it) and
 * logged – also background work such as summarizing.
 */
import { tr } from "../i18n.ts";
import { describeFlow, type FlowRecord } from "../dataflow.ts";
import { activePolicy, checkRequest, PolicyError } from "../policy.ts";
import type { CompleteArgs, Completion, Provider, StreamUI } from "../providers/types.ts";
import { flowLine, waitingNote } from "../ui.ts";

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

/** Without anything from the server for so long, the user gets a note … */
const NOTE_AFTER_MS = 30_000;
/** … and after this time the request is given up. Models may think for minutes without sending anything. */
const STOP_AFTER_MS = 10 * 60_000;

/** Watches a request: `alive` has to be called with everything that arrives. */
class Watch {
  private last = Date.now();
  private noted = false;
  private timer: NodeJS.Timeout;
  private stop = new AbortController();
  readonly signal: AbortSignal;

  constructor(who: string, signal: AbortSignal, times: { note: number; stop: number }) {
    this.signal = AbortSignal.any([signal, this.stop.signal]);
    this.timer = setInterval(() => {
      const quiet = Date.now() - this.last;
      if (quiet >= times.stop) this.stop.abort();
      else if (quiet >= times.note && !this.noted) {
        this.noted = true;
        waitingNote(tr`${who} braucht lange, noch nichts angekommen`);
      }
    }, Math.min(1000, times.note));
  }

  alive = () => {
    this.last = Date.now();
    if (this.noted) waitingNote(null);
    this.noted = false;
  };

  /** true = given up because nothing came */
  get gaveUp() {
    return this.stop.signal.aborted;
  }

  end() {
    clearInterval(this.timer);
    if (this.noted) waitingNote(null);
  }
}

export class Requests {
  /** changed by tests only */
  static times = { note: NOTE_AFTER_MS, stop: STOP_AFTER_MS };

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
    const watch = new Watch(provider.label, signal, Requests.times);
    try {
      const answer = await provider.complete(args, ui, watch.signal, watch.alive);
      if (watch.gaveUp) throw new Error("timeout");
      record.delivered = true;
      received(answer.content);
      return answer;
    } catch (err) {
      if (watch.gaveUp && !signal.aborted) throw new UnavailableError(tr`${provider.label} hat ${Math.round(Requests.times.stop / 60_000)} Minuten lang nichts geschickt.`);
      throw explain(err, provider, signal);
    } finally {
      watch.end();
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
