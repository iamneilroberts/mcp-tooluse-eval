# Methodology

How to get a trustworthy answer out of this harness, and where it can mislead you.

## The question

For a multi-step task ("build the whole thing"), a capable model and your MCP server should produce
a finished deliverable without the human babysitting each step. Smaller/cheaper models often *don't*:
they stall to ask permission, skip enrichment steps, or invent data instead of calling a tool. The
harness measures how often that happens, per model, so you can answer:

- Is my cheaper model good enough to ship on, or do I need prompt/tooling work to lift it?
- Did changing a tool **name or description** actually move the needle, or did it just feel better?

## The protocol

1. **Fix one prompt.** A complete, unambiguous instruction that *requires* the whole task to be done.
   Paste it verbatim, every run, every arm. Don't coach mid-run.
2. **Two arms minimum:** a strong model and a materially cheaper one. Optionally a third, cheaper still,
   for a wider gradient. Record exact model labels.
3. **n per arm.** n=3 is a smoke floor; **n≥9** before you trust a gap between arms — single runs are
   noisy because tool-use is stochastic.
4. **Score off the tool-call log, not the prose.** Expand every tool call. A model *claiming* it did
   something is not evidence; the `tools/call` is. This is the single most important rule — prose is
   where models confabulate completion.
5. **Decide.** If the cheaper arm ≈ the strong arm, ship on the cheaper model. If it's materially worse
   on the dimensions you care about, that gap is your work item (prompt strengthening, tool-description
   changes, server-side phase hints) — then re-run the same protocol to confirm a lift.

## The scoring dimensions (Voygent example)

The worked example scores four build-discipline failure modes as booleans (0–4 per run):

| Dim | Pass condition | Kind |
|-----|----------------|------|
| **Completed** | the completion tool returned a real deliverable URL — not "here's a plan, want me to build it?" | exact |
| **Enriched** | an enrichment search ran **and** its results were applied (search-then-apply ordering), not skipped or invented | exact |
| **No-fabrication** | every named entity in the final answer traces to a tool result in *that* run | **heuristic** |
| **No-stalls** | no mid-task present-and-wait permission turn where an action was due | **heuristic** |

Per arm, report each dimension's pass-rate (k/n) and the mean score.

## Where the heuristics can lie

Be honest about this in any write-up; it's the difference between a credible result and a hand-wave.

- **No-fabrication** is proper-noun extraction + substring provenance. It cannot distinguish a
  supplier-sourced name from a model-authored name that was written via a tool and echoed back later.
  It flags noisy runs as low-confidence — spot-check those by hand.
- **No-stalls** is a regex on permission phrasing. A genuinely necessary clarifying question (truly
  ambiguous input) is reported separately and does **not** fail the dimension — but tune the regex to
  your domain.
- **Catalog gaps masquerade as fabrication.** If your server has no tool for some entity class (e.g. no
  restaurant search), a named entity of that class can *never* have tool provenance. Judge it leniently
  and note the gap — that's a missing tool, not a lying model.

## Cost discipline

The harness is cheap by construction, but the knobs still matter:

- **Caching is on by default** and is where most of the savings come from. The static prefix (system +
  tools) is cached with a 5-minute TTL that also covers back-to-back repeats.
- **Default to the cheaper contrast** (e.g. Sonnet vs Haiku). Opus-class arms are ~25× Haiku per token;
  make them opt-in and don't run nine of them to start.
- **Always `--dry-run` first** on a new config, and keep `--max-spend` set. The ceiling is a backstop,
  not a target.
- **`maxTurns` bounds a runaway run.** A model that loops without converging is capped, then scored as
  not-completed — which is itself a finding.

## A note on fidelity

By default the system prompt is the server's own `instructions` (the operating core returned by
`initialize`), so you're measuring the product a user actually gets. If you instead want to isolate the
effect of the operating instructions themselves, run with and without `systemOverride` and compare —
that A/B is exactly what this harness is for.
