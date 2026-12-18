import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/server/app.ts";
import { nextBotRun } from "../src/server/bot-cron.ts";
import { BotManager } from "../src/server/bot-manager.ts";
import { Hosts } from "../src/server/hosts.ts";
import { ServerSendQueue } from "../src/server/send-queue.ts";
import { Store } from "../src/server/store.ts";
import type { BotSchedule, BotScheduleRun } from "../src/shared/wire.ts";
import { daemon } from "./bot-daemon.ts";

const next = (cron: string, from: string, zone = "UTC") => new Date(nextBotRun(cron, Date.parse(from), zone)!).toISOString();
test("Bot cron: h23 midnight, numeric fields, Vixie DOM/DOW OR, strict validation and bounded search", () => {
  assert.equal(next("0 0 * * *", "2026-02-01T18:29:59Z", "Asia/Kolkata"), "2026-02-01T18:30:00.000Z");
  assert.equal(next("0 0 10 * 0", "2026-02-01"), "2026-02-08T00:00:00.000Z");
  assert.equal(next("0 0 10 * 0", "2026-02-08"), "2026-02-10T00:00:00.000Z");
  assert.equal(next("0 0 29 2 *", "2024-02-29"), "2028-02-29T00:00:00.000Z");
  for (const cron of ["0 0 * * 7", "0 0 * * SUN", "0 0 * *", "0/15 * * * *", "0 0 30 2 *"]) assert.throws(() => next(cron, "2026-01-01"));
  for (const zone of ["America/Fiction", "+01:00"]) assert.throws(() => next("* * * * *", "2026-01-01", zone));
});
test("Bot cron: only a bare star disables DOM/DOW OR, not steps or mixed lists in either order", () => {
  for (const cron of ["0 9 */2 * 1", "0 9 */2,10 * 1", "0 9 10,*/2 * 1"]) {
    assert.equal(next(cron, "2026-02-01T10:00Z"), "2026-02-02T09:00:00.000Z"); // Monday, even day
    assert.equal(next(cron, "2026-02-02T10:00Z"), "2026-02-03T09:00:00.000Z"); // Tuesday, odd day
  }
  assert.equal(next("0 9 10 * */2", "2026-02-01T10:00Z"), "2026-02-03T09:00:00.000Z");
  assert.equal(next("0 9 10 * */2", "2026-04-09T10:00Z"), "2026-04-10T09:00:00.000Z");
});
test("Bot cron: spring gap skipped and repeated wall slots emitted only on first occurrence, even inside fold", () => {
  const ny = "America/New_York";
  assert.equal(next("30 2 * * *", "2026-03-08T05:00Z", ny), "2026-03-09T06:30:00.000Z");
  const first = next("30 1 * * *", "2026-11-01T04:00Z", ny);
  assert.equal(first, "2026-11-01T05:30:00.000Z");
  assert.equal(next("30 1 * * *", first, ny), "2026-11-02T06:30:00.000Z");
  assert.equal(next("*/15 * * * *", "2026-11-01T05:45Z", ny), "2026-11-01T07:00:00.000Z");
  assert.equal(next("30 1 * * *", "2026-11-01T06:10Z", ny), "2026-11-02T06:30:00.000Z");
});

