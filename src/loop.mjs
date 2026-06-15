// loop.mjs — one build run: the minimal multi-turn host loop.
//
// This SIMULATES an MCP host for measurement only. It drives the model through a tool-use
// conversation against a real MCP server and records, in order:
//   - turns:     each assistant message ({ text, toolUses }) — for stall/sequence scoring
//   - toolCalls: flattened { name, input, result } — for the other dimensions
// A scorer (see scorers/) is a pure function over this run-log. The harness core knows
// nothing about what the scorer measures.

import { anthropicMessages } from "./anthropic.mjs";

// runBuild drives ONE conversation to completion (or maxTurns). Returns the run-log.
export async function runBuild({
  apiKey,
  model,
  system,
  anthropicTools,
  mcp,
  prompt,
  maxTurns = 32,
  maxTokens = 4096,
  toolResultCharCap = 6000,
  cache = true,
  spend,            // SpendTracker — guarded before each call, fed after each response
  onTurn,           // optional (turnIndex, toolNames[]) => void for progress
  nudge,            // optional { message, max } — on a premature end_turn, inject `message`
                    // as a user turn and continue, up to `max` times. A DIAGNOSTIC for
                    // "would this model finish if a human said 'keep going'?" — not a product fix.
}) {
  const messages = [{ role: "user", content: prompt }];
  const turns = [];
  const toolCalls = [];
  let finalText = "";
  let stoppedReason = "max_turns";
  let nudgesUsed = 0;
  const nudgeMax = nudge?.max || 0;
  const nudgeMessage = nudge?.message || "continue";

  for (let turn = 0; turn < maxTurns; turn++) {
    if (spend) spend.guard(); // abort before spending if over the ceiling

    const { json: resp, usage } = await anthropicMessages({
      apiKey, model, system, tools: anthropicTools, messages, maxTokens, cache,
    });
    if (spend) spend.add(model, usage);

    const content = resp.content || [];
    const text = content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim();
    const toolUses = content.filter((b) => b.type === "tool_use").map((b) => ({ name: b.name, input: b.input }));
    turns.push({ text, toolUses });
    if (text) finalText = text;

    messages.push({ role: "assistant", content });

    if (resp.stop_reason !== "tool_use" || toolUses.length === 0) {
      // The model ended its turn. If nudging is enabled and we have budget, push a
      // synthetic "keep going" user turn and continue instead of stopping.
      if (nudgesUsed < nudgeMax) {
        nudgesUsed += 1;
        messages.push({ role: "user", content: nudgeMessage });
        if (onTurn) onTurn(turn + 1, [`(nudge ${nudgesUsed}/${nudgeMax})`]);
        continue;
      }
      stoppedReason = resp.stop_reason || "stop";
      break;
    }

    const toolUseBlocks = content.filter((b) => b.type === "tool_use");
    const resultBlocks = [];
    for (const block of toolUseBlocks) {
      const result = await mcp.callTool(block.name, block.input, { textCap: toolResultCharCap });
      toolCalls.push({ name: block.name, input: block.input, result });
      resultBlocks.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: [{ type: "text", text: (result.text || "").slice(0, toolResultCharCap) }],
        is_error: !!result.isError,
      });
    }
    messages.push({ role: "user", content: resultBlocks });
    if (onTurn) onTurn(turn + 1, toolUses.map((t) => t.name));
  }

  return { model, turns, toolCalls, finalText, stoppedReason, nudgesUsed };
}
