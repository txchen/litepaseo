import test from "node:test";
import assert from "node:assert/strict";
import { questionHistory } from "../src/web/question-history.ts";
import { toolContent } from "../src/web/block-content.ts";
import { providerData, stepsOf, toolDisplay, turnModels } from "../src/web/timeline-display.ts";
import { compactRows } from "../src/web/turn-work.ts";
import { mailHref } from "../src/web/codex-blocks.ts";
import { splitAssistantContent } from "../src/web/structured-content.ts";
import { densities, widths, preset, highlightParts, tokenBreakdown } from "../src/web/agent-board.ts";

test("question tools survive compact mode and map option IDs, free text and keyed answers", () => {
  const item = { type: "tool_call", name: "ask_question", detail: { input: { questions: [
    { title: "Pick", options: [{ id: "a", text: "Blue" }], selected_option_ids: ["a"], write_in_response: "navy" },
  ] } } };
  const [q] = questionHistory(item);
  assert.equal(q.options[0].selected, true);
  assert.equal(q.custom, "navy");
  for (const name of ["askuserquestion", "request_user_input", "request_user_input_async", "ask", "ask_user", "ask_user_question", "question", "ask_question"]) {
    const [row] = compactRows([{ item: { ...item, name }, turnId: "turn", seqStart: 1, seqEnd: 1, timestamp: "", provider: "codex" }]);
    assert.ok(!row.work);
  }
  const [codex] = questionHistory({ type: "tool_call", name: "request_user_input", metadata: {
    questions: [{ id: "q", question: "Pick", options: ["A", "B", "C"] }], answers: { q: { answers: ["A", "C"] } },
  } });
  assert.deepEqual(codex.options.map(o => o.selected), [true, false, true]);
});

test("Codex async history distinguishes answers from dismissed options", () => {
  const parse = (text: string) => questionHistory({ type: "tool_call", name: "request_user_input_async", detail: { type: "plain_text", text } });
  assert.equal(parse("Where?\nHere\n\nWhen?\nToday")[1].custom, "Today");
  assert.deepEqual(parse("Pick\nA, B\n\nDismissed")[0].options.map(o => o.label), ["A", "B"]);
});

test("Antigravity steps, MCP and task actions", () => {
  const item = { name: "update_steps", detail: { input: JSON.stringify({ steps: [{ title: "One", status: "done" }, { title: "Two", status: "running" }] }) } };
  assert.equal(toolDisplay(item).summary, "1/2");
  assert.equal(stepsOf(item)[1].status, "in_progress");
  assert.equal(toolDisplay({ name: "call_mcp_tool", detail: { type: "shell", command: "MCP Tool find" } }).summary, "MCP / find");
  assert.equal(toolDisplay({ name: "call_mcp_tool", detail: { type: "unknown", input: { server_name: "docs", tool_name: "find" } } }).summary, "docs / find");
  for (const [Action, verb] of Object.entries({ kill: "Stop task", status: "Task status", list: "List tasks" })) {
    const task = toolDisplay({ name: "manage_task", detail: { input: { Action, TaskId: "path/id" } } });
    assert.equal(task.name, verb);
    assert.equal(task.summary, "id");
  }
});

test("mail headers and file directives stay local and encoded", () => {
  assert.equal(mailHref("To: a@b.co\nSubject: A & B\n\nHello?"), "mailto:a@b.co?subject=A%20%26%20B&body=Hello%3F");
  assert.equal(mailHref("To: javascript:alert(1)\nHi"), "");
  assert.equal(mailHref("To: a@b.co%0Abcc=x\nHi"), "");
  for (const directive of ['::file{path="a.png" size="5 KB"}', ':::file{path="a.txt"}\n:::', ':::visualization{path="plot.html"}\n:::', ':codex-file-citation{purpose="output" path="a.png"}', '\uE200visualize\uE202{"path":"/tmp/a.html"}\uE201']) {
    assert.equal(splitAssistantContent(directive)?.[0].type, "file");
  }
  assert.equal(splitAssistantContent('::file{path="https://example.com/a.png"}'), null);
});

test("board literal matching, settings validation and token proportions", () => {
  assert.deepEqual(highlightParts("<img>[A].*[a].*", "[a].*"), ["<img>", "[A].*", "", "[a].*", ""]);
  assert.deepEqual(highlightParts("safe", " "), ["safe"]);
  assert.equal(preset(densities, "bad"), "Standard");
  assert.equal(preset(widths, null), "Default");
  assert.equal(preset(widths, "Wide"), "Wide");
  assert.deepEqual(tokenBreakdown([{ label: "Input tokens", value: "1.5k" }, { label: "Cache read", value: "300" }, { label: "Output", value: "200" }]).map(t => t.percent), [75, 15, 10]);
  assert.deepEqual(tokenBreakdown([{ label: "Cost", value: "$1" }]), []);
});

test("turn snapshots prefer daemon fields and evict oldest turns", () => {
  const model = turnModels(2);
  const old = { model: "m1", thinking: "low" }, next = { model: "m2", thinking: "high" };
  model("one", old, "First");
  assert.equal(model("one", next, "Next"), "First · low");
  assert.equal(model("one", next, "Next", [{ label: "Model", value: "Actual" }, { label: "Reasoning effort", value: "medium" }]), "Actual · medium");
  model("two", next, "");
  model("three", next, "");
  assert.equal(model("one", next, ""), "m2 · high");
});

test("daemon model overrides never inherit thinking from an unrelated model", () => {
  const remember = turnModels();
  const agent = { model: "provider/alpha", thinking: "high" };
  const daemon = (value: string) => [{ label: "Model", value }];
  assert.equal(remember("t", agent, ""), "alpha · high");
  assert.equal(remember("t", agent, "Alpha", daemon("Alpha")), "Alpha · high");
  assert.equal(remember("t", agent, "Alpha", daemon("provider/alpha")), "provider/alpha · high");
  assert.equal(remember("t", agent, "Alpha", daemon("Beta")), "Beta");
});

test("provider data rejects primitives, arrays and inherited answers and preserves copyable metadata", () => {
  for (const value of [null, [], "[]", "null", '"abc"', 3, new Date()]) assert.deepEqual(providerData(value), {});
  const question = { id: "constructor", question: "Pick", options: ["X"] };
  const item = { type: "tool_call", name: "ask_question", metadata: { questions: [question], answers: { Pick: ["navy", "navy"] } } };
  assert.equal(questionHistory(item)[0].custom, "navy");
  assert.deepEqual(JSON.parse(toolContent(item, "question").copyText), item);
  assert.equal(questionHistory({ ...item, metadata: { questions: [question], answers: "XYZ" } })[0].options[0].selected, false);
  const task = toolDisplay({ name: "manage_task", detail: { input: { TaskId: "tasks/42/" } } });
  assert.deepEqual([task.name, task.summary], ["Task", "42"]);
  assert.equal(toolDisplay({ name: "call_mcp_tool", detail: { input: { tool: "find", server: {} } } }).summary, "MCP / find");
});

test("multi-line file cards consume their own closing delimiter", () => {
  for (const name of ["file", "visualization"]) {
    const parts = splitAssistantContent(':::' + name + '{path="plot.html"}\ncaption\nmore\n:::\nafter');
    assert.equal(parts?.[0].type, "file");
    assert.deepEqual(parts?.[1], { type: "markdown", text: "after" });
  }
});
