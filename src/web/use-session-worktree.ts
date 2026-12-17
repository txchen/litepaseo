import { computed, ref, watch, type Ref } from "vue";
import type { CheckoutWorktreeOption } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";

export function useSessionWorktree(
  request: Api,
  hostId: Readonly<Ref<string>>,
  cwd: Readonly<Ref<string>>,
  workspaceId: () => string | null | undefined,
) {
  const useWorktree = ref(false);
  const worktreeKind = ref<"new" | "branch" | "pr" | "existing">("new");
  const branch = ref("");
  const checkoutBranch = ref("");
  const branches = ref<string[]>([]);
  const loadingBranches = ref(false);
  const prNumber = ref("");
  const existingWorktrees = ref<CheckoutWorktreeOption[]>([]);
  const selectedWorktreePath = ref("");
  const loadingWorktrees = ref(false);

  let worktreeSeq = 0;
  async function loadWorktrees() {
    if (!hostId.value || !cwd.value || workspaceId()) return;
    const seq = ++worktreeSeq;
    loadingWorktrees.value = true;
    try {
      const list = (await request(
        `/hosts/${encodeURIComponent(hostId.value)}/worktrees?cwd=${encodeURIComponent(cwd.value)}`,
      )) as CheckoutWorktreeOption[];
      if (seq !== worktreeSeq) return;
      existingWorktrees.value = Array.isArray(list) ? list : [];
      if (!existingWorktrees.value.some((w) => w.path === selectedWorktreePath.value)) {
        selectedWorktreePath.value = existingWorktrees.value.find((w) => !w.containsCwd)?.path ?? existingWorktrees.value[0]?.path ?? "";
      }
    } catch {
      if (seq === worktreeSeq) existingWorktrees.value = [];
    } finally {
      if (seq === worktreeSeq) loadingWorktrees.value = false;
    }
  }

  let branchSeq = 0;
  async function loadBranches() {
    if (!hostId.value || !cwd.value || workspaceId()) return;
    const seq = ++branchSeq;
    loadingBranches.value = true;
    try {
      const res = await request(
        `/hosts/${encodeURIComponent(hostId.value)}/branches?cwd=${encodeURIComponent(cwd.value)}`,
      );
      if (seq !== branchSeq) return;
      branches.value = Array.isArray(res?.branches) ? res.branches : [];
      if (!checkoutBranch.value && branches.value.length) checkoutBranch.value = branches.value[0]!;
    } catch {
      if (seq === branchSeq) branches.value = [];
    } finally {
      if (seq === branchSeq) loadingBranches.value = false;
    }
  }

  watch([hostId, cwd], () => {
    branchSeq++;
    worktreeSeq++;
    loadingBranches.value = loadingWorktrees.value = false;
    branches.value = [];
    checkoutBranch.value = "";
    existingWorktrees.value = [];
    selectedWorktreePath.value = "";
  });

  watch([useWorktree, worktreeKind, hostId, cwd], ([use, kind]) => {
    if (use && kind === "existing") void loadWorktrees();
    if (use && kind === "branch") void loadBranches();
  });
  const parsedPrNumber = computed(() => {
    const n = Number(prNumber.value.trim().replace(/^#/, ""));
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  const worktreeValid = computed(() => {
    if (workspaceId() || !useWorktree.value) return true;
    if (worktreeKind.value === "new") return !!branch.value.trim();
    if (worktreeKind.value === "branch") return !!checkoutBranch.value.trim();
    if (worktreeKind.value === "pr") return parsedPrNumber.value !== null;
    return !!selectedWorktreePath.value;
  });

  return {
    useWorktree, worktreeKind, branch, checkoutBranch, prNumber, selectedWorktreePath,
    branches, loadingBranches, existingWorktrees, loadingWorktrees, parsedPrNumber, worktreeValid,
  };
}
