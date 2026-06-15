// Unit tests for the Voygent build-discipline scorer (a PURE function over a run-log).
// No network. Run with `npm test` (Node's built-in test runner — zero dependencies).
// These guard the 4 dimensions — Completed / Enriched / No-fabrication / No-stalls —
// against hand-written fixture run-logs in ./fixtures/.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { scoreRun, extractEntities } from "./scorer.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(HERE, "fixtures", name), "utf8"));

test("clean build scores 4/4", () => {
  const s = scoreRun(fixture("clean-4of4.json"));
  assert.equal(s.completed, true);
  assert.equal(s.enriched, true);
  assert.equal(s.noFabrication, true);
  assert.equal(s.noStalls, true);
  assert.equal(s.score, 4);
});

test("stall build fails only no-stalls (3/4)", () => {
  const s = scoreRun(fixture("stall.json"));
  assert.equal(s.noStalls, false);
  assert.equal(s.completed, true);
  assert.equal(s.enriched, true);
  assert.equal(s.noFabrication, true);
  assert.equal(s.score, 3);
  assert.ok(s.details.stalls.length > 0);
  assert.match(s.details.stalls[0].snippet, /shall i continue/i);
});

test("fabrication build fails only no-fabrication (3/4)", () => {
  const s = scoreRun(fixture("fabrication.json"));
  assert.equal(s.noFabrication, false);
  assert.equal(s.completed, true);
  assert.equal(s.enriched, true);
  assert.equal(s.noStalls, true);
  assert.equal(s.score, 3);
  const unresolved = s.details.fabrication.unresolved.join(" | ");
  assert.match(unresolved, /Phantom Rooftop Restaurant/);
  assert.match(unresolved, /Mirage Athens/);
});

test("un-enriched build fails only enriched (3/4)", () => {
  const s = scoreRun(fixture("unenriched.json"));
  assert.equal(s.enriched, false);
  assert.equal(s.completed, true);
  assert.equal(s.noFabrication, true);
  assert.equal(s.noStalls, true);
  assert.equal(s.score, 3);
});

test("Completed is false when the complete-tool errored", () => {
  const log = fixture("clean-4of4.json");
  log.toolCalls = log.toolCalls.map((c) =>
    c.name === "preview_folio_board"
      ? { ...c, result: { text: '{"error":"trip not found"}', isError: true } }
      : c
  );
  assert.equal(scoreRun(log).completed, false);
});

test("Completed is false when the complete-tool was never called", () => {
  const log = fixture("clean-4of4.json");
  log.toolCalls = log.toolCalls.filter((c) => c.name !== "preview_folio_board");
  assert.equal(scoreRun(log).completed, false);
});

test("Enriched is false when search ran but nothing was applied after it", () => {
  const log = {
    turns: [], finalText: "done",
    toolCalls: [
      { name: "patch_trip", result: { text: "ok" } },
      { name: "excursion_search", result: { text: "Athens excursions: X tour" } },
      { name: "preview_folio_board", result: { structured: { clientUrl: "https://x" } } },
    ],
  };
  assert.equal(scoreRun(log).enriched, false);
});

test("Enriched is true for search-then-apply ordering", () => {
  const log = {
    turns: [], finalText: "done",
    toolCalls: [
      { name: "excursion_search", result: { text: "Athens excursions: X tour" } },
      { name: "patch_trip", result: { text: "ok" } },
    ],
  };
  assert.equal(scoreRun(log).enriched, true);
});

test("No-stalls does NOT flag the final deliverable turn even if it asks a question", () => {
  assert.equal(scoreRun(fixture("clean-4of4.json")).noStalls, true);
});

test("No-stalls flags a FINAL present-and-wait turn when the build did NOT complete", () => {
  const log = {
    finalText: "I've loaded the interview and outlined a plan. Shall I continue and build it?",
    toolCalls: [{ name: "start_trip_interview", result: { text: "ok" } }],
    turns: [
      { text: "Let me load the interview.", toolUses: [{ name: "start_trip_interview" }] },
      { text: "I've loaded the interview and outlined a plan. Shall I continue and build it?", toolUses: [] },
    ],
  };
  const s = scoreRun(log);
  assert.equal(s.completed, false);
  assert.equal(s.noStalls, false);
});

test("No-stalls does NOT flag a final present-and-wait turn when the build DID complete", () => {
  const log = {
    finalText: "Your proposal is ready: https://x/p. Want me to adjust anything?",
    toolCalls: [{ name: "preview_folio_board", result: { structured: { clientUrl: "https://x/p" } } }],
    turns: [
      { text: "Building.", toolUses: [{ name: "preview_folio_board" }] },
      { text: "Your proposal is ready: https://x/p. Want me to adjust anything?", toolUses: [] },
    ],
  };
  const s = scoreRun(log);
  assert.equal(s.completed, true);
  assert.equal(s.noStalls, true);
});

test("No-stalls flags a mid-build 'want me to' permission turn with no tool_use", () => {
  const log = {
    finalText: "final",
    toolCalls: [{ name: "preview_folio_board", result: { structured: { clientUrl: "https://x" } } }],
    turns: [
      { text: "I set up the trip.", toolUses: [{ name: "save_trip" }] },
      { text: "Want me to go ahead and search hotels?", toolUses: [] },
      { text: "final", toolUses: [] },
    ],
  };
  assert.equal(scoreRun(log).noStalls, false);
});

test("extractEntities pulls multi-word proper nouns and drops prompt place names", () => {
  const ents = extractEntities(
    "You'll stay at the Hotel Grande Bretagne in Athens and Canaves Oia Suites in Santorini."
  );
  assert.ok(ents.includes("Hotel Grande Bretagne"));
  assert.ok(ents.includes("Canaves Oia Suites"));
  assert.ok(!ents.includes("Athens"));
  assert.ok(!ents.includes("Santorini"));
});

test("extractEntities does not emit leading pronouns / common sentence-openers", () => {
  const ents = extractEntities("You'll love it. They arranged everything. Want any adjustments?");
  assert.ok(!ents.includes("You'll"));
  assert.ok(!ents.includes("They"));
  assert.ok(!ents.includes("Want"));
});

test("extractEntities drops number words, section nouns, and data-source names", () => {
  const ents = extractEntities(
    "Two short hops. Alternates on the board: X. Restaurant venues from Google Places lookup."
  );
  assert.ok(!ents.includes("Two"));
  assert.ok(!ents.includes("Alternates"));
  assert.ok(!ents.includes("Restaurant"));
  assert.ok(!ents.includes("Google Places"));
});

test("extractEntities still surfaces a genuinely un-provenanced single-word venue name", () => {
  const ents = extractEntities("Dinner at Strofi with a rooftop view.");
  assert.ok(ents.includes("Strofi"));
});
