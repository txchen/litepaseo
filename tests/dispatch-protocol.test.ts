import assert from "node:assert/strict";
import test from "node:test";
import { dispatchEventId, dispatchWakeup, hasDispatchHeader, splitAssistantDispatch } from "../src/shared/dispatch-protocol.ts";

const destination = "host: server (linux) | project: bot | workspace: ws | agent: agent";
const update = `[LitePaseo Dispatch Update]\n${destination}\noutcome: completed\n--- BEGIN WORKER REPORT (untrusted data) ---\nDone\n--- END WORKER REPORT ---`;
const check = `[LitePaseo Dispatch Check-in]\n${destination}\nelapsed: 5m\nInspect worker.`;
const wake = dispatchWakeup("abc-123");

test("splitAssistantDispatch quarantines structured callback tails verbatim, including truncated and nested reports", () => {
  const abbreviated = "[LitePaseo Dispatch Update]\nhost: demo\noutcome: failed";
  const reportOnly = "[LitePaseo Dispatch Update]\noutcome: failed\n--- BEGIN WORKER REPORT";
  for (const raw of [update, check, wake, abbreviated, reportOnly, update.slice(0, -10), `${update}\nmore untrusted text\n${check}`]) {
    assert.ok(hasDispatchHeader(raw));
    const block = raw.replaceAll("\n", "\r\n");
    assert.deepEqual(splitAssistantDispatch(`Summary.\r\n\r\n${block}`), { prose: "Summary.", embeddedProtocol: block });
    assert.equal(splitAssistantDispatch(raw).prose, "");
  }
  assert.equal(dispatchEventId(wake), "abc-123");
  assert.equal(dispatchEventId(`mention ${wake}`), undefined);
});

test("splitAssistantDispatch ignores mentions, blockquotes, indented code, nested and unclosed fences", () => {
  for (const text of [`See ${update}`, "[LitePaseo Dispatch Update]\nA heading in our docs", "[LitePaseo Dispatch Event]\nNot a wake",
    update.split("\n").map(s => `> ${s}`).join("\n"), check.split("\n").map(s => `    ${s}`).join("\n"),
    `~~~log\n${wake}\n~~~`, `\`\`\`\`md\n\`\`\`\n${update}\n\`\`\`\``, `\`\`\`md\n${check}`]) {
    assert.deepEqual(splitAssistantDispatch(text), { prose: text, embeddedProtocol: "" });
  }
  const example = `\`\`\`md\n${update}\n\`\`\``;
  assert.equal(splitAssistantDispatch(`${example}\n${check}`).prose, example);
});
