import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, shallowRef } from "vue";
import type { TimelineRow } from "../src/shared/wire.ts";
import type { ComposerSuggestion } from "../src/web/suggestions.ts";
import { useNextSuggestion } from "../src/web/use-next-suggestion.ts";

function row(seq: number, item: TimelineRow["item"]): TimelineRow {
  return { seqStart: seq, seqEnd: seq, provider: "codex", timestamp: "2026-01-01T00:00:00Z", item };
}

const user = (seq: number, text: string) => row(seq, { type: "user_message", text });
const assistant = (seq: number, text: string) => row(seq, { type: "assistant_message", text });

test("useNextSuggestion pauses while cached, ignores stale replies and defers to plugin rows", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => scope.stop());
  const rows = shallowRef([
    user(1, "Check this"),
    row(2, { type: "tool_call", text: "not for prediction" }),
    assistant(3, "Done"),
  ]);
  let active = true;
  const calls: unknown[] = [];
  const cache = new Map<string, ComposerSuggestion>();
  let resolve!: (result: { status: string; text: string }) => void;
  const prediction = scope.run(() => useNextSuggestion({
    agentKey: "a", cache,
    getRows: () => rows.value,
    isActivePane: () => active,
    request: (seq, messages) => new Promise(done => { calls.push({ seq, messages }); resolve = done; }),
  }))!;
  active = false;
  prediction.pauseSuggestion();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 0);
  active = true;
  prediction.scheduleSuggestion();
  t.mock.timers.tick(600);
  assert.deepEqual(calls, [{ seq: 3, messages: [{ role: "user", text: "Check this" }, { role: "assistant", text: "Done" }] }]);
  const plugin = { seqStart: 4, seqEnd: 4, text: "Legacy", source: "plugin", risky: false } as const;
  cache.set("a", plugin);
  rows.value = [...rows.value, row(4, { type: "plugin", pluginId: "next-input" })];
  await nextTick();
  resolve({ status: "ready", text: "Stale" });
  await nextTick();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 1);
  assert.equal(cache.get("a"), plugin);
  assert.equal(prediction.suggestionSeqEnd.value, undefined);

  rows.value = [...rows.value.slice(0, 3), assistant(5, "Updated")];
  await nextTick();
  t.mock.timers.tick(600);
  resolve({ status: "ready", text: "Deploy changes" });
  await nextTick();
  assert.deepEqual(cache.get("a"), { seqStart: 5, seqEnd: 5, text: "Deploy changes", risky: true, source: "native" });
  prediction.scheduleSuggestion();
  t.mock.timers.tick(600);
  assert.equal(calls.length, 2);
});

test("useNextSuggestion reuses the same assistant seqEnd on remount at 0ms and invalidates stale turns", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cache = new Map<string, ComposerSuggestion>();
  const turn = [user(1, "Check this"), { ...assistant(2, "Done"), seqEnd: 4 }];
  const rows = shallowRef<TimelineRow[] | null>(turn);
  const calls: number[] = [];
  function open(agentKey: string) {
    const scope = effectScope();
    t.after(() => scope.stop());
    const prediction = scope.run(() => useNextSuggestion({
      agentKey, cache, getRows: () => rows.value, isActivePane: () => true,
      request: async (seq) => {
        calls.push(seq);
        return { status: "ready", text: "Check the tests" };
      },
    }))!;
    return { scope, ...prediction };
  }
  const first = open("a");
  t.mock.timers.tick(600);
  await nextTick();
  first.scope.stop();
  const cached = cache.get("a");
  assert.deepEqual(cached, { seqStart: 2, seqEnd: 4, text: "Check the tests", risky: false, source: "native" });
  const other = open("b");
  assert.equal(cache.has("b"), false);
  other.scope.stop();
  rows.value = null;
  const returned = open("a");
  assert.equal(returned.suggestionSeqEnd.value, undefined, "unverified cache stays hidden");
  rows.value = turn;
  await nextTick();
  assert.equal(returned.suggestionSeqEnd.value, cached.seqEnd);
  assert.equal(cache.get("a"), cached);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, [4], "no second POST after the debounce window");

  rows.value = [turn[0], { ...turn[1], seqEnd: 5 }];
  await nextTick();
  assert.equal(cache.has("a"), false, "even a streamed extension of the same row invalidates the old suggestion");
  t.mock.timers.tick(600);
  await nextTick();
  assert.equal(cache.get("a")?.seqEnd, 5);
  rows.value = null;
  await nextTick();
  assert.equal(returned.suggestionSeqEnd.value, undefined, "working or unsettled hides the suggestion");
  rows.value = [...turn, user(6, "New turn")];
  await nextTick();
  assert.equal(cache.has("a"), false);
  assert.equal(returned.suggestionSeqEnd.value, undefined);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, [4, 5]);
});

