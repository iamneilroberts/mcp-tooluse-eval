#!/usr/bin/env node
// run.mjs — mcp-tooluse-eval entry point.
//
// Drives a fixed task prompt N times per model "arm" through a real MCP server's tools,
// scores each run with a pluggable scorer, and reports per-arm pass-rates plus the exact
// tokens and dollars spent. Built to make agentic eval cheap and bounded:
//   - prompt caching on the static prefix (system + tool schemas)
//   - a --dry-run cost projection you confirm before spending
//   - a hard --max-spend ceiling that aborts mid-run
//
// Usage:
//   node src/run.mjs --config examples/voygent/config.json
//   node src/run.mjs --config <cfg> --dry-run        # project cost, spend nothing
//   node src/run.mjs --config <cfg> --smoke          # 1 run, first arm only (connector check)
//   node src/run.mjs --config <cfg> --repeats 3 --max-spend 5 --yes
//
// Requires: ANTHROPIC_API_KEY, plus the bearer named by config.authEnv, in env or ./.env

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, join, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnv } from "./env.mjs";
import { McpClient } from "./mcp.mjs";
import { toAnthropicTools } from "./anthropic.mjs";
import { runBuild } from "./loop.mjs";
import { SpendTracker, SpendCeilingError, estimateRunUsd } from "./cost.mjs";

// ---- tiny arg parser ----------------------------------------------------------------
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) { out[key] = true; }
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.config) { console.error("FATAL: --config <path> is required."); process.exit(1); }

const cfgPath = resolve(process.cwd(), args.config);
const cfgDir = dirname(cfgPath);
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
const rel = (p) => (isAbsolute(p) ? p : resolve(cfgDir, p)); // paths in config are relative to it

loadEnv([resolve(process.cwd(), ".env"), ...(cfg.envFiles || []).map(rel)]);

// ---- resolve config + flags ---------------------------------------------------------
const SMOKE = !!args.smoke;
const DRY = !!args["dry-run"];
const repeats = SMOKE ? 1 : Number(args.repeats || cfg.repeats || 3);
const maxTurns = Number(args["max-turns"] || cfg.maxTurns || 32);
const maxTokens = Number(args["max-tokens"] || cfg.maxTokens || 4096);
const maxSpendUsd = Number(args["max-spend"] || cfg.maxSpendUsd || 5);
const toolResultCharCap = Number(cfg.toolResultCharCap || 6000);
const cache = cfg.cache !== false;
const prices = cfg.prices || {};

const mcpUrl = args["mcp-url"] || process.env.MCP_URL || cfg.mcpUrl; // CLI/env override keeps real endpoints out of committed config
const arms = (SMOKE ? cfg.arms.slice(0, 1) : cfg.arms).map((a) => ({
  id: a.id,
  model: a.model,
  label: a.label || a.id,
  systemPromptFile: a.systemPromptFile, // per-arm system prompt — the core A/B-the-prompt knob
  nudge: a.nudge || cfg.nudge,          // per-arm or global { message, max } auto-continue diagnostic
}));
const prompt = cfg.promptFile ? readFileSync(rel(cfg.promptFile), "utf8").trim() : cfg.prompt;
if (!prompt) { console.error("FATAL: config needs `prompt` or `promptFile`."); process.exit(1); }

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const BEARER = process.env[cfg.authEnv || "MCP_BEARER"];
if (!ANTHROPIC_KEY) { console.error("FATAL: ANTHROPIC_API_KEY missing."); process.exit(1); }
if (!BEARER) { console.error(`FATAL: bearer env ${cfg.authEnv || "MCP_BEARER"} missing.`); process.exit(1); }

// ---- load the scorer (pluggable; must export scoreRun + optional describe) -----------
const scorerMod = await import(pathToFileURL(rel(cfg.scorer)).href);
const scoreRun = scorerMod.scoreRun;
if (typeof scoreRun !== "function") { console.error(`FATAL: scorer ${cfg.scorer} must export scoreRun().`); process.exit(1); }
const DIMS = scorerMod.DIMENSIONS || ["score"]; // scorer declares its boolean dims

