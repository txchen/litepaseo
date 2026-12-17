import test from "node:test";
import assert from "node:assert/strict";
import { questionsFor, questionAnswers } from "../src/web/questions.ts";
import { questionHistory } from "../src/web/question-history.ts";
import { toolContent } from "../src/web/block-content.ts";
import { compactRows } from "../src/web/turn-work.ts";
import { providerData } from "../src/web/timeline-display.ts";
const permission = (questions: unknown[], name = "request_user_input") => ({ id: "p", kind: "question", name, input: { questions } });
test("Codex/Pi header answers encode single, multiple, free text and secrets", () => {
  const questions = questionsFor(permission([
    { header: "Plan", question: "Choose", options: [{ label: "First" }, { label: "Second" }] },
    { header: "Scope", question: "Choose several", multiSelect: true, isOther: true, options: [{ label: "Tests" }, { label: "Docs" }] },
    { header: "Token", question: "Secret", isSecret: true },
  ]))!;
  assert.equal(questions[2].secret, true);
  assert.throws(() => questionAnswers(questions, []), /Answer Plan/);
  assert.deepEqual(questionAnswers(questions, [
    { selected: ["First"], text: "ignored: other is not allowed" },
    { selected: ["Tests", "Docs"], text: "UI" },
    { selected: [], text: "secret" },
  ]), { answers: { Plan: "First", Scope: "Tests, Docs, UI", Token: "secret" } });
});
test("Claude supports an alternative answer and malformed schemas fall back intact", () => {
  const q = { header: "Choice", question: "Choose", options: [{ label: "Default" }] };
  const questions = questionsFor(permission([q], "AskUserQuestion"))!;
  assert.deepEqual(questionAnswers(questions, [{ selected: ["Default"], text: "My answer" }]), { answers: { Choice: "My answer" } });
  assert.equal(questionsFor(permission([q, q])), null);
  assert.equal(questionsFor(permission([{ ...q, options: [null] }])), null);
  assert.equal(questionsFor(permission([{ title: "Unknown schema" }])), null);
});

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

test("provider data rejects primitives, arrays and inherited answers and preserves copyable metadata", () => {
  for (const value of [null, [], "[]", "null", '"abc"', 3, new Date()]) assert.deepEqual(providerData(value), {});
  const question = { id: "constructor", question: "Pick", options: ["X"] };
  const item = { type: "tool_call", name: "ask_question", metadata: { questions: [question], answers: { Pick: ["navy", "navy"] } } };
  assert.equal(questionHistory(item)[0].custom, "navy");
  assert.deepEqual(JSON.parse(toolContent(item, "question").copyText), item);
  assert.equal(questionHistory({ ...item, metadata: { questions: [question], answers: "XYZ" } })[0].options[0].selected, false);
});
