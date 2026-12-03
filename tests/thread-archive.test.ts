import test from "node:test";
import assert from "node:assert/strict";
import { effectScope, ref } from "vue";
import { useThreadActions } from "../src/web/use-thread-actions.ts";
import { confirmRequest } from "../src/web/confirm.ts";
import type { WorkspaceSummary } from "../src/shared/wire.ts";
import type { DirectoryStore } from "../src/web/directory-store.ts";

 test("archive actions preserve selection on cancellation, confirm force and surface kept directory", async () => {
  const thread = { key: "h:w", hostId: "h", id: "w", name: "Work" } as WorkspaceSummary;
  const selectedThread = ref<string | null>(thread.key), selectedKey = ref<string | null>("h:a");
  const calls: unknown[] = [];
  let mode = "canceled";
  const scope = effectScope();
  const actions = scope.run(() => useThreadActions({
    api: async (_path, _method, body) => {
      calls.push(body);
      if (_path.endsWith("/undo-archive")) return { ok: true };
      if (mode === "canceled") return { canceled: true, error: "Archive canceled", archivedAt: null };
      if (!(body as { force?: boolean }).force) throw new Error("Worktree has uncommitted changes");
      return { directoryLeftBehind: { path: "/repo/work", reason: "uncommitted changes" } };
    },
    action: async fn => { await fn(); },
    directory: {} as DirectoryStore<WorkspaceSummary>,
    selectedThread, selectedKey, activeThread: ref(null), readyKey: ref(null), viewingConversation: ref(false), hostLabels: ref(new Map()), closeDetail() {},
  }))!;
  try {
    let pending = actions.archiveThread(thread);
    confirmRequest.value!.answer(true);
    await pending;
    assert.equal(selectedThread.value, thread.key);
    assert.equal(actions.archiveUndo.value, null);
    mode = "dirty";
    pending = actions.archiveThread(thread);
    confirmRequest.value!.answer(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(confirmRequest.value?.confirmLabel, "Force archive");
    assert.equal(confirmRequest.value?.danger, true);
    confirmRequest.value!.answer(false);
    await pending;
    assert.equal(selectedThread.value, thread.key);
    pending = actions.archiveThread(thread);
    confirmRequest.value!.answer(true);
    await new Promise(resolve => setImmediate(resolve));
    confirmRequest.value!.answer(true);
    await pending;
    assert.deepEqual(calls.at(-1), { force: true });
    assert.equal(selectedThread.value, null);
    assert.match(actions.archiveNotice.value, /archived|Archived/);
    assert.match(actions.archiveNotice.value, /kept.*\/repo\/work.*uncommitted changes/);
    assert.deepEqual(actions.archiveUndo.value, [thread]);
    await actions.undoArchive();
    assert.equal(actions.archiveNotice.value, "");
  } finally { actions.dismissArchiveUndo(); scope.stop(); }
});

test("route-to-action mixed archive batch excludes cancellation and declined/failed force from Undo", async t => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { Store } = await import("../src/server/store.ts");
  const { Hosts } = await import("../src/server/hosts.ts");
  const { createApp } = await import("../src/server/app.ts");
  const { useApi } = await import("../src/web/use-api.ts");
  const path = mkdtempSync(join(tmpdir(), "archive-actions-"));
  const store = new Store(path), hosts = new Hosts();
  const restored: string[] = [], forced: string[] = [];
  hosts.clients.set("h", { driver: {
    archiveWorkspace: async (id: string, _unused: unknown, options?: { force?: boolean }) => {
      if (id === "cancel") return { canceled: true, error: "Archive canceled", archivedAt: null };
      if (id === "decline" || id === "fail") {
        if (!options?.force) return { error: "Worktree has uncommitted changes" };
        forced.push(id); return { error: "Force archive failed" };
      }
      return { archivedAt: "2026-01-01", directoryLeftBehind: { path: "/work", reason: "dirty" } };
    },
    undoWorkspaceArchive: async (id: string) => { restored.push(id); },
  } } as never);
  const app = createApp(store, hosts, "token", path);
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => app.request(String(url), { ...init, headers: { ...init?.headers, authorization: "Bearer token" } }));
  const threads = ["success", "cancel", "decline", "fail"].map(id => ({ key: `h:${id}`, hostId: "h", id, name: id }) as WorkspaceSummary);
  const scope = effectScope();
  const api = useApi({ authenticated: ref(true), onUnauthorized() {} });
  const selectedThread = ref<string | null>("h:cancel");
  const actions = scope.run(() => useThreadActions({ ...api, directory: {} as DirectoryStore<WorkspaceSummary>, selectedThread, selectedKey: ref(null), activeThread: ref(null), readyKey: ref(null), viewingConversation: ref(false), hostLabels: ref(new Map()), closeDetail() {} }))!;
  try {
    const pending = actions.archiveThreads(threads);
    confirmRequest.value!.answer(true);
    while (!confirmRequest.value) await new Promise(resolve => setImmediate(resolve));
    confirmRequest.value.answer(false);
    while (!confirmRequest.value) await new Promise(resolve => setImmediate(resolve));
    confirmRequest.value.answer(true);
    await pending;
    assert.equal(api.error.value, "Force archive failed");
    assert.deepEqual(forced, ["fail"]);
    assert.deepEqual(actions.archiveUndo.value, [threads[0]]);
    assert.equal(selectedThread.value, "h:cancel");
    assert.match(actions.archiveNotice.value, /Archive canceled/);
    await actions.undoArchive();
    assert.deepEqual(restored, ["success"]);
    assert.equal(actions.archiveNotice.value, "Archive canceled");
  } finally { actions.dismissArchiveUndo(); scope.stop(); store.close(); rmSync(path, { recursive: true, force: true }); }
});
