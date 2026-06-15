// scorers/template.mjs — minimal scorer template. Copy this, fill in your checks.
//
// A scorer is a pure function over a run-log:
//   runLog = {
//     model,
//     turns:     [ { text, toolUses: [{ name, input }] }, ... ],   // assistant msgs, in order
//     toolCalls: [ { name, input, result: { text?, structured?, isError? } }, ... ], // chronological
//     finalText: "<last assistant text>",
//     stoppedReason: "stop" | "max_turns" | ...
//   }
//
// It must export:
//   - DIMENSIONS: string[]  — the boolean dimension keys you return (the report iterates these)
//   - scoreRun(runLog): { ...boolDims, score:number, details?:object }
//
// Score off the TOOL-CALL LOG, not the prose: a model claiming it did something is not
// evidence it called the tool. Check toolCalls for the proof.

export const DIMENSIONS = ["calledATool", "finished"];

export function scoreRun(runLog) {
  const toolCalls = runLog.toolCalls || [];

  const calledATool = toolCalls.length > 0;
  const finished = runLog.stoppedReason === "stop"; // model ended on its own, not maxTurns

  const dims = { calledATool, finished };
  const score = Object.values(dims).filter(Boolean).length;

  return { ...dims, score, details: { toolCallCount: toolCalls.length } };
}
