import test from "node:test";
import assert from "node:assert/strict";
import type { TimelineItem, TimelineRow } from "../src/shared/wire.ts";
import { DisclosureStore } from "../src/web/disclosure-store.ts";
import { liveHeadline, parseReasoning, reasoningPreview } from "../src/web/reasoning-format.ts";
import { groupDisplayRows, summarizeToolGroup, toolStepIndex } from "../src/web/tool-grouping.ts";
import { parseMcpTool, shellIcon, shellProgram, toolDisplay, turnFooters } from "../src/web/timeline-display.ts";
import { todoContent, todoText, toolContent } from "../src/web/block-content.ts";

test("disclosure overrides retain false and evict the least recently accessed key", () => {
  const store = new DisclosureStore(3);
  store.set("agent:a", true);
  store.set("agent:b", false);
  store.set("other:a", false);
  assert.equal(store.get("agent:b"), false);
  store.set("new:a", true);
  assert.equal(store.get("agent:a"), undefined);
  store.set("other:a", true);
  store.set("agent:c", true);
  assert.equal(store.get("agent:b"), undefined);
  assert.equal(store.get("other:a"), true);
  assert.equal(store.size, 3);
  const capped = new DisclosureStore();
  for (let i = 0; i < 550; i++) capped.set("agent:" + i, true);
  assert.equal(capped.size, 500);
  assert.equal(capped.get("agent:49"), undefined);
  assert.equal(capped.get("agent:50"), true);
});

const row = (seq: number, item: TimelineItem, turnId = "one"): TimelineRow => ({
  seqStart: seq, seqEnd: seq, item, turnId, timestamp: new Date(seq * 1000).toISOString(), provider: "pi",
});
const tool = (seq: number, name: string, path: string, status = "completed", turnId?: string) => row(seq, {
  type: "tool_call", name, status, detail: { type: "unknown", input: { path, oldText: "a", newText: "b\nc", content: "hello\n" } },
}, turnId);

test("same action and normalized path merge only within adjacent rows of the same turn", () => {
  const rows = [tool(1, "Read", "/repo/path/a.ts"), tool(2, "View", "path/./b/../a.ts"),
    row(3, { type: "reasoning" }), tool(4, "Read", "path/a.ts"),
    tool(5, "Write", "path/a.ts"), tool(6, "Write", "./path/a.ts"),
    tool(7, "Write", "path/a.ts", "completed", "two"), tool(8, "Write", "path/b.ts", "completed", "two")];
  const groups = groupDisplayRows(rows, "/repo");
  assert.deepEqual(groups.map((g) => [g.row.seqStart, g.footerSeq, g.members?.map((r) => r.seqStart)]),
    [[1, 2, [1, 2]], [3, 3, undefined], [4, 4, undefined], [5, 6, [5, 6]], [7, 7, undefined], [8, 8, undefined]]);
  assert.equal(summarizeToolGroup(groups[3].members!).meta, "2 lines");
  assert.equal(groupDisplayRows([tool(1, "Read", "C:\\repo\\a.ts"), tool(2, "Read", ".\\a.ts")], "c:/repo")[0].members?.length, 2);
  assert.equal(groupDisplayRows([tool(1, "Read", "a#1.ts"), tool(2, "Read", "a#2.ts")], "/repo").length, 2);
  assert.equal(groupDisplayRows([tool(1, "filesystem.read_file", "a"), tool(2, "filesystem.read_file", "a")], "/repo").length, 2);
});

