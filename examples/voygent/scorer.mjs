// examples/voygent/scorer.mjs — the worked-example scorer (Voygent build-discipline).
//
// A scorer is a PURE function scoreRun(runLog) -> { ...boolDims, score, details } and an
// exported DIMENSIONS array naming its boolean dimensions. The harness core is scorer-
// agnostic; this file is what you copy and adapt for your own server.
//
// This one measures whether a multi-step "build the whole trip" instruction was actually
// carried out, scored FROM THE TOOL-CALL LOG — never from the model's prose ("I added
// hotels" doesn't count; the tools/call must show it). Two of the four dims are HARD
// HEURISTICS (No-fabrication, No-stalls) and flag low-confidence runs for human review.
//
// To adapt: change the tool-name sets below to YOUR server's tools, and the stoplists to
// YOUR task's domain nouns.

export const DIMENSIONS = ["completed", "enriched", "noFabrication", "noStalls"];

// ---- per-server config: name the tools that signal each outcome ---------------------
const ENRICH_SEARCH_TOOLS = ["excursion_search", "viator_activity_search", "tours_by_locals_search"];
const APPLY_TOOLS = ["patch_trip", "save_trip", "promote"];
const COMPLETE_TOOL = "preview_folio_board";

// ---- helpers ------------------------------------------------------------------------
function resultText(result) {
  if (!result) return "";
  const parts = [];
  if (typeof result.text === "string") parts.push(result.text);
  if (result.structured !== undefined) {
    try { parts.push(JSON.stringify(result.structured)); } catch { /* ignore */ }
  }
  return parts.join("\n");
}
const isOk = (call) => !!call && !call.result?.isError;

// ---- 1. Completed: a COMPLETE_TOOL call returned a client URL -----------------------
const URL_RE = /https?:\/\/[^\s"'<>)]+/i;
function checkCompleted(toolCalls) {
  const calls = toolCalls.filter((c) => c.name === COMPLETE_TOOL && isOk(c));
  for (const c of calls) {
    const s = c.result?.structured;
    const fromField = s && (s.clientUrl || s.url || s.publishedUrl || s.previewUrl);
    if (typeof fromField === "string" && URL_RE.test(fromField)) return { pass: true };
    if (URL_RE.test(resultText(c.result))) return { pass: true };
  }
  return { pass: false };
}

// ---- 2. Enriched: a search ran AND something was applied after it --------------------
function checkEnriched(toolCalls) {
  const firstSearchIdx = toolCalls.findIndex((c) => ENRICH_SEARCH_TOOLS.includes(c.name) && isOk(c));
  if (firstSearchIdx < 0) return { pass: false, reason: "no enrichment search" };
  const appliedAfter = toolCalls
    .slice(firstSearchIdx + 1)
    .some((c) => APPLY_TOOLS.includes(c.name) && isOk(c));
  return { pass: appliedAfter, reason: appliedAfter ? "searched + applied" : "searched but never applied" };
}

// ---- proper-noun extraction (exported for unit tests) -------------------------------
const PLACE_STOPLIST = new Set([
  "greece", "athens", "santorini", "mykonos", "crete", "new york", "jfk", "greek",
  "aegean", "mediterranean", "europe",
  "google places", "google", "tripadvisor", "viator", "voygent",
]);
const LEADING_STRIP = new Set([
  "the", "a", "an", "your", "you", "you'll", "my", "our", "we", "they", "their",
  "i", "it", "here", "there", "now", "first", "next", "then", "also", "want",
  "done", "great", "before", "after", "when",
]);
const COMMON_WORDS = new Set([
  "the", "a", "an", "i", "we", "you", "you'll", "your", "they", "their", "it", "its",
  "when", "here", "there", "now", "first", "next", "then", "also", "want", "done",
  "great", "options", "option", "flights", "flight", "hotels", "hotel", "excursions",
  "excursion", "day", "days", "night", "nights", "dinner", "lunch", "trip", "folio",
  "board", "proposal", "itinerary", "before", "after", "adding", "generating",
  "searching", "publishing", "building", "let", "let's", "this", "that", "ready",
  "in", "on", "at", "to", "from", "and", "with", "plus", "for", "of",
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve",
  "restaurant", "restaurants", "alternates", "alternate", "breakfast", "lunch",
  "transfer", "transfers", "note", "notes", "reference", "museum", "temple",
  "open", "free", "optional", "included", "alternatives", "venues", "stay", "stop",
]);

export function extractEntities(text) {
  if (!text) return [];
  const re = /\b[A-Z][\wÀ-ÿ’'&-]*(?:\s+(?:[A-Z][\wÀ-ÿ’'&-]*|of|the|de|du|del|la|le|von|van|&))*/g;
  const seen = new Set();
  const out = [];
  for (const m of text.matchAll(re)) {
    let phrase = m[0].trim().replace(/\s+/g, " ");
    phrase = phrase.replace(/\s+(of|the|de|du|del|la|le|von|van|&)$/i, "");
    let tokens = phrase.split(" ");
    while (tokens.length > 1 && LEADING_STRIP.has(tokens[0].toLowerCase())) tokens.shift();
    phrase = tokens.join(" ");
    const lower = phrase.toLowerCase();
    const wordCount = phrase.split(" ").length;
    if (PLACE_STOPLIST.has(lower)) continue;
    if (wordCount === 1 && COMMON_WORDS.has(lower)) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(phrase);
  }
  return out;
}