async function until(ok: () => unknown) {
  for (let i = 0; i < 500; i++) { if (ok()) return; await delay(5); }
  assert.fail(`Timed out waiting for ${ok}`);
}
const workspaceId = "wks_bbbbbbbbbbbbbbbb", agentId = randomUUID(), cookie = randomUUID();
const job = { name: "Daily report", prompt: "Summarize", cron: "* * * * *", timezone: "UTC" };
const threadJob = { ...job, targetMode: "thread", targetWorkspaceId: workspaceId };
function environment(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "lpbot-schedules-")), cwd = join(home, "bot");
  mkdirSync(cwd);
  const store = new Store(home), hosts = new Hosts(), bot = daemon("bot", cwd);
  const { id: hostId } = store.addHost("bot", "local");
  store.setBotConfig({ hostId, enabled: true, botCwd: cwd, configGeneration: 1, provider: "pi", model: "default" });
  store.saveBotThread({ workspaceId, hostId, pinned: false, title: "Coordinator", archivedAt: null, deletedAt: null, createdAt: 1, updatedAt: 1 });
  store.enrollBotAgent(hostId, workspaceId, agentId, cookie);
  bot.workspace(workspaceId); bot.agent(agentId, workspaceId);
  const attach = async (dispose: () => void) => {
    t.after(async () => { dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
    hosts.attach(hostId, bot.driver as never, bot.api as never);
    await until(() => bot.state.file);
  };
  return { home, cwd, store, bot, hosts, hostId, attach };
}
async function fixture(t: TestContext) {
  const env = environment(t), { store, hosts, bot } = env;
  const queue = new ServerSendQueue(store, hosts), manager = new BotManager(store, hosts, queue);
  await env.attach(() => { manager.dispose(); queue.close(); });
  const scheduler = manager.scheduler;
  let slot = Date.now() - 60_000;
  const due = (s: BotSchedule, now = ++slot) => store.saveBotSchedule({ ...store.botSchedule(s.id)!, nextRunAt: now });
  const logs = (s: BotSchedule) => store.botScheduleLogs(s.id);
  async function finish(run: BotScheduleRun, error = false) {
    bot.agent(run.botAgentId!, run.botWorkspaceId!);
    bot.turn(run.botAgentId!, run.messageId!, "Result", false);
    bot.agent(run.botAgentId!, run.botWorkspaceId!, { status: error ? "error" : "idle" });
    await until(() => store.botScheduleRun(run.id)?.endedAt);
    assert.equal(store.botScheduleRun(run.id)?.outcome, error ? "failed" : "completed");
  }
  return { ...env, queue, manager, scheduler, due, logs, finish };
}

test("BotScheduler claims before RPC, enforces UNIQUE even for a rewound slot, grace inclusive at five minutes, no burst", async t => {
  const { scheduler, store, bot, due, logs } = await fixture(t);
  const a = scheduler.write(job), b = scheduler.write(job), now = Date.now();
  due(a, now - 300000); due(b, now - 300001);
  const create = bot.driver.createWorkspace;
  let before: BotScheduleRun | undefined;
  bot.driver.createWorkspace = async input => {
    before = logs(a)[0];
    assert.ok(store.botSchedule(a.id)!.nextRunAt! > now);
    return create(input);
  };
  await Promise.all([scheduler.tick(now), scheduler.tick(now)]);
  assert.equal(before!.outcome, "running"); assert.equal(before!.scheduledFor, now - 300000);
  assert.equal(before!.messageId, bot.state.launches[0].agent.clientMessageId);
  assert.equal(logs(b).length, 0); assert.ok(store.botSchedule(b.id)!.nextRunAt! > now);
  due(a, now - 300000); await scheduler.tick(now);
  assert.equal(logs(a).length, 1); assert.equal(bot.state.launches.length, 1);
});

test("BotScheduler tick isolates bad schedules during both rescheduling and triggering", async t => {
  const { scheduler, store, logs, due } = await fixture(t);
  const now = Date.now();
  for (const nextRunAt of [null, now]) store.saveBotSchedule({ ...scheduler.write(job), cron: "invalid", nextRunAt });
  const good = scheduler.write(job);
  due(good, now);
  await scheduler.tick(now);
  assert.equal(logs(good)[0].outcome, "running");
});

test("BotScheduler manual run publishes the new lastRunAt when auto-pausing a removed target", async t => {
  const { scheduler, bot, store } = await fixture(t);
  const s = scheduler.write(threadJob);
  bot.workspaces.delete(workspaceId);
  bot.snapshot("workspaces");
  const run = (await scheduler.run(s.id))!;
  assert.equal(run.outcome, "failed");
  assert.equal(scheduler.views.get(s.id)?.pauseReason, "target_thread_removed");
  assert.equal(scheduler.views.get(s.id)?.lastRunAt, run.startedAt);
  assert.equal(store.botSchedule(s.id)?.lastRunAt, run.startedAt);
});

test("BotScheduler gates both mirrors, skips offline, auto-pauses missing targets only after sync and publishes an alert", async t => {
  const { scheduler, manager, store, bot, due, logs } = await fixture(t);
  const s = scheduler.write(threadJob), d = scheduler.write(job);
  bot.connect("disconnected");
  due(s); await scheduler.tick();
  assert.equal(logs(s)[0].outcome, "skipped_offline"); assert.ok(logs(s)[0].endedAt);
  bot.state.hold = "agents"; bot.workspaces.delete(workspaceId); bot.connect("connected");
  due(s); due(d); await scheduler.tick();
  assert.equal(logs(s)[0].outcome, "skipped_offline"); assert.equal(logs(d)[0].outcome, "skipped_offline");
  assert.equal(store.botSchedule(s.id)?.status, "active"); assert.equal(bot.state.launches.length, 0);
  bot.snapshot("agents");
  await until(() => store.botSchedule(s.id)?.status === "paused");
  assert.equal(store.botSchedule(s.id)?.pauseReason, "target_thread_removed");
  assert.equal(store.botSchedule(s.id)?.nextRunAt, null); assert.match(manager.summary().alerts.join(), /Daily report.*thread removed/);
  assert.throws(() => scheduler.resume(s.id));
  scheduler.write({ targetMode: "new" }, s.id); scheduler.resume(s.id);
  assert.deepEqual(manager.summary().alerts, []);
});

test("BotScheduler skips running, waiting, needs_input and pending local or host queues; serializes shared targets", async t => {
  const { scheduler, queue, bot, hostId, due, logs } = await fixture(t);
  const s = scheduler.write(threadJob);
  for (const extra of [{}, { status: "idle", waitingOn: 1 }, { pendingPermissions: [{ name: "ok", id: "p", kind: "tool" }] }]) {
    bot.agent(agentId, workspaceId, extra);
    due(s); await scheduler.tick();
    assert.equal(logs(s)[0].outcome, "skipped_running"); assert.ok(logs(s)[0].endedAt);
  }
  bot.agent(agentId, workspaceId, { status: "idle" });
  const list = bot.driver.listAgentQueue;
  bot.driver.listAgentQueue = async () => ({ items: [{ id: "queued" }] as never });
  assert.equal((await scheduler.run(s.id))?.outcome, "skipped_running");
  bot.driver.listAgentQueue = list;
  const other = scheduler.write(threadJob);
  due(s); due(other); await scheduler.tick();
  assert.equal(bot.state.sends.length, 1);
  assert.equal(logs(other)[0].outcome, "skipped_running");
  scheduler.delete(s.id);
  queue.add({ id: randomUUID(), host: hostId, agent: agentId, text: "waiting", paused: true, attachmentNames: [], prepared: { images: [], attachments: [] } });
  assert.equal((await scheduler.run(other.id))?.outcome, "skipped_running");
  assert.equal(bot.state.sends.length, 1);
});

test("BotScheduler waits for the live agent even when the timeline precedes the running mirror update", async t => {
  const { scheduler, bot, logs } = await fixture(t);
  const s = scheduler.write(threadJob);
  for (const status of ["error", "idle"]) {
    const previous = bot.agent(agentId, workspaceId, { status, lastError: status === "error" ? "previous" : null });
    const entries: { item: Record<string, string> }[] = [];
    bot.driver.sendAgentMessage = async (id, _, options) => {
      entries.push({ item: { type: "user_message", clientMessageId: options.messageId } });
      if (status === "idle") entries.push({ item: { type: "assistant_message", text: "Partial" } });
      bot.state.timelines.set(id, entries);
      bot.state.fetch = { agent: { ...previous, status: "running" } };
      return { deliveryStatus: "sent" };
    };
    const run = (await scheduler.run(s.id))!;
    assert.equal(run.outcome, "running");
    if (status === "error") {
      bot.state.fetch = { agent: previous };
      await scheduler.tick();
      assert.equal(logs(s)[0].outcome, "running"); // an unchanged pre-send error is not this turn's error
    }
    entries.push({ item: { type: "assistant_message", text: "Done" } });
    for (const extra of [{ status: "initializing" }, { activeTurn: {} }, { pendingPermissions: [{}] }, { waitingOn: 1 }]) {
      bot.state.fetch = { agent: { ...previous, status: "idle", ...extra } };
      await scheduler.tick();
      assert.equal(logs(s)[0].outcome, "running");
    }
    bot.state.fetch = { agent: { ...previous, status: "idle" } };
    await scheduler.tick();
    assert.equal(logs(s)[0].outcome, "completed");
  }
});

test("BotScheduler attributes errors only to a newer live update or a matching turn's timeline error", async t => {
  const { scheduler, bot, logs } = await fixture(t);
  const s = scheduler.write(threadJob);
  bot.agent(agentId, workspaceId, { status: "idle" });
  const previous = bot.agent(agentId, workspaceId, { status: "error", lastError: "previous" });
  for (const source of ["live", "timeline"]) {
    bot.state.fetch = { agent: previous };
    const run = (await scheduler.run(s.id))!;
    bot.state.timelines.set(agentId, [{ item: { type: "user_message", messageId: run.messageId } },
      { item: { type: "assistant_message", text: "Partial" } }]);
    await scheduler.tick();
    assert.equal(logs(s)[0].outcome, "running");
    if (source === "live") bot.state.fetch = { agent: { ...previous, updatedAt: new Date(Date.parse(previous.updatedAt) + 1).toISOString(), lastError: source } };
    else bot.state.timelines.get(agentId)!.push({ item: { type: "error", message: source } });
    await scheduler.tick();
    assert.equal(logs(s)[0].outcome, "failed");
    assert.equal(logs(s)[0].error, source);
  }
});

test("BotScheduler skips unsupported queue RPCs and finds scheduled turns up to three timeline pages deep", async t => {
  const { scheduler, bot, logs } = await fixture(t);
  bot.agent(agentId, workspaceId, { status: "idle" });
  bot.features.agentMessageQueue = false;
  let queueCalls = 0;
  bot.driver.listAgentQueue = async () => { queueCalls++; return { items: [] }; };
  const s = scheduler.write(threadJob);
  for (const count of [200, 400, 600]) {
    const run = (await scheduler.run(s.id))!;
    assert.equal(run.outcome, "running");
    bot.state.timelines.set(agentId, [{ item: { type: "user_message", clientMessageId: run.messageId } },
      ...Array.from({ length: count }, () => ({ item: { type: "thinking" } })), { item: { type: "assistant_message", text: "Done" } }]);
    bot.state.pages.length = 0;
    await scheduler.tick(Date.now(), true);
    assert.deepEqual(bot.state.pages.map(p => p.direction), count === 200 ? ["tail", "before"] : ["tail", "before", "before"]);
    assert.equal(logs(s)[0].outcome, count === 600 ? "uncertain" : "completed");
  }
  assert.equal(queueCalls, 0);
});

test("BotScheduler deleting a schedule clears dedicated badges in storage and the active thread stream", async t => {
  const { scheduler, manager, store } = await fixture(t);
  const s = scheduler.write(job);
  const id = (await scheduler.run(s.id))!.botWorkspaceId!;
  assert.equal(manager.threads.get(id)?.scheduleId, s.id);
  const seq = manager.threads.seq;
  scheduler.delete(s.id);
  assert.equal(store.botThread(id)?.scheduleId, null);
  assert.equal(manager.threads.get(id)?.scheduleId, null);
  assert.deepEqual(manager.threads.changesSince(seq), [{ key: id, value: store.botThread(id) }]);
});

test("BotScheduler dedicated thread launches with overrides, reuses, recreates on archive/delete, new always spawns", async t => {
  const { scheduler, manager, store, bot, finish } = await fixture(t);
  const s = scheduler.write({ ...job, provider: "codex", model: "m", modeId: "auto", thinkingOptionId: "high" });
  const first = (await scheduler.run(s.id))!;
  assert.equal(first.outcome, "running");
  const launch = bot.state.launches[0];
  assert.equal(launch.title, s.name); assert.equal(launch.agent.initialPrompt, job.prompt);
  assert.equal(launch.metadata.botScheduleId, s.id); assert.equal(launch.agent.metadata.botScheduleId, s.id);
  assert.equal(launch.agent.provider, "codex"); assert.equal(launch.agent.model, "m"); assert.equal(launch.agent.modeId, "auto");
  assert.equal(launch.agent.thinkingOptionId, "high"); assert.equal(store.botThread(first.botWorkspaceId!)?.scheduleId, s.id);
  await finish(first);
  scheduler.write({ provider: null, model: null, modeId: null, thinkingOptionId: null }, s.id);
  let run = (await scheduler.run(s.id))!;
  assert.equal(run.botWorkspaceId, first.botWorkspaceId); assert.equal(bot.state.sends[0].options.messageId, run.messageId);
  await finish(run);
  for (const op of ["archive", "delete"] as const) {
    const old = run.botWorkspaceId!;
    await manager.update(old, op);
    run = (await scheduler.run(s.id))!;
    assert.notEqual(run.botWorkspaceId, old); assert.equal(store.botSchedule(s.id)?.targetWorkspaceId, run.botWorkspaceId);
    await finish(run);
  }
  const fresh = scheduler.write({ ...job, targetMode: "new" });
  const one = await scheduler.run(fresh.id), two = await scheduler.run(fresh.id);
  assert.notEqual(one?.botWorkspaceId, two?.botWorkspaceId);
  assert.equal(store.botSchedule(fresh.id)?.targetWorkspaceId, null); assert.equal(store.botThread(one!.botWorkspaceId!)?.scheduleId, null);
});

test("BotScheduler reserves maxRuns, counts only confirmed scheduled success once, never manual, skipped or failed; expires", async t => {
  const { scheduler, store, bot, due, logs, finish } = await fixture(t);
  const s = scheduler.write({ ...job, targetMode: "new", maxRuns: 1 });
  const manual = (await scheduler.run(s.id))!;
  assert.equal(manual.scheduledFor, null); await finish(manual);
  bot.connect("disconnected"); due(s); await scheduler.tick(); bot.connect("connected");
  assert.equal(logs(s)[0].outcome, "skipped_offline");
  due(s); await scheduler.tick(); await finish(logs(s)[0], true);
  assert.equal(store.botSchedule(s.id)?.runCount, 0);
  due(s); await scheduler.tick(); const active = logs(s)[0];
  due(s, Date.now() - 1000); await scheduler.tick();
  assert.equal(logs(s).length, 4); assert.equal(active.outcome, "running");
  await finish(active); store.finishBotScheduleRun(active.id, "completed", null, Date.now());
  assert.equal(store.botSchedule(s.id)?.runCount, 1); assert.equal(store.botSchedule(s.id)?.status, "completed");
  assert.equal(store.botSchedule(s.id)?.nextRunAt, null);
  const expiresAt = Date.now() + 5000, expiring = scheduler.write({ ...job, expiresAt });
  due(expiring); await scheduler.tick(expiresAt);
  assert.equal(store.botSchedule(expiring.id)?.status, "completed"); assert.equal(logs(expiring).length, 0);
});

test("BotScheduler reconnect recovers exact message IDs, never credits unrelated turns, and bounds history to 200", async t => {
  const { scheduler, store, bot, logs } = await fixture(t);
  const s = scheduler.write(job);
  const run = (await scheduler.run(s.id))!;
  bot.connect("disconnected");
  bot.turn(run.botAgentId!, randomUUID(), "unrelated"); bot.agent(run.botAgentId!, run.botWorkspaceId!, { status: "idle" });
  bot.connect("connected"); await until(() => logs(s)[0].outcome === "uncertain");
  const other = (await scheduler.run(s.id))!;
  bot.connect("disconnected");
  bot.turn(other.botAgentId!, other.messageId!, "confirmed"); bot.agent(other.botAgentId!, other.botWorkspaceId!, { status: "idle" });
  bot.connect("connected"); await until(() => logs(s)[0].outcome === "completed");
  const now = Date.now();
  for (let i = 0; i < 205; i++) {
    const claim = store.claimBotSchedule(s.id, null, null, now + i)!;
    store.finishBotScheduleRun(claim.id, "skipped_running", null, now + i);
  }
  assert.equal(logs(s).length, 200); assert.equal(logs(s).at(-1)?.startedAt, now + 5);
  assert.equal(store.db.prepare("SELECT count(*) n FROM bot_schedule_runs").get()!.n, 200);
});

test("BotScheduler startup waits for sync, settles a persisted success, releases orphan reservations and preserves restore alerts", async t => {
  const { store, hosts, bot, attach, hostId } = environment(t);
  const now = Date.now(), seed: BotSchedule = { ...job, id: randomUUID(), status: "active", nextRunAt: now, lastRunAt: null,
    runCount: 0, maxRuns: 1, expiresAt: null, provider: null, model: null, modeId: null, thinkingOptionId: null,
    targetMode: "thread", targetWorkspaceId: workspaceId, pauseReason: null, createdAt: now, updatedAt: now };
  store.saveBotSchedule(seed);
  const confirmed = store.claimBotSchedule(seed.id, now, now + 60_000, now)!;
  store.bindBotScheduleRun(confirmed.id, workspaceId, agentId);
  const orphan = store.claimBotSchedule(seed.id, null, null, now)!;
  const restored = { ...seed, id: randomUUID(), name: "Restored", status: "paused" as const, pauseReason: "restored_from_backup", nextRunAt: null };
  store.saveBotSchedule(restored);
  bot.turn(agentId, confirmed.messageId, "Ready");
  bot.agent(agentId, workspaceId, { status: "idle" });
  bot.state.hold = "workspaces";
  const queue = new ServerSendQueue(store, hosts), manager = new BotManager(store, hosts, queue);
  await attach(() => { manager.dispose(); queue.close(); });
  assert.equal(store.runningBotSchedules().length, 2);
  assert.match(manager.summary().alerts.join(), /Restored paused after restore/);
  bot.snapshot("workspaces");
  await until(() => !store.runningBotSchedules().length);
  assert.equal(store.botScheduleRun(orphan.id)?.outcome, "uncertain");
  assert.equal(store.botScheduleRun(confirmed.id)?.outcome, "completed");
  assert.equal(store.botSchedule(seed.id)?.status, "completed");
  assert.equal(bot.state.sends.length, 0);
  manager.scheduler.resume(restored.id);
  assert.deepEqual(manager.summary().alerts, []);
  await manager.removed(hostId);
  assert.match(manager.summary().alerts.join(), /Restored paused: Bot host removed/);
  assert.equal(store.botSchedule(restored.id)?.nextRunAt, null);
  await manager.scheduler.tick(now + 86_400_000);
  assert.equal(bot.state.sends.length, 0);
});

async function httpFixture(t: TestContext) {
  const env = environment(t), { home, hosts, store } = env;
  const app = createApp(store, hosts, "test", home);
  await env.attach(() => app.dispose());
  const headers = { authorization: "Bearer test" };
  async function http(path: string, method = "GET", body?: unknown, status = 200) {
    const res = await app.request("/api/bot/" + path, { method, body: JSON.stringify(body), headers });
    const data = await res.json(); assert.equal(res.status, status, JSON.stringify(data)); return data;
  }
  async function stream(path: string, type: string) {
    const controller = new AbortController();
    const res = await app.request(path, { signal: controller.signal, headers });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let content = "";
    try {
      while (!content.includes(`"type":"${type}"`)) content += (await reader.read()).value;
      return content;
    } finally { controller.abort(); await reader.cancel(); }
  }
  return { ...env, http, stream };
}
test("Bot schedules REST + SSE: validation, edits, pause, manual run, logs, archive/delete conflict and atomic retarget or pause", async t => {
  const { http, stream, store, bot } = await httpFixture(t);
  for (const invalid of [{ timezone: "invalid" }, { cron: "0 0 30 2 *" }, { targetMode: "thread" }, { maxRuns: 0 }])
    await http("schedules", "POST", { ...job, ...invalid }, 400);
  const a = await http("schedules", "POST", threadJob, 201), path = `schedules/${a.id}`;
  const b = await http("schedules", "POST", threadJob, 201);
  assert.equal((await http("schedules")).length, 2);
  assert.equal((await http(path, "PATCH", { name: "Standup" })).name, "Standup");
  assert.match(await stream("/api/bot/stream", "schedules"), /Standup/);
  await http(path + "/pause", "POST");
  assert.equal((await http(path + "/run", "POST")).outcome, "skipped_running");
  assert.equal((await http(path + "/logs"))[0].scheduledFor, null);
  await http(path + "/resume", "POST");
  const archive = `threads/${workspaceId}/archive`;
  await http(archive, "POST", {}, 409);
  const self = await http(archive, "POST", { scheduleAction: "retarget", retargetWorkspaceId: workspaceId }, 409);
  assert.equal(self.error, "Choose a different active Bot thread.");
  const target = await http("threads", "POST", { title: "Other" }, 201);
  const choice = { scheduleAction: "retarget", retargetWorkspaceId: target.workspaceId };
  const original = bot.driver.archiveWorkspace; bot.driver.archiveWorkspace = async () => ({ canceled: true });
  await http(archive, "POST", choice, 409);
  assert.equal(store.boundBotSchedules(workspaceId).length, 2);
  bot.driver.archiveWorkspace = original;
  await http(archive, "POST", choice);
  assert.equal(store.boundBotSchedules(target.workspaceId).length, 2);
  await http(`threads/${target.workspaceId}`, "DELETE", undefined, 409);
  await http(`threads/${target.workspaceId}`, "DELETE", { scheduleAction: "pause" });
  for (const id of [a.id, b.id]) {
    assert.equal(store.botSchedule(id)?.status, "paused"); assert.equal(store.botSchedule(id)?.nextRunAt, null);
  }
  await http(path, "DELETE"); await http(path + "/logs", "GET", undefined, 404);
  assert.equal(store.botScheduleLogs(a.id).length, 0);
});

test("Bot schedules REST: runtime target removal appears on both streams", async t => {
  const { http, stream, store, bot } = await httpFixture(t);
  const s = await http("schedules", "POST", threadJob, 201);
  bot.connect("disconnected"); bot.workspaces.delete(workspaceId); bot.connect("connected");
  await until(() => store.botSchedule(s.id)?.status === "paused");
  assert.match(await stream("/api/stream", "bot-summary"), /Daily report paused: target thread removed/);
  assert.match(await stream("/api/bot/stream", "schedules"), /target_thread_removed/);
});

test("lpbot.mjs schedule list/create --target current/update/pause/resume/run/delete via the authenticated mailbox", async t => {
  const { bot, cwd, store } = await httpFixture(t);
  const canceled: string[] = [];
  Object.assign(bot.driver, { cancelAgent: async (id: string) => canceled.push(id) });
  async function command(argv: string[], stdin = "", expectedError?: RegExp) {
    const child = spawn(process.execPath, [".local/bin/lpbot.mjs", "schedule", ...argv], { cwd,
      env: { ...process.env, PASEO_AGENT_ID: agentId, LITEPASEO_BOT_COOKIE: cookie } });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const closed = once(child, "close");
    let out = "", err = "";
    child.stdout.on("data", c => out += c); child.stderr.on("data", c => err += c); child.stdin.end(stdin);
    await until(() => readdirSync(join(cwd, ".local/bridge/req")).some(n => n.endsWith(".json")));
    bot.state.file.update({ type: "fs.file.update" });
    assert.equal((await closed)[0], expectedError ? 1 : 0, err);
    if (expectedError) {
      assert.match(err, expectedError);
      assert.doesNotMatch(err, /Invalid bridge request/);
      return;
    }
    return JSON.parse(out);
  }
  await command(["create", "--name", job.name, "--cron", job.cron, "--prompt", job.prompt, "--max-runs", "0"], "", /^maxRuns: /);
  await command(["create", "--cron", job.cron, "--prompt", job.prompt], "", /^name: /);
  assert.deepEqual(await command(["list"]), []);
  const s = await command(["create", "--name", job.name, "--cron", "0 9 * * 1-5", "--timezone", "Asia/Tokyo", "--target", "current",
    "--max-runs", "5", "--expires-at", "2099-01-01T00:00:00Z", "--prompt", "-"], "Check\nreports");
  assert.equal(s.targetWorkspaceId, workspaceId); assert.equal(s.targetMode, "thread"); assert.equal(s.maxRuns, 5);
  assert.equal(s.prompt, "Check\nreports"); assert.equal((await command(["list"]))[0].id, s.id);
  await command(["update", s.id, "--max-runs", "0"], "", /^maxRuns: /);
  const edited = await command(["update", s.id, "--name", "Checks", "--max-runs", "none", "--expires-at", "none", "--prompt", "-"], "New");
  assert.equal(edited.maxRuns, null); assert.equal(edited.expiresAt, null); assert.equal(edited.prompt, "New");
  assert.equal((await command(["pause", s.id])).status, "paused");
  assert.equal((await command(["resume", s.id])).status, "active");
  assert.equal((await command(["run", s.id])).outcome, "skipped_running");
  await command(["update", s.id, "--target", "new", "--provider", "pi", "--model", "report"]);
  const manual = await command(["run", s.id]);
  assert.equal(manual.outcome, "running"); assert.equal(manual.scheduledFor, null);
  assert.equal(bot.state.launches[0].agent.model, "report"); assert.equal(bot.state.launches[0].agent.initialPrompt, "New");
  assert.deepEqual(await command(["stop", s.id]), { stopped: 1 });
  assert.deepEqual(canceled, [manual.botAgentId]);
  assert.equal(store.botScheduleRun(manual.id)?.error, "Stopped by user");
  await command(["stop", s.id], "", /No active run/);
  await command(["update", s.id, "--every", "15m", "--cron", job.cron], "", /exactly one/);
  await command(["create", "--name", "bad", "--every", "15m", "--once", "+2h", "--prompt", job.prompt], "", /exactly one/);
  assert.equal((await command(["update", s.id, "--every", "15m"])).cron, "@every 15m");
  const before = Date.now();
  const reminder = await command(["create", "--name", "once", "--once", "+2h", "--prompt", job.prompt]);
  assert.ok(reminder.nextRunAt >= before + 7_200_000 && reminder.nextRunAt <= Date.now() + 7_200_000);
  assert.equal(reminder.cron, `@once ${new Date(reminder.nextRunAt).toISOString()}`);
  assert.equal((await command(["update", s.id, "--once", "2099-01-01T00:00:00Z"])).cron, "@once 2099-01-01T00:00:00Z");
  await command(["delete", s.id]); assert.equal(store.botSchedule(s.id), undefined);
});

test("Bot schedule expressions validate bounded intervals and absolute one-time timestamps", () => {
  for (const [duration, minutes] of [["1m", 1], ["30m", 30], ["2h", 120], ["30d", 43_200]] as const)
    assert.equal(nextBotRun(`@every ${duration}`, 123), 123 + minutes * 60_000);
  for (const invalid of ["0m", "-2h", "1.5d", "1s", "1m 2h", "31d", "721h", "43201m", "01m", " 1d"])
    assert.throws(() => nextBotRun(`@every ${invalid}`, 0));
  for (const invalid of ["2026-02-29T09:00:00Z", "2026-02-01T09:00:00", "2026-01-01", "2026-02-01T09:00:00+25:00", "+2h"])
    assert.throws(() => nextBotRun(`@once ${invalid}`, 0));
  const cron = "@once 2026-12-18T11:00:00-08:00", target = Date.parse("2026-12-18T19:00:00Z");
  assert.equal(nextBotRun(cron, target - 1), target);
  assert.equal(nextBotRun(cron, target), null);
  assert.equal(nextBotRun(cron, target + 300_000, "UTC", { initial: true }), target);
  assert.equal(nextBotRun(cron, target + 300_001, "UTC", { initial: true }), null);
});

test("BotScheduler consumes a one-time slot exactly once, including grace, without counting a manual run", async t => {
  const { scheduler, store, logs, finish } = await fixture(t);
  const target = Date.now() + 60_000;
  const once = (at: number) => scheduler.write({ ...job, targetMode: "new", cron: `@once ${new Date(at).toISOString()}` });
  const s = once(target), missed = once(target - 1);
  const manual = (await scheduler.run(s.id))!;
  await finish(manual);
  assert.equal(store.botSchedule(s.id)?.nextRunAt, target);
  await scheduler.tick(target + 300_000);
  const run = logs(s)[0];
  assert.equal(run.scheduledFor, target);
  assert.equal(scheduler.views.get(s.id)?.running, true);
  for (const { id } of [s, missed]) {
    assert.equal(store.botSchedule(id)?.status, "completed");
    assert.equal(store.botSchedule(id)?.nextRunAt, null);
  }
  await finish(run);
  assert.equal(scheduler.views.get(s.id)?.running, false);
  assert.equal(store.botSchedule(s.id)?.runCount, 1);
  await scheduler.tick(target + 360_000);
  assert.equal(logs(s).length, 2);
  assert.equal(logs(missed).length, 0);
  const expired = once(Date.now() - 600_000);
  assert.equal(expired.status, "completed");
  assert.throws(() => scheduler.resume(expired.id), /new run time/);
});

test("Bot schedules REST + SSE: stop cancels every active run, settles failures and rejects a repeat", async t => {
  const { http, stream, store, bot } = await httpFixture(t);
  const canceled: string[] = [];
  Object.assign(bot.driver, { cancelAgent: async (id: string) => { canceled.push(id); throw new Error("gone"); } });
  const s = await http("schedules", "POST", { ...job, targetMode: "new", cron: "@every 2h" }, 201), path = `schedules/${s.id}`;
  const runs = [await http(path + "/run", "POST"), await http(path + "/run", "POST")];
  assert.equal((await http("schedules"))[0].running, true);
  assert.match(await stream("/api/bot/stream", "schedules"), /"running":true/);
  assert.deepEqual(await http(path + "/stop", "POST"), { stopped: 2 });
  assert.deepEqual(canceled, runs.map(r => r.botAgentId));
  for (const r of store.botScheduleLogs(s.id)) {
    assert.equal(r.outcome, "failed"); assert.equal(r.error, "Stopped by user"); assert.ok(r.endedAt);
  }
  assert.equal(store.botSchedule(s.id)?.nextRunAt, s.nextRunAt);
  assert.match(await stream("/api/bot/stream", "schedules"), /"running":false/);
  await http(path + "/stop", "POST", undefined, 409);
});

test("BotScheduler recovery confirms a completed timeline even after 12h", async t => {
  const { scheduler, store, bot } = await fixture(t);
  const s = scheduler.write({ ...threadJob, maxRuns: 1 });
  const old = Date.now() - 13 * 3_600_000;
  store.saveBotSchedule({ ...s, nextRunAt: old });
  const claim = store.claimBotSchedule(s.id, old, Date.now() + 60_000, old)!;
  store.bindBotScheduleRun(claim.id, workspaceId, agentId);
  bot.turn(agentId, claim.messageId, "Completed overnight");
  bot.agent(agentId, workspaceId, { status: "idle" });
  scheduler.configure(store.botConfig()!);
  await until(() => store.botScheduleRun(claim.id)?.endedAt);
  assert.equal(store.botScheduleRun(claim.id)?.outcome, "completed");
  assert.equal(store.botSchedule(s.id)?.runCount, 1);
});

test("BotScheduler recovery releases stale maxRuns reservations after 12h but keeps a live turn", async t => {
  const { scheduler, store, bot } = await fixture(t);
  const s = scheduler.write({ ...job, maxRuns: 1, targetMode: "new" });
  const old = Date.now() - 12 * 3_600_000 - 1;
  store.saveBotSchedule({ ...s, nextRunAt: old });
  const claim = store.claimBotSchedule(s.id, old, Date.now() + 60_000, old)!;
  store.bindBotScheduleRun(claim.id, workspaceId, agentId);
  scheduler.configure(store.botConfig()!);
  await until(() => bot.state.confirmations);
  assert.equal(store.botScheduleRun(claim.id)?.outcome, "running");
  assert.equal(scheduler.views.get(s.id)?.running, true);
  bot.state.fetch = { agent: { status: "idle", waitingOn: 1 } };
  scheduler.configure(store.botConfig()!);
  await until(() => store.botScheduleRun(claim.id)?.endedAt);
  assert.equal(store.botScheduleRun(claim.id)?.outcome, "uncertain");
  assert.equal(store.botScheduleRun(claim.id)?.error, "Timed out after 12h without confirmed completion");
  assert.equal(scheduler.views.get(s.id)?.running, false);
  await scheduler.tick(store.botSchedule(s.id)!.nextRunAt!);
  assert.equal(store.botScheduleLogs(s.id)[0].outcome, "running");
});
