import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, shallowRef } from "vue";
import type { TimelineRow } from "../src/shared/wire.ts";
import { useNextSuggestion } from "../src/web/use-next-suggestion.ts";

function row(seq: number, item: TimelineRow["item"]): TimelineRow {
  return { seqStart: seq, seqEnd: seq, provider: "codex", timestamp: "2026-01-01T00:00:00Z", item };
}

test("useNextSuggestion pauses while cached, ignores stale replies and defers to plugin rows", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => scope.stop());
  const rows = shallowRef([
    row(1, { type: "user_message", text: "Check this" }),
    row(2, { type: "tool_call", text: "not for prediction" }),
    row(3, { type: "assistant_message", text: "Done" }),
  ]);
  let active = true;
  const calls: unknown[] = [], offered: string[] = [];
  let resolve!: (result: { status: string; text: string }) => void;
  const prediction = scope.run(() => useNextSuggestion({
    getRows: () => rows.value,
    isActivePane: () => active,
    request: (seq, messages) => new Promise(done => { calls.push({ seq, messages }); resolve = done; }),
    offer: (_seq, text) => offered.push(text),
  }))!;
  active = false;
  prediction.pauseSuggestion();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 0);
  active = true;
  prediction.scheduleSuggestion();
  t.mock.timers.tick(600);
  assert.deepEqual(calls, [{ seq: 3, messages: [{ role: "user", text: "Check this" }, { role: "assistant", text: "Done" }] }]);
  rows.value = [...rows.value, row(4, { type: "plugin", pluginId: "next-input" })];
  await nextTick();
  resolve({ status: "ready", text: "Stale" });
  await nextTick();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 1);
  assert.deepEqual(offered, []);
  assert.equal(prediction.nativeSuggestion.value, null);

  rows.value = [...rows.value.slice(0, 3), row(5, { type: "assistant_message", text: "Updated" })];
  await nextTick();
  t.mock.timers.tick(600);
  resolve({ status: "ready", text: "Deploy changes" });
  await nextTick();
  assert.deepEqual(offered, ["Deploy changes"]);
  assert.equal(prediction.nativeSuggestionRisky.value, true);
  prediction.scheduleSuggestion();
  t.mock.timers.tick(600);
  assert.equal(calls.length, 2);
});
