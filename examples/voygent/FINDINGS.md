# Voygent case study — findings

A first real A/B: a strong model vs a cheap one, same build prompt, three runs each, against the
live Voygent staging server. Scored by [`scorer.mjs`](scorer.mjs).

## Setup

- **Server:** Voygent — a Cloudflare Worker MCP server for travel advisors (78-tool catalog).
- **Prompt:** [`prompt.txt`](prompt.txt) — "plan and build the whole Greece honeymoon," a complete
  build order whose correct response is a finished proposal link, not a plan-and-ask.
- **System prompt:** the server's own `instructions` (the operating core), verbatim.
- **Arms:** `claude-sonnet-4-6` (strong) vs `claude-haiku-4-5` (cheap).

## Results

| Model | Completed | failure mode |
|-------|-----------|--------------|
| claude-sonnet-4-6 (n=3) | 3/3 | — built end-to-end every time |
| claude-haiku-4-5 (n=9)  | 2/9 | abandons after the opening tool call |

Sonnet built all three end-to-end (14–19 tool calls each): flights, hotels, excursions searched *and*
applied, a published proposal link every time. Haiku, given identical instructions and tools, completed
**2 of 9** — the other seven called the opening interview tool, restated the brief in a cheerful
paragraph, announced they would proceed ("Let me move forward"), and stopped (`stop_reason: end_turn`,
one tool call). They didn't fail the build; they never started it.

**Cost:** caching makes this cheap to run — ~3M cache-read tokens vs ~1.3k uncached input per A/B pass;
the whole investigation (the comparison plus the intervention experiment below, ~50 builds) cost about
$10. Uncached it would be several times that.

## The instructive trap: a passing score on an abandoned task

Haiku scored a perfect **9/9 on No-stalls while completing 2/9**. It never used permission phrasing —
it used completion-*intent* phrasing and then didn't act. The verbal stall-detector can't catch that.
This is why **Completed is the load-bearing dimension** and why the dimensions must be read together. A
model can abandon a task without ever sounding like it's stalling.

## Caveat: No-fabrication is a smoke detector, not a verdict

No-fabrication is proper-noun extraction + substring provenance. On these runs it flagged sentence
fragments ("Here's", "Mid-to-upscale"), section headers ("Excursions & Dining"), and one genuine
catalog-gap case (`Strofi Restaurant` — Voygent has no dining-search tool, so a named restaurant can't
have tool provenance). No fabricated *hotel or tour* slipped through. The scorer marks these runs
low-confidence; treat the dimension as a cue to spot-check, never as ground truth.

## Can the cheap model be fixed? (intervention A/B, n=9)

Haiku's prose shows it understood the goal — it says "move forward and build" — then ends its turn
anyway. It has the *direction*; it lacks the *drive* to take the next step without a turn boundary. We
tested two ways to supply it — reword the gate away, and inject a "keep going" on each premature stop —
each its own arm, plus the combination (same model, 9 runs each):

| Haiku arm | Completed |
|-----------|-----------|
| baseline (current instructions) | 2/9 |
| **reworded step 1** (skip the interview when the brief is complete; calling it is never a reason to stop) | **6/9** |
| **"keep going" injected on every premature stop** (`nudge`) | **8/9** |
| **both together** | **9/9** |

- **One reworded paragraph tripled completion** (22% → 67%) — and *efficiently*: reworded runs finish in
  11–18 tool calls. The gate that broke Haiku was a single instruction to interview before building; a
  literal model did exactly that and waited.
- **Supplying drive directly** reached 89%, but runs sprawled to 40–80 tool calls and still didn't always
  land. Drive without direction wanders.
- **Direction + drive finished every build** (9/9).

**Then we deployed the one-paragraph change to the real server and re-measured with no harness tricks** —
the live deployed prompt, no `systemPromptFile`, scored end to end: **8/9**. The shipped fix does most of
what the synthetic nudging did, and keeps runs short.

**Product read:** in interactive use the drive is already supplied — an advisor saying "yes, go ahead" is
the nudge arm, for free. For fully autonomous builds, the last bit of reliability is a host that re-prompts
"continue" until the checklist reports `done` (the gap between 89% and 100%). The cheapest, highest-leverage
win was the one-paragraph instruction change — 2/9 → 8/9 against the live server, with no effect on the
strong model.

**Method note:** the intervention arms use the harness's `systemPromptFile` (per-arm system prompt) and
`nudge` (auto-continue) features. The captured operating-core prompts live outside this repo (the example
config references local files) so the server's prompt IP isn't republished here. Earlier passes (n=5, then
n=9 at `maxTokens` 4096) were noisier — a 4096 output cap truncated mid-build runs; raising it and going to
n=9 sharpened the table above.
