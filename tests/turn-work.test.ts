import test from "node:test";
import assert from "node:assert/strict";
import { turnFooters } from "../src/web/timeline-display.ts";
import { compactRows, fileDiff, turnWork } from "../src/web/turn-work.ts";
import { longPrompt, splitAssistantContent } from "../src/web/structured-content.ts";
import { renderMarkdown } from "../src/web/markdown.ts";

const row = (seqStart: number, type: string, detail = {}, status = "completed", turnId = "one") =>
  ({ seqStart, seqEnd: seqStart, item: { type, detail, status }, turnId, provider: "", timestamp: "" });

test("Compact preserves failures and agent links, moves work before the last reply and totals repeated changes", () => {
  const rows = compactRows([
    row(1, "user_message"), row(2, "reasoning"), row(3, "assistant_message"),
    row(4, "tool_call", { type: "edit", filePath: "/app/a", oldString: "old", newString: "new" }),
    row(5, "tool_call", { type: "write", filePath: "./a", content: "a\nb\n" }),
    row(6, "tool_call", { type: "edit", filePath: "a" }, "failed"),
    row(7, "tool_call", { type: "sub_agent" }), row(8, "assistant_message"),
    row(9, "tool_call", { type: "shell" }, "running", "two"), row(10, "notification", {}, "completed", "two"),
  ]);
  assert.deepEqual(rows.map(r => r.row.seqStart), [1, 3, 6, 7, 2, 8, 10, 9]);
  const work = turnWork(rows[4].members!, "/app");
  assert.deepEqual(Object.fromEntries(work.counts), { Other: 1, Files: 2, Agent: 1 });
  assert.equal(work.files.length, 1);
  assert.equal(work.files[0].calls, 2);
  assert.equal(work.files[0].label, "a");
  assert.deepEqual([work.add, work.del], [3, 1]);
  assert.equal(fileDiff(work.files[0]), "-old\n+new\n@@\n+a\n+b");
  assert.equal(turnWork(rows.at(-1)!.members!, "").running, true);
});

test("details are complete top-level blocks with literal summaries and escaped Markdown bodies", () => {
  const unsafe = '<img src=x onerror=alert(1)>';
  const parts = splitAssistantContent('<details open><summary>' + unsafe + '</summary>\n' + unsafe + '\n</details>');
  assert.deepEqual(parts, [{ type: "details", open: true, summary: unsafe, body: unsafe }]);
  assert.doesNotMatch(renderMarkdown(unsafe), /<img/);
  assert.deepEqual(splitAssistantContent("<details>hello</details>"), [{ type: "details", summary: "Details", body: "hello", open: false }]);
  assert.equal(splitAssistantContent("~~~\n<details>hello</details>\n~~~"), null);
  assert.equal(splitAssistantContent("<details>\n~~~\n</details>\n~~~"), null);
  assert.equal(splitAssistantContent("<details>\npartial"), null);
  assert.equal(splitAssistantContent("<details onclick=x>bad</details>"), null);
});

test("prompt folding uses line and character thresholds", () => {
  assert.equal(longPrompt("x".repeat(600)), false);
  assert.equal(longPrompt("x".repeat(601)), true);
  assert.equal(longPrompt("x\n".repeat(7)), false);
  assert.equal(longPrompt("x\n".repeat(8)), true);
});

test("out-of-turn plugin rows do not split work, active turns keep work at the end", () => {
  const rows = [row(1, "reasoning"), { ...row(2, "plugin"), turnId: undefined },
    row(3, "tool_call", { type: "search" }), row(4, "assistant_message")];
  assert.deepEqual(compactRows(rows).map(r => r.row.seqStart), [2, 1, 4]);
  assert.deepEqual(compactRows(rows, true).map(r => r.row.seqStart), [2, 4, 1]);
});

test("nested details pair at their own depth and ignore quoted, prose and fenced closers", () => {
  const body = [
    "<details open>", "<summary>Inner</summary>", "child", "</details>",
    "<details>inline</details>", "> </details>", "prose </details>", "~~~", "</details>", "~~~", "tail",
  ].join("\n");
  assert.deepEqual(splitAssistantContent("<details>\n" + body + "\n  </details> "), [
    { type: "details", open: false, summary: "Details", body },
  ]);
  assert.equal(splitAssistantContent("<details>\n" + body)?.[0].type, "markdown");
  assert.equal(splitAssistantContent("<details>\n> </details>\nprose </details>"), null);
});

test("unclosed details leave Markdown and subsequent structured blocks intact", () => {
  const parts = splitAssistantContent([
    "<details>", "still streaming", "<details open>", "complete", "</details>",
    "~~~app", "<div>safe sandbox</div>", "~~~",
    ':::writing{variant="email"}', "Hello", ":::",
    "<system-notice>Still visible</system-notice>",
  ].join("\n"));
  assert.deepEqual(parts?.map(p => p.type), ["markdown", "details", "genui", "writing", "system"]);
  assert.equal(parts?.[0].type === "markdown" && parts[0].text, "<details>\nstill streaming\n");
  assert.doesNotMatch(renderMarkdown("<details>\nstill streaming"), /<details>/);
});

test("missing turn IDs split at prompts and canceled tools stay outside reasoning-only work", () => {
  const rows = [
    row(1, "user_message"), row(2, "reasoning"), row(3, "tool_call", {}, "canceled"),
    row(4, "assistant_message"), row(5, "user_message"), row(6, "reasoning"),
  ].map(r => ({ ...r, turnId: undefined }));
  const display = compactRows(rows);
  assert.deepEqual(display.map(r => r.row.seqStart), [1, 3, 2, 4, 5, 6]);
  assert.equal(display[1].work, undefined);
  for (const card of display.filter(r => r.work)) {
    const work = turnWork(card.members!, "");
    assert.equal(work.calls, 0);
    assert.equal(work.steps.length, 1);
  }
});

test("turn footers keep original timing and messages at the visually last compact block", () => {
  const rows = [
    row(1, "user_message"), row(2, "reasoning"), row(3, "todo"),
    row(4, "assistant_message", {}, "completed", "two"), row(5, "tool_call", {}, "completed", "two"),
  ].map(r => ({ ...r, timestamp: new Date(1000 * r.seqStart).toISOString() }));
  const display = compactRows(rows);
  assert.deepEqual(display.map(r => r.footerSeq), [1, 3, 2, 5, 4]);
  const anchors = new Map(display.map(block => [block.row.turnId, block.footerSeq]));
  const footers = turnFooters(rows, true, new Date(), new Set(anchors.values()));
  assert.deepEqual([...footers.keys()], [2, 4]);
  assert.equal(footers.get(2)?.took, "2s");
  assert.deepEqual(footers.get(4)?.messages, [4]);
});
