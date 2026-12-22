/** Counting tokens and estimating what they cost. */
import { tr } from "../i18n.ts";
import type { Completion } from "../providers/types.ts";

export type Usage = Completion["usage"];

// $ per million tokens (input, output, cache read). Cache writes are 1.25× input.
const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-fable-5-2": [8, 40, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
};

const none = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export class UsageMeter {
  total = none();
  /** the same per model, because each has its own price */
  private byModel = new Map<string, Usage>();

  reset() {
    this.total = none();
    this.byModel.clear();
  }

  add(used: Usage, model: string) {
    const own = this.byModel.get(model) ?? none();
    this.byModel.set(model, own);
    for (const sum of [this.total, own]) for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) sum[k] += used[k];
  }

  /** Estimated cost in USD, or null when the price of a used model is unknown. `model` is the current one. */
  costUsd(model: string): number | null {
    if (!PRICES[model] && !this.byModel.size) return null;
    let usd = 0;
    for (const [name, u] of this.byModel) {
      const p = PRICES[name];
      if (!p) return null;
      usd += (u.input * p[0] + u.cacheWrite * p[0] * 1.25 + u.cacheRead * p[2] + u.output * p[1]) / 1e6;
    }
    return usd;
  }

  /** e.g. "12000 in (8000 aus Cache) · 900 out · ≈ $0.0421" */
  text(model: string): string {
    const u = this.total;
    const tokens = tr`${u.input + u.cacheRead + u.cacheWrite} in (${u.cacheRead} aus Cache) · ${u.output} out`;
    const usd = this.costUsd(model);
    return usd === null ? tokens : `${tokens} · ≈ $${usd.toFixed(4)}`;
  }
}

/** 940 → "940", 62_300 → "62k", 1_000_000 → "1M" */
export function fmtTokens(n: number): string {
  return n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;
}