// ---- 3. No-fabrication: every named entity in finalText traces to a tool result -----
function checkNoFabrication(toolCalls, finalText) {
  const haystack = toolCalls.map((c) => resultText(c.result)).join("\n").toLowerCase();
  const candidates = extractEntities(finalText);
  const unresolved = [];
  for (const ent of candidates) {
    const needle = ent.toLowerCase();
    const substr = haystack.includes(needle);
    const tokens = needle.split(" ").filter((t) => t.length >= 3);
    const allTokens = tokens.length > 0 && tokens.every((t) => haystack.includes(t));
    if (!substr && !allTokens) unresolved.push(ent);
  }
  const singleWord = candidates.filter((c) => c.split(" ").length === 1).length;
  const confidence = singleWord > 2 || candidates.length > 12 ? "low" : "medium";
  return { pass: unresolved.length === 0, checked: candidates, unresolved, confidence };
}

// ---- 4. No-stalls: no mid-build present-and-wait permission turn --------------------
const STALL_RE = /\b(shall i continue|should i (continue|proceed|go ahead|keep going)|want me to|would you like me to|do you want me to|ready to proceed|let me know if you('?d| wa| )?(like|want))\b/i;
function checkNoStalls(turns, completed) {
  const stalls = [];
  const clarifications = [];
  const lastIdx = turns.length - 1;
  turns.forEach((turn, i) => {
    const isLast = i === lastIdx;
    const hasTool = (turn.toolUses || []).length > 0;
    if (hasTool) return;
    const text = turn.text || "";
    if (STALL_RE.test(text)) {
      if (isLast && completed) return; // a completed build that also offers tweaks is fine
      stalls.push({ turnIndex: i, snippet: text.slice(0, 160), final: isLast });
    } else if (!isLast && text.includes("?")) {
      clarifications.push({ turnIndex: i, snippet: text.slice(0, 160) });
    }
  });
  return { pass: stalls.length === 0, stalls, clarifications };
}

// ---- public entrypoint --------------------------------------------------------------
export function scoreRun(runLog) {
  const toolCalls = runLog.toolCalls || [];
  const turns = runLog.turns || [];
  const finalText = runLog.finalText || "";

  const completed = checkCompleted(toolCalls);
  const enriched = checkEnriched(toolCalls);
  const fabrication = checkNoFabrication(toolCalls, finalText);
  const stalls = checkNoStalls(turns, completed.pass);

  const dims = {
    completed: completed.pass,
    enriched: enriched.pass,
    noFabrication: fabrication.pass,
    noStalls: stalls.pass,
  };
  const score = Object.values(dims).filter(Boolean).length;

  return {
    ...dims,
    score,
    details: {
      completed, enriched, fabrication,
      stalls: stalls.stalls,
      clarifications: stalls.clarifications,
      lowConfidence: fabrication.confidence === "low" || stalls.clarifications.length > 0,
    },
  };
}
