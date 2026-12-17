import type { CreateSessionRequest } from "../shared/wire.ts";

export function parseToolPolicy(toolNames: string, denyUnmatched: boolean): CreateSessionRequest["toolPolicy"] {
  const lines = toolNames.split("\n").map(line => line.trim()).filter(Boolean);
  if (!lines.length && !denyUnmatched) return;
  if (lines.length > 100) throw new Error("Use at most 100 preapproved tools.");
  return {
    unmatched: denyUnmatched ? "deny" : "ask",
    preapproved: lines.map(line => {
      if (!line.startsWith("mcp:")) return { kind: "tool", name: line };
      const [, server, tool, ...extra] = line.split(":");
      if (!server?.trim() || !tool?.trim() || extra.length) throw new Error("Use mcp:server:tool for MCP tools.");
      return { kind: "mcp", server: server.trim(), tool: tool.trim() };
    }),
  };
}
