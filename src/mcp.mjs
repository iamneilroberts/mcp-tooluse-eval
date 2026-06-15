// mcp.mjs — minimal StreamableHTTP MCP client over plain fetch.
//
// Handles both JSON and SSE ("data:" framed) responses, captures the session id from
// initialize, and exposes the three calls the loop needs: initialize, listTools, callTool.
// No SDK dependency on purpose — keeps the harness a single `npm i`-free script if desired.

export class McpClient {
  constructor({ url, bearer }) {
    this.url = url;
    this.bearer = bearer;
    this.sessionId = null;
  }

  async rpc(method, params, { captureSession = false } = {}) {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.bearer}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
    });
    if (captureSession) {
      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;
    }
    const raw = await res.text();
    if (!res.ok) throw new Error(`MCP ${method} ${res.status}: ${raw.slice(0, 300)}`);
    const jsonText = raw.includes("data:")
      ? raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("")
      : raw;
    const parsed = JSON.parse(jsonText);
    if (parsed.error) throw new Error(`MCP ${method} rpc-error: ${JSON.stringify(parsed.error).slice(0, 300)}`);
    return parsed.result;
  }

  async initialize(clientInfo = { name: "mcp-tooluse-eval", version: "0" }) {
    const r = await this.rpc(
      "initialize",
      { protocolVersion: "2024-11-05", capabilities: {}, clientInfo },
      { captureSession: true }
    );
    return { instructions: r.instructions || "", serverInfo: r.serverInfo };
  }

  async listTools() {
    const r = await this.rpc("tools/list", {});
    return r.tools || [];
  }

  // Returns { text, structured, isError } — the shape scorers expect in result.
  async callTool(name, args, { textCap = 6000 } = {}) {
    try {
      const r = await this.rpc("tools/call", { name, arguments: args || {} });
      const text = (r.content || [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      return { text, structured: r.structuredContent, isError: !!r.isError };
    } catch (e) {
      // A thrown RPC/transport error is still a (failed) tool result the model must see.
      return { text: `tool error: ${String(e).slice(0, textCap > 200 ? 200 : textCap)}`, isError: true };
    }
  }
}