// ---- cost pre-flight ----------------------------------------------------------------
function preflight() {
  const est = cfg.estimate || {};
  const prefixTokens = est.prefixTokens || 12000;   // system + tool schemas, rough
  const growthPerTurn = est.growthPerTurn || 1500;  // context accreted per turn, rough
  const outPerTurn = est.outPerTurn || 600;
  console.log("\n── cost pre-flight (upper bound, assumes NO cache hits) ──");
  let grand = 0;
  for (const arm of arms) {
    const perRun = estimateRunUsd({ model: arm.model, turns: maxTurns, prefixTokens, growthPerTurn, outPerTurn, prices });
    const armTotal = perRun * repeats;
    grand += armTotal;
    console.log(`  arm ${arm.id} ${arm.model}: ~$${perRun.toFixed(2)}/run × ${repeats} = ~$${armTotal.toFixed(2)}`);
  }
  console.log(`  PROJECTED TOTAL: ~$${grand.toFixed(2)}  (caching typically cuts this 60–90%)`);
  console.log(`  HARD CEILING:    $${maxSpendUsd.toFixed(2)}  (run aborts if real spend reaches this)\n`);
  return grand;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const b = (x) => (x ? "✓" : "✗");

async function main() {
  console.log(`mcp-tooluse-eval → ${mcpUrl}`);
  console.log(`arms: ${arms.map((a) => `${a.id}=${a.model}`).join(", ")} · repeats=${repeats} · maxTurns=${maxTurns} · cache=${cache}${SMOKE ? " · SMOKE" : ""}`);

  const projected = preflight();
  if (DRY) { console.log("--dry-run: projected only, nothing spent."); return; }
  if (!args.yes && projected > maxSpendUsd) {
    console.error(`Projected upper bound ($${projected.toFixed(2)}) exceeds --max-spend ($${maxSpendUsd.toFixed(2)}).`);
    console.error(`Re-run with --yes to proceed anyway (the hard ceiling still applies), or lower --repeats / use cheaper arms.`);
    process.exit(2);
  }

  const mcp = new McpClient({ url: mcpUrl, bearer: BEARER });
  const init = await mcp.initialize();
  console.log(`initialize ok — ${init.serverInfo?.name} v${init.serverInfo?.version}, instructions ${init.instructions.length} chars`);
  const tools = await mcp.listTools();
  console.log(`tools/list ok — ${tools.length} tools`);
  const anthropicTools = toAnthropicTools(tools, { cache });
  const baseSystem = cfg.systemOverride || init.instructions; // default: the server's own operating core
  const systemForArm = (arm) => (arm.systemPromptFile ? readFileSync(rel(arm.systemPromptFile), "utf8") : baseSystem);

  const spend = new SpendTracker({ ceilingUsd: maxSpendUsd, prices });
  const results = {};
  const rawRuns = [];

  for (const arm of arms) {
    results[arm.id] = [];
    for (let rep = 0; rep < repeats; rep++) {
      console.log(`\n▶ arm ${arm.id} "${arm.label}" (${arm.model}) run ${rep + 1}/${repeats}  [spent so far $${spend.usd.toFixed(2)}]`);
      try {
        const runLog = await runBuild({
          apiKey: ANTHROPIC_KEY, model: arm.model, system: systemForArm(arm), anthropicTools, mcp, prompt,
          maxTurns, maxTokens, toolResultCharCap, cache, spend, nudge: arm.nudge,
          onTurn: (t, names) => process.stdout.write(`    turn ${t}: ${names.join(",")}\n`),
        });
        const scored = scoreRun(runLog);
        results[arm.id].push(scored);
        rawRuns.push({ arm: arm.id, label: arm.label, model: arm.model, rep, runLog, scored });
        const dimStr = DIMS.map((d) => `${d}:${b(scored[d])}`).join(" ");
        const nudgeStr = runLog.nudgesUsed ? ` nudges=${runLog.nudgesUsed}` : "";
        console.log(`  → score ${scored.score} [${dimStr}] (${runLog.toolCalls.length} calls, stop=${runLog.stoppedReason}${nudgeStr})`);
      } catch (e) {
        if (e instanceof SpendCeilingError) { console.error(`\n⛔ ${e.message}`); rawRuns.push({ arm: arm.id, rep, error: e.message }); throw e; }
        console.log(`  ! run errored: ${String(e).slice(0, 200)}`);
        rawRuns.push({ arm: arm.id, model: arm.model, rep, error: String(e) });
      }
    }
  }

  // ---- report -----------------------------------------------------------------------
  console.log("\n================ RESULTS ================");
  const summary = {};
  for (const arm of arms) {
    const runs = results[arm.id];
    const n = runs.length;
    const perDim = {};
    for (const d of DIMS) perDim[d] = runs.filter((r) => r[d]).length;
    const meanScore = mean(runs.map((r) => r.score));
    summary[arm.id] = { model: arm.model, n, perDim, meanScore };
    console.log(`\nArm ${arm.id} "${arm.label}" — ${arm.model}  (n=${n})`);
    for (const d of DIMS) console.log(`  ${d.padEnd(14)} ${perDim[d]}/${n}`);
    console.log(`  ${"MEAN SCORE".padEnd(14)} ${meanScore.toFixed(2)}`);
  }

  const sp = spend.summary();
  console.log(`\n── spend ──`);
  console.log(`  API calls: ${sp.calls}`);
  console.log(`  tokens: in ${sp.tokens.in} · out ${sp.tokens.out} · cacheWrite ${sp.tokens.cacheWrite} · cacheRead ${sp.tokens.cacheRead}`);
  console.log(`  TOTAL: $${sp.usd.toFixed(2)} of $${maxSpendUsd.toFixed(2)} ceiling`);

  const outDir = cfg.outDir ? rel(cfg.outDir) : join(cfgDir, "results");
  mkdirSync(outDir, { recursive: true });
  const stamp = process.env.RUN_STAMP || args.stamp || "latest";
  writeFileSync(join(outDir, `runs-${stamp}.json`), JSON.stringify({ mcpUrl, arms, repeats, summary, spend: sp, rawRuns }, null, 2));
  writeFileSync(join(outDir, `summary-${stamp}.json`), JSON.stringify({ summary, spend: sp }, null, 2));
  console.log(`\nwrote raw transcripts → ${join(outDir, `runs-${stamp}.json`)}`);
}

main().catch((e) => {
  if (e instanceof SpendCeilingError) process.exit(3);
  console.error(e);
  process.exit(1);
});