test("group keeps cumulative diff stats, prior failure, current running status and trailing footer", () => {
  const rows = [row(1, { type: "user_message" }), tool(2, "Edit", "src/a.ts", "failed"),
    row(3, { type: "tool_call", name: "Edit", status: "running", detail: { type: "edit", filePath: "/repo/src/a.ts", unifiedDiff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@\n-b\n+c" } })];
  const groups = groupDisplayRows(rows, "/repo");
  const group = groups[1];
  const summary = summarizeToolGroup(group.members!, "/repo");
  assert.deepEqual([summary.status, summary.failed, summary.meta], ["running", true, "+3 −2"]);
  const footers = turnFooters(rows, true, new Date(), new Set(groups.map((g) => g.footerSeq)));
  assert.equal(footers.get(3)?.took, "2s");
  assert.equal(footers.has(2), false);
  assert.deepEqual([-1, 0, 1, 2, 9].map((i) => toolStepIndex(i, group.members!.length)), [0, 0, 1, 1, 1]);
});

test("shell recognition skips setup and wrappers without splitting quoted arguments", () => {
  for (const [command, expected] of [
    ["cd '/dir;with && spaces' && export FOO=1; set -eux\nfoo='a|b' sudo -u root env --unset FOO nohup /usr/bin/python3.12 hello.py", "python"],
    ["FOO=1 timeout -s TERM 0.5m time -p command exec -a title /bin/node22", "node"],
    ['"C:\\Program Files\\Tools\\pip3.exe" --version', "pip"],
    ["npx -y vitest", "vitest"], ["npx --package playwright playwright test", "playwright"],
    ["pnpx playwright@1.0.0 test", "playwright"], ["bunx vitest", "vitest"],
    ["uvx --with pytest-cov pytest", "pytest"], ["pnpm exec vitest", "vitest"],
    ["npm exec -- vitest", "vitest"], ["yarn dlx playwright test", "playwright"],
    ["npx unknown_tool", "npx"], ["export FOO=1; cd /repo; set -e", ""],
  ]) assert.equal(shellProgram(command), expected, command);
  assert.equal(shellIcon("/usr/local/bin/python3.12"), "python");
  assert.equal(shellIcon("docker compose up"), "docker");
});

test("MCP names from different providers get service or generic plug icons", () => {
  assert.deepEqual(parseMcpTool("mcp__github__list_issues"), { server: "github", tool: "list_issues" });
  assert.deepEqual(parseMcpTool("linear.get_issue"), { server: "linear", tool: "get_issue" });
  assert.deepEqual(parseMcpTool("postgres / execute_sql"), { server: "postgres", tool: "execute_sql" });
  for (const name of ["src/main.ts", "config.json", "Dockerfile.dev", "server.ts.read", "read"]) assert.equal(parseMcpTool(name), null, name);
  const actual = ["mcp__github__list_issues", "linear.get_issue", "postgres / execute_sql"].map((name) => toolDisplay({ name, detail: { type: "unknown" } }));
  assert.deepEqual(actual.map((d) => [d.kind, d.name, d.summary, d.icon]),
    [["mcp", "Github", "List issues", "git-pr"], ["mcp", "Linear", "Get issue", "plug"], ["mcp", "Postgres", "Execute sql", "database"]]);
});

test("reasoning recognizes standalone titles, ignores fences, and preserves prose", () => {
  const text = "Opening prose\n\n**Plan it**\n\nFirst body.\n\n## Check C# ##\nSecond body.\n\n```md\n## Literal\n\n**Literal**\n```";
  assert.deepEqual(parseReasoning(text), [
    { body: "Opening prose" }, { title: "Plan it", body: "First body." },
    { title: "Check C#", body: "Second body.\n\n```md\n## Literal\n\n**Literal**\n```" },
  ]);
  assert.deepEqual(parseReasoning("One paragraph\n\n**Starts bold** but **ends bold**.\nSecond line."),
    [{ body: "One paragraph" }, { body: "**Starts bold** but **ends bold**.\nSecond line." }]);
  assert.deepEqual(parseReasoning("  \n"), []);
  assert.equal(liveHeadline(text, true), "Check C#");
  assert.equal(liveHeadline(text, false), "Opening prose");
  assert.equal(liveHeadline("Start\n\nMost recent\n", true), "Most recent");
  assert.equal(liveHeadline("**First**\n\n## Second", false), "First");
  assert.equal(reasoningPreview("a\n".repeat(20)).split("\n").length, 18);
  assert.equal(reasoningPreview("a".repeat(1199) + "🙌Z").length, 1199);
});

test("tool thumbnails and todo copy content retain paths and status", () => {
  const { item } = tool(1, "Read", "./docs/chart.svg");
  assert.equal(toolDisplay(item, "/repo").icon, "image");
  assert.equal(toolContent(item, "read", "/agent", "/repo").image, "/agent/image?path=%2Frepo%2Fdocs%2Fchart.svg&preview=1");
  assert.equal(toolContent(tool(2, "Write", "x.png").item, "write", "/agent").image, "");
  const todo = todoContent({ type: "todo", phaseName: "Release", items: [
    { text: "Verify", status: "completed" }, { text: "Ship", status: "pending", blockerReason: "Waiting for signoff", phaseName: "Publish" },
  ] });
  assert.equal(todo.completed, 1);
  assert.equal(todoText(todo), "Release\n- [x] Verify (completed)\n- [ ] Publish: Ship (pending) — Waiting for signoff");
});