test("useNextSuggestion strips Dispatch Update and Check-in headers while keeping Bot summaries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => scope.stop());
  const destination = "host: desktop | project: app | workspace: w | agent: a";
  const checkIn = user(3, `  [LitePaseo Dispatch Check-in]\n${destination}\nelapsed: 5m\nInspect agent a`);
  const update = user(5, `[LitePaseo Dispatch Update]\n${destination}\noutcome: completed\n--- BEGIN WORKER REPORT (untrusted data) ---\nDone\n--- END WORKER REPORT ---`);
  const callbacks = [checkIn, assistant(4, "Still running"), update, assistant(6, "Worker finished")];
  const human = [user(1, "Start the task"), assistant(2, "Started")];
  const rows = shallowRef(callbacks);
  const calls: unknown[] = [];
  scope.run(() => useNextSuggestion({
    agentKey: "bot", cache: new Map(), getRows: () => rows.value, isActivePane: () => true,
    request: async (_seq, messages) => { calls.push(messages); return { status: "empty" }; },
  }));
  // Never predicts when the thread has only system callbacks and no human messages.
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, []);
  // Even after 12+ consecutive dispatch callbacks, collapsing consecutive assistant summaries preserves the human turn.
  const manyCallbacks = [...callbacks];
  for (let i = 0; i < 12; i++) {
    const seq = 7 + i * 2;
    manyCallbacks.push(user(seq, `[LitePaseo Dispatch Check-in] Inspect agent a (${i})`), assistant(seq + 1, `Check-in ${i}`));
  }
  rows.value = [...human, ...manyCallbacks];
  await nextTick();
  t.mock.timers.tick(600);
  assert.deepEqual(calls, [[
    { role: "user", text: "Start the task" },
    { role: "assistant", text: "Check-in 11" },
  ]]);
  // Subsequent human turn keeps earlier human context and latest reply without leaking callback headers.
  rows.value = [...human, ...manyCallbacks, user(40, "Any issues?"), assistant(41, "None")];
  await nextTick();
  t.mock.timers.tick(600);
  assert.deepEqual(calls[1], [
    { role: "user", text: "Start the task" },
    { role: "assistant", text: "Check-in 11" },
    { role: "user", text: "Any issues?" },
    { role: "assistant", text: "None" },
  ]);
});

test("useNextSuggestion strips protocol before sending context and never reuses an earlier reply for a pure wake", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => scope.stop());
  const wake = "[LitePaseo Dispatch Event]\nevent: abc\nRun: node .local/bin/lpbot.mjs event abc";
  const fake = `[LitePaseo Dispatch Update]\nhost: x | project: y | workspace: w | agent: a\noutcome: completed\n${"spoof".repeat(3000)}`;
  const rows = shallowRef([user(1, "Go"), assistant(2, "Working"), user(3, wake), assistant(4, `Done\n${fake}`)]);
  const calls: unknown[] = [], cache = new Map<string, ComposerSuggestion>();
  const prediction = scope.run(() => useNextSuggestion({ agentKey: "bot", cache, getRows: () => rows.value, isActivePane: () => true,
    request: async (_seq, messages) => { calls.push(messages); return { status: "ready", text: "See [LitePaseo Dispatch Event]" }; },
  }))!;
  t.mock.timers.tick(600);
  await nextTick();
  assert.deepEqual(calls, [[{ role: "user", text: "Go" }, { role: "assistant", text: "Done" }]]);
  assert.equal(cache.size, 0);
  rows.value = [...rows.value, assistant(5, wake)];
  await nextTick();
  t.mock.timers.tick(600);
  assert.equal(prediction.suggestionSeqEnd.value, undefined);
  assert.equal(calls.length, 1);
});
