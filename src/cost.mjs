// cost.mjs — token pricing, spend tracking, and a hard ceiling.
//
// The whole reason this harness exists in a shareable form: an agentic eval loop
// re-sends a large static prefix (system prompt + tool schemas) on EVERY turn. Without
// care that is the dominant cost. This module makes spend visible and bounded:
//   - PRICES: per-model $/Mtok, including cache read/write multipliers.
//   - estimateRunUsd(): a pre-flight projection so you confirm before spending.
//   - SpendTracker: accumulates real usage from each API response and throws the
//     moment a configured ceiling is crossed.
//
// Prices change. These are EDITABLE defaults — override per-model in your config's
// `prices` block, and verify against current Anthropic pricing before trusting the
// dollar figures. The token counts are exact regardless; only the $ conversion uses these.

// $ per 1M tokens. cacheWrite = first write of a cached prefix (~1.25x input),
// cacheRead = subsequent reads of it (~0.1x input). Verify against live pricing.
export const PRICES = {
  "claude-opus-4-8":    { in: 15,   out: 75,   cacheWrite: 18.75,  cacheRead: 1.5   },
  "claude-sonnet-4-6":  { in: 3,    out: 15,   cacheWrite: 3.75,   cacheRead: 0.3   },
  "claude-haiku-4-5":   { in: 1,    out: 5,    cacheWrite: 1.25,   cacheRead: 0.1   },
  "claude-fable-5":     { in: 5,    out: 25,   cacheWrite: 6.25,   cacheRead: 0.5   },
  // fallback used when a model id is unknown — deliberately pessimistic so estimates
  // never under-promise. Override in config if you run a different model.
  "__default__":        { in: 15,   out: 75,   cacheWrite: 18.75,  cacheRead: 1.5   },
};

export function priceFor(model, overrides = {}) {
  return overrides[model] || PRICES[model] || PRICES.__default__;
}

// Cost of one API response, given its `usage` object and the model's price row.
// Anthropic usage fields: input_tokens, output_tokens, cache_creation_input_tokens,
// cache_read_input_tokens. Missing fields default to 0.
export function usageUsd(usage = {}, price) {
  const inTok    = usage.input_tokens || 0;            // uncached input
  const outTok   = usage.output_tokens || 0;
  const writeTok = usage.cache_creation_input_tokens || 0;
  const readTok  = usage.cache_read_input_tokens || 0;
  return (
    (inTok    * price.in) +
    (outTok   * price.out) +
    (writeTok * price.cacheWrite) +
    (readTok  * price.cacheRead)
  ) / 1_000_000;
}

// Rough pre-flight projection BEFORE spending. Agentic loops grow context per turn,
// so we model a run as `turns` API calls whose prompt grows linearly from the static
// prefix. This is intentionally approximate (and assumes NO caching, i.e. the ceiling
// case) so the printed estimate is an upper bound you can sanity-check against.
export function estimateRunUsd({ model, turns, prefixTokens, growthPerTurn, outPerTurn, prices = {} }) {
  const price = priceFor(model, prices);
  let total = 0;
  for (let t = 0; t < turns; t++) {
    const promptTokens = prefixTokens + growthPerTurn * t;
    total += (promptTokens * price.in + outPerTurn * price.out) / 1_000_000;
  }
  return total;
}

export class SpendCeilingError extends Error {
  constructor(spent, ceiling) {
    super(`spend ceiling hit: $${spent.toFixed(2)} >= $${ceiling.toFixed(2)} — aborting before the next call`);
    this.name = "SpendCeilingError";
    this.spent = spent;
    this.ceiling = ceiling;
  }
}

// Accumulates real spend and tokens across the whole harness run. Call add() after
// every API response; call guard() BEFORE the next call to abort if over budget.
export class SpendTracker {
  constructor({ ceilingUsd = Infinity, prices = {} } = {}) {
    this.ceilingUsd = ceilingUsd;
    this.prices = prices;
    this.usd = 0;
    this.tokens = { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 };
    this.calls = 0;
  }
  add(model, usage = {}) {
    const price = priceFor(model, this.prices);
    this.usd += usageUsd(usage, price);
    this.tokens.in        += usage.input_tokens || 0;
    this.tokens.out       += usage.output_tokens || 0;
    this.tokens.cacheWrite += usage.cache_creation_input_tokens || 0;
    this.tokens.cacheRead  += usage.cache_read_input_tokens || 0;
    this.calls += 1;
    return this.usd;
  }
  // Throw if we're already at/over the ceiling. Called before each API request so a
  // runaway loop stops instead of burning past the budget.
  guard() {
    if (this.usd >= this.ceilingUsd) throw new SpendCeilingError(this.usd, this.ceilingUsd);
  }
  summary() {
    return { usd: this.usd, calls: this.calls, tokens: { ...this.tokens } };
  }
}
