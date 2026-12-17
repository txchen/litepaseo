import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, nextTick, ref } from "vue";
import { useSessionWorktree } from "../src/web/use-session-worktree.ts";

test("useSessionWorktree rejects stale branch and worktree results after a host or directory change", async (t) => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const host = ref("a"), cwd = ref("/repo");
  const pending: ((value: unknown) => void)[] = [];
  const tree = scope.run(() => useSessionWorktree(
    () => new Promise(resolve => pending.push(resolve)), host, cwd, () => null,
  ))!;
  tree.useWorktree.value = true;
  tree.worktreeKind.value = "branch";
  await nextTick();
  host.value = "b";
  await nextTick();
  pending[0]!({ branches: ["stale"] });
  await nextTick();
  assert.equal(tree.loadingBranches.value, true);
  assert.equal(tree.checkoutBranch.value, "");
  pending[1]!({ branches: ["main"] });
  await nextTick();
  assert.equal(tree.checkoutBranch.value, "main");

  tree.worktreeKind.value = "existing";
  await nextTick();
  cwd.value = "/other";
  await nextTick();
  assert.equal(tree.checkoutBranch.value, "");
  pending[3]!([{ path: "/other", containsCwd: true }, { path: "/feature", containsCwd: false }]);
  await nextTick();
  pending[2]!([{ path: "/stale" }]);
  await nextTick();
  assert.equal(tree.selectedWorktreePath.value, "/feature");
  assert.equal(tree.loadingWorktrees.value, false);
  assert.equal(tree.worktreeValid.value, true);
});
