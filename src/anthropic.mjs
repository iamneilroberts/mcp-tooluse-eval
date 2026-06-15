// anthropic.mjs — Messages API client with prompt caching, retry, and usage reporting.
//
// Prompt caching is the single biggest cost lever for an agentic eval loop. The system
// prompt and the tool schemas are byte-identical on every turn of every run, yet a naive
// loop re-bills them each turn. We mark cache breakpoints so that static prefix is written
// once and read at ~10% cost thereafter (5-minute TTL covers within-run turns AND
// back-to-back repeats). We use 3 of the 4 allowed breakpoints:
//   1. end of the system prompt
//   2. end of the tools array
//   3. a single rolling breakpoint on the tail of the conversation so far
//
// Returns { json, usage } so the caller can feed usage into the SpendTracker.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Convert MCP tools/list output to Anthropic tool definitions, caching the array tail.
export function toAnthropicTools(mcpTools, { cache = true } = {}) {
  const tools = mcpTools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
  }));
  if (cache && tools.length) {
    tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: { type: "ephemeral" } };
  }
  return tools;
}

// System prompt as a cached text block.
export function toCachedSystem(systemText, { cache = true } = {}) {
  const block = { type: "text", text: systemText };
  if (cache) block.cache_control = { type: "ephemeral" };
  return [block];
}

// Return a shallow-copied messages array with a single rolling cache breakpoint on the
// last content block of the last message. Strips any stale breakpoints first so we never
// exceed the 4-breakpoint limit as the conversation grows.
function withRollingCacheBreakpoint(messages) {
  const cleaned = messages.map((m) => {
    if (!Array.isArray(m.content)) return m;
    return {
      ...m,
      content: m.content.map((b) => {
        if (b && typeof b === "object" && "cache_control" in b) {
          const { cache_control, ...rest } = b;
          return rest;
        }
        return b;
      }),
    };
  });
  const last = cleaned[cleaned.length - 1];
  if (last && Array.isArray(last.content) && last.content.length) {
    const i = last.content.length - 1;
    const block = last.content[i];
    if (block && typeof block === "object") {
      last.content = [...last.content];
      last.content[i] = { ...block, cache_control: { type: "ephemeral" } };
    }
  }
  return cleaned;
}

export async function anthropicMessages({
  apiKey,
  model,
  system,        // string
  tools,         // already-converted Anthropic tools (cached tail)
  messages,
  maxTokens = 4096,
  cache = true,
  maxRetries = 5,
}) {
  const body = {
    model,
    max_tokens: maxTokens,
    system: toCachedSystem(system, { cache }),
    tools,
    tool_choice: { type: "auto" },
    messages: cache ? withRollingCacheBreakpoint(messages) : messages,
  };

  let lastErr;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const json = await res.json();
      return { json, usage: json.usage || {} };
    }
    const status = res.status;
    const text = await res.text();
    lastErr = new Error(`anthropic ${status}: ${text.slice(0, 240)}`);
    if (status === 429 || status >= 500) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    throw lastErr; // 4xx (e.g. bad request / no credits) — don't retry
  }
  throw lastErr;
}
