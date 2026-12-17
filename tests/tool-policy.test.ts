import assert from "node:assert/strict";
import test from "node:test";
import { parseToolPolicy } from "../src/web/tool-policy.ts";

test("parseToolPolicy omits an empty default policy but preserves explicit denial", () => {
  assert.equal(parseToolPolicy(" \n\t", false), undefined);
  assert.deepEqual(parseToolPolicy("", true), { unmatched: "deny", preapproved: [] });
});

test("parseToolPolicy trims tool names and MCP components without changing order", () => {
  assert.deepEqual(parseToolPolicy(" Read \r\n\nmcp: docs : find \n Shell:run", false), {
    unmatched: "ask",
    preapproved: [
      { kind: "tool", name: "Read" },
      { kind: "mcp", server: "docs", tool: "find" },
      { kind: "tool", name: "Shell:run" },
    ],
  });
});

test("parseToolPolicy rejects missing, blank or extra MCP components", () => {
  for (const line of ["mcp:docs", "mcp: :find", "mcp:docs: ", "mcp:docs:find:extra", "mcp:docs:find:"]) {
    assert.throws(() => parseToolPolicy(line, true), /mcp:server:tool/);
  }
});

test("parseToolPolicy counts only nonblank lines toward the limit", () => {
  const names = Array.from({ length: 100 }, (_, i) => `Tool${i}`).join("\n\n");
  assert.equal(parseToolPolicy(names, false)?.preapproved.length, 100);
  assert.throws(() => parseToolPolicy(names + "\nMore", false), /at most 100/);
});
