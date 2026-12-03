import test from "node:test";
import assert from "node:assert/strict";
import { modelSelection } from "../src/web/model-selection.ts";
const models = [{ id: "old", label: "Old", legacy: true }, { id: "a", label: "A" }, { id: "b", label: "B" }];
test("model-selection honors shownModels order and keeps hidden and legacy selections reachable", () => {
  const groups = modelSelection(models, ["b", "missing", "a"], "old");
  assert.deepEqual(groups.preferred.map((m) => m.id), ["b", "a"]);
  assert.deepEqual(groups.legacy.map((m) => m.id), ["old"]);
  assert.deepEqual(modelSelection(models, ["b"], "a").more.map((m) => m.id), ["a"]);
  assert.equal(modelSelection(models, [], "unknown").missingCurrent, "unknown");
});
test("model-selection default and reset separate legacy models", () => {
  for (const shown of [undefined, []]) {
    const groups = modelSelection(models, shown, "old");
    assert.deepEqual(groups.preferred.map((m) => m.id), ["a", "b"]);
    assert.deepEqual(groups.legacy.map((m) => m.id), ["old"]);
  }
  assert.deepEqual(modelSelection(models, ["old"]).preferred.map((m) => m.id), ["old"]);
});
