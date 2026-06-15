# mcp-tooluse-eval

**Does a model actually pick the right tools and finish a multi-step task against your MCP server?**
This is a small, cheap, *bounded* harness to find out — and to A/B whether changing your tool
names and descriptions makes a measurable difference, especially for smaller models.

It drives a fixed task prompt through a real MCP server's tools via the Anthropic Messages API,
N times per model "arm", and scores each run with a pluggable scorer. You get per-arm pass-rates
plus the exact tokens and dollars spent.

```
Arm A — claude-sonnet-4-6  (n=3)
  completed      3/3
  enriched       3/3
  noStalls       3/3
  MEAN SCORE     3.00

Arm B — claude-haiku-4-5   (n=9)
  completed      2/9      ← the cheap model abandons most builds at step one
  noStalls       9/9      ← yet "passed" stalls: it abandoned without asking
  MEAN SCORE     1.44
── spend ──
  TOTAL: $1.63 of $6.00 ceiling   (3M cache-read tokens vs ~1.3k uncached)
```

(Real output from the Voygent example. A one-paragraph instruction change then lifts Haiku to 5/9, and
injecting "keep going" to 7/9 — see [`examples/voygent/FINDINGS.md`](examples/voygent/FINDINGS.md).)

## Why this exists (and why it won't surprise you with a bill)

An agentic eval loop re-sends a large static prefix — the system prompt **plus every tool schema** —
on *every* turn. A naive loop re-bills that prefix 20–30× per run. The first real run of the
predecessor to this harness cost ~$60 before anyone noticed. This version is built so that never
happens to you:

- **Prompt caching** on the static prefix (system + tool schemas), so it's billed once and read at
  ~10% cost thereafter. Typically cuts input cost 60–90%.
- **`--dry-run` cost pre-flight** prints a projected upper bound before spending a cent.
- **Hard `--max-spend` ceiling** aborts the run the instant real spend crosses your limit.
- **Token + dollar accounting** in every report — cost is a first-class output, not a surprise.

## Quick start

```bash
git clone https://github.com/iamneilroberts/mcp-tooluse-eval && cd mcp-tooluse-eval
cp .env.example .env        # fill in ANTHROPIC_API_KEY and your MCP server's bearer
npm test                    # 16 scorer unit tests, zero dependencies

# project the cost without spending anything:
node src/run.mjs --config examples/voygent/config.json --dry-run

# one run, first arm only — a connector smoke test:
node src/run.mjs --config examples/voygent/config.json --smoke

# the real thing, bounded to $5:
node src/run.mjs --config examples/voygent/config.json --repeats 3 --max-spend 5
```

No build step, no `npm install` needed to run (Node 18+; tests use the built-in runner).

## How it works

1. **`initialize` + `tools/list`** against your MCP server. By default the system prompt is seeded
   with the server's *own* `instructions` from the initialize response — so you measure your real
   product's behavior, not a bare model.
2. For each arm × repeat, **a minimal multi-turn host loop** lets the model call your tools until it
   stops or hits `maxTurns`, recording every assistant turn and every tool call.
3. **A pluggable scorer** (a pure function over the run-log) grades each run. Scoring reads the
   **tool-call log**, never the model's prose — "I added the hotels" doesn't count; the `tools/call`
   must show it.
4. **Report**: per-arm pass-rate for each dimension, mean score, and total spend. Raw transcripts are
   written to a gitignored `results/` dir for spot-checking.

## Configuration

A run is one JSON config (see [`examples/voygent/config.json`](examples/voygent/config.json)):

| key | meaning |
|-----|---------|
| `mcpUrl` | your MCP StreamableHTTP endpoint |
| `authEnv` | name of the env var holding the bearer token for that server |
| `prompt` / `promptFile` | the fixed task prompt, pasted verbatim every run |
| `scorer` | path to your scorer module (`scoreRun` + `DIMENSIONS`) |
| `arms` | `[{id, model}]` — the models to compare (strong vs cheap) |
| `repeats` | runs per arm (n=3 is a floor; n≥9 for a real signal) |
| `maxTurns`, `maxTokens` | per-run loop and per-call output caps |
| `maxSpendUsd` | hard ceiling; the run aborts when real spend reaches it |
| `cache` | prompt caching on/off (default on) |
| `systemOverride` | optional — replace the server's instructions with your own system text |
| `prices` | optional per-model `{in,out,cacheWrite,cacheRead}` $/Mtok overrides |
| `estimate` | rough token sizes used only by the `--dry-run` projection |

## Writing a scorer

Scoring is domain-specific, so it's pluggable. A scorer exports `DIMENSIONS` (the boolean dimension
names) and a pure `scoreRun(runLog)`. Start from [`scorers/template.mjs`](scorers/template.mjs);
[`examples/voygent/scorer.mjs`](examples/voygent/scorer.mjs) is a full worked example that scores
"did it build the whole trip" on four dimensions (Completed / Enriched / No-fabrication / No-stalls).

Two of those four are **hard heuristics** (proper-noun provenance for fabrication; regex for stalls)
and flag low-confidence runs for human review — see [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) for
the limits. Treat heuristic dims as signals to spot-check, not ground truth.

## The Voygent example

[`examples/voygent/`](examples/voygent/) is the reference case study: a real travel-planning MCP
server, a "plan and build the whole honeymoon" prompt, and a scorer for build-discipline failure
modes. See [`examples/voygent/FINDINGS.md`](examples/voygent/FINDINGS.md) for results and the
write-up of how operating instructions + tool descriptions affect small-model reliability.

## License

MIT.
