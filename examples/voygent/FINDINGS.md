# Voygent case study — findings

A first real A/B: a strong model vs a cheap one, same build prompt, three runs each, against the
live Voygent staging server. Scored by [`scorer.mjs`](scorer.mjs).

## Setup

- **Server:** Voygent — a Cloudflare Worker MCP server for travel advisors (78-tool catalog).
- **Prompt:** [`prompt.txt`](prompt.txt) — "plan and build the whole Greece honeymoon," a complete
  build order whose correct response is a finished proposal link, not a plan-and-ask.
- **System prompt:** the server's own `instructions` (the operating core), verbatim.
- **Arms:** `claude-sonnet-4-6` (strong) vs `claude-haiku-4-5` (cheap), n=3 each.

## Results

| Model | Completed | Enriched | No-stalls | Mean / 4 |
|-------|-----------|----------|-----------|----------|
| claude-sonnet-4-6 | 3/3 | 3/3 | 3/3 | 3.00 |
| claude-haiku-4-5  | 0/3 | 0/3 | 3/3 | 1.00 |

(No-fabrication scored 0/3 for both arms but is omitted from the comparison — it's a noisy heuristic;
see the caveat below.)

**Cost:** the full 6-build run was **$1.63** — 53 API calls, ~3.0M cache-read tokens against ~1,300
uncached input tokens. Uncached, the same run would have been ~$10–15. Prompt caching is doing ~85–90%
of the cost reduction.

## What happened

- **Sonnet built all three end-to-end** (14–19 tool calls each): flights, hotels, excursions searched
  *and* applied, a published proposal link every time.
- **Haiku finished none.** Each run called the opening interview tool, restated the brief in a cheerful
  paragraph, announced it would proceed ("Let me move forward"), and then stopped — one or two tool
  calls, `stop_reason: end_turn`. It lost the thread of the multi-step task at step one.

## The instructive trap: a passing score on an abandoned task

Haiku scored a perfect **3/3 on No-stalls while completing 0/3**. It never used permission phrasing —
it used completion-*intent* phrasing and then didn't act. The verbal stall-detector can't catch that.
This is why **Completed is the load-bearing dimension** and why the dimensions must be read together. A
model can abandon a task without ever sounding like it's stalling.

## Caveat: No-fabrication is a smoke detector, not a verdict

No-fabrication is proper-noun extraction + substring provenance. On these runs it flagged sentence
fragments ("Here's", "Mid-to-upscale"), section headers ("Excursions & Dining"), and one genuine
catalog-gap case (`Strofi Restaurant` — Voygent has no dining-search tool, so a named restaurant can't
have tool provenance). No fabricated *hotel or tour* slipped through. The scorer marks these runs
low-confidence; treat the dimension as a cue to spot-check, never as ground truth.

## Where this points

The gap is not subtle: on this build, with these instructions, the cheap model doesn't finish. That's a
precise statement about one task on one server — not a general verdict on the model. It's also the
starting line for the real work: the operating instructions and tool descriptions are the lever, and
re-running this harness (with and without a `systemOverride`, or after a description change) is how you'd
find out whether a change moves Haiku off zero.
