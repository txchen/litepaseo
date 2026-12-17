import test from "node:test";
import assert from "node:assert/strict";
import { HostBackgroundWork, type BackgroundWorkDriver } from "../src/server/background-work.ts";
import type { AgentBackgroundWorkItem } from "../src/shared/wire.ts";

const bgItem = (id: string, kind = "shell"): AgentBackgroundWorkItem => ({
  id,
  kind,
  description: `Run ${id}`,
  command: `npm run ${id}`,
  startedAt: "2026-11-23T00:00:00Z",
  canStop: true,
});

test("HostBackgroundWork lists, streams updates, stops items, and disposes cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise<void>((r) => setImmediate(r));
  let handlers: ((msg: { payload: unknown }) => void)[] = [];
  let stopped: { agentId: string; item: AgentBackgroundWorkItem }[] = [];
  let released = 0;
  let current: AgentBackgroundWorkItem[] = [bgItem("build")];

  const driver: BackgroundWorkDriver = {
    observeEvents: () => ({
      ready: Promise.resolve({}),
      subscribe: () => () => {},
      release: async () => {
        released++;
      },
    }),
    on: (_type, handler) => {
      handlers.push(handler);
      return () => {
        handlers = handlers.filter((h) => h !== handler);
      };
    },
    listAgentBackgroundWork: async () => ({ items: current, error: null }),
    stopAgentBackgroundWork: async (agentId, item) => {
      stopped.push({ agentId, item });
      current = current.filter((i) => i.id !== item.id);
      return { error: null };
    },
  };

  const bw = new HostBackgroundWork(driver);
  const seen: AgentBackgroundWorkItem[][] = [];
  const unwatch = bw.watch("agent-1", (items) => seen.push(items));
  await flush();
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.length, 1);
  assert.equal(seen[0]![0]!.id, "build");

  // Live update pushes a heartbeat alongside the task.
  for (const h of handlers) h({ payload: { agentId: "agent-1", items: [bgItem("build"), bgItem("hb-1", "monitor")] } });
  t.mock.timers.tick(550);
  await flush();
  assert.equal(seen.at(-1)!.length, 2);
  assert.equal(seen.at(-1)![1]!.kind, "monitor");

  // Stopping forwards the item and refreshes.
  await bw.stop("agent-1", bgItem("build"));
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0]!.agentId, "agent-1");
  await flush();
  assert.equal(seen.at(-1)!.length, 0);

  unwatch();
  await bw.dispose();
  assert.equal(released, 1);
});

test("HostBackgroundWork degrades gracefully on hosts without background-work support", async () => {
  const bw = new HostBackgroundWork({});
  const seen: AgentBackgroundWorkItem[][] = [];
  const unwatch = bw.watch("a1", (items) => seen.push(items));
  assert.deepEqual(seen, [[]]);
  await assert.rejects(() => bw.stop("a1", bgItem("x")), /does not support/);
  unwatch();
  await bw.dispose();
});

test("HostBackgroundWork live updates invalidate older in-flight list responses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolveList!: (val: { items: any[]; error: null }) => void;
  let onUpdateHandler!: (msg: { payload: unknown }) => void;
  const driver: BackgroundWorkDriver = {
    listAgentBackgroundWork: () => new Promise((r) => { resolveList = r; }),
    on: (_type, handler) => {
      onUpdateHandler = handler;
      return () => {};
    },
    observeEvents: () => ({
      ready: Promise.resolve(),
      subscribe: () => () => {},
      release: () => Promise.resolve(),
    }),
  };
  const bg = new HostBackgroundWork(driver);
  const snapshots: any[][] = [];
  const stop = bg.watch("a1", (items) => snapshots.push(items));

  // Live update removes all tasks before the earlier listAgentBackgroundWork resolves.
  onUpdateHandler({ payload: { agentId: "a1", items: [] } });
  resolveList({ items: [{ id: "stale", kind: "task", description: "old", startedAt: "2026-11-25T00:00:00Z" }], error: null });
  t.mock.timers.tick(560);
  await new Promise<void>((r) => setImmediate(r));

  assert.deepEqual(snapshots.at(-1), [], "stale list response must not resurrect removed background work");
  stop();
  await bg.dispose();
});
