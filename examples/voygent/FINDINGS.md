# Voygent case study — findings

> **Status: preliminary.** The numbers below come from a single partial run (one arm, n=8, headless,
> below the n≥9 floor). They are a **hypothesis, not a result.** A clean, cost-controlled A/B (strong
> vs cheap arm, n≥9 each) is pending and will replace this section. Published here in the spirit of
> showing the method, not claiming a conclusion.

## Setup

- **Server:** Voygent — a Cloudflare Worker MCP server for travel advisors (trip planning, supplier
  search, client-facing proposal generation). ~73-tool "pro" catalog.
- **Prompt:** the [`prompt.txt`](prompt.txt) "plan and build the whole Greece honeymoon" instruction —
  a complete build order whose correct response is a finished proposal link, not a plan-and-ask.
- **System prompt:** the server's own `instructions` (the operating core), verbatim — measuring the
  real product.
- **Scorer:** [`scorer.mjs`](scorer.mjs) — Completed / Enriched / No-fabrication / No-stalls.

## What the partial run hinted (don't over-trust it)

From the strong model only, n=8, headless:

- **Bimodal behavior.** Every run *either* built end-to-end (21–26 tool calls) *or* paused after the
  first interview tool at ~3 calls — nothing in between. Strong-model completion was **4/8 (50%)**
  headless.
- **The pauses are the signal.** In a real chat with a human present, most of those pauses would
  resolve ("yes, go ahead"). The interesting comparison is whether a *cheaper* model pauses **more
  often** than the strong one — that gap is the case for prompt/tooling work.
- **Fabrication was a non-issue.** 0/4 harmful hotel/tour fabrications on completed runs. The only
  flags were (a) dinners — the server has no restaurant-search tool, so a named restaurant can't have
  tool provenance (a catalog gap, not a lie), and (b) the model naming its own data sources while
  explaining provenance. So fabrication spot-checks should focus on **hotels and tours**.

## Open question the clean run will answer

Does the cheaper model hold up on **Completed** and **No-stalls**, or does it stall materially more
than the strong model? If it holds up → ship on the cheaper model. If it doesn't → the operating
instructions and tool descriptions are the lever, and the with/without-`systemOverride` A/B quantifies
how much they help.

_This file will be updated with the full per-arm pass-rate tables once the clean run lands._
