import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../src/server/app.ts";
import { scriptHash } from "../src/server/bot-bridge-script.ts";
import { BOT_AUTO_COMPACT_PROMPT, BotAutoCompactor } from "../src/server/bot-compactor.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Notifier } from "../src/server/notifier.ts";
import { Store } from "../src/server/store.ts";
import { dispatchEventId, suggestionConversation } from "../src/shared/dispatch-protocol.ts";
import {
  BOT_AUTO_COMPACT_MESSAGE_PREFIX,
  BOT_SCHEDULE_MESSAGE_PREFIX,
  DEFAULT_BOT_AUTO_COMPACT_TOKENS,
  effectiveBotAutoCompactThreshold,
} from "../src/shared/wire.ts";
import { formatScheduleCadence, linkCompactionRows, parseBotEventCard, summarizeOutlinePreview } from "../src/web/bot-event-cards.ts";
import { dispatchSnapshotCard } from "../src/web/dispatch-updates.ts";
import { daemon } from "./bot-daemon.ts";

async function until(ok: () => unknown) {
  for (let i = 0; i < 400; i++) { if (ok()) return; await delay(5); }
  assert.fail(`Timed out waiting for ${ok}`);
}

const cookie = randomUUID(), agentId = randomUUID(), workspaceId = "wks_cccccccccccccccc";
const proof = (id: string, nonce: string) => createHmac("sha256", cookie).update(`${id}:${nonce}`).digest("hex");

async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "lpbot-eff-")), cwd = join(home, "bot"), bridge = join(cwd, ".local/bridge");
  mkdirSync(cwd);
  const store = new Store(home), hosts = new Hosts();
  const bot = daemon("bot", cwd), linux = daemon("linux", "/home/demo");
  const host = store.addHost("bot", "local"), l = store.addHost("linux", "local");
  store.setBotConfig({ enabled: true, configGeneration: 1, hostId: host.id, botCwd: cwd, provider: "pi", model: "test" });
  store.saveBotThread({ workspaceId, hostId: host.id, pinned: false, title: "Coordinator", createdAt: 1, updatedAt: 1, deletedAt: null, archivedAt: null });
  store.enrollBotAgent(host.id, workspaceId, agentId, cookie);
  bot.workspace(workspaceId);
  bot.agent(agentId, workspaceId);
  const app = createApp(store, hosts, "test", home);
  for (const [h, d] of [[host, bot], [l, linux]] as const) hosts.attach(h.id, d.driver as never, d.api as never);
  t.after(async () => { app.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const headers = { authorization: "Bearer test" };
  await until(() => bot.state.file);
  const session = () => readFileSync(join(bridge, ".session"), "utf8");
  const request = async (args: string, fields: Record<string, unknown> = {}, id: string = randomUUID()) => {
    const req = join(bridge, "req", `${id}.json`), res = join(bridge, "res", `${id}.json`);
    const sessionNonce = session();
    writeFileSync(req, JSON.stringify({ id, agentId, sessionNonce, proof: proof(id, sessionNonce), scriptHash, argv: args.split(" "), stdin: "do work", ...fields }));
    for (let i = 0; i < 3; i++) bot.state.file.update({ type: "fs.file.update" });
    await until(() => !existsSync(req));
    const result = JSON.parse(readFileSync(res, "utf8"));
    unlinkSync(res);
    return result;
  };
  const run = async (args: string) => {
    const r = await request(args);
    assert.equal(r.exitCode, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const http = async (path: string, method = "GET", body?: unknown) => {
    const res = await app.request("/api" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: () => res.json() };
  };
  const dispatch = (args = "") => run(`dispatch --host linux --project demo --provider pi --prompt -${args}`);
  const event = (message: { text: string }) => {
    const id = dispatchEventId(message.text);
    assert.ok(id);
    const saved = store.dispatchEvent(id, { botHostId: host.id, botWorkspaceId: workspaceId, botAgentId: agentId });
    assert.ok(saved);
    return saved;
  };
  return { bot, linux, host, l, store, hosts, app, run, request, http, dispatch, event };
}

test("effectiveBotAutoCompactThreshold caps at configured limit and 72% of context window", () => {
  assert.equal(effectiveBotAutoCompactThreshold(undefined, 1_048_576), DEFAULT_BOT_AUTO_COMPACT_TOKENS);
  assert.equal(effectiveBotAutoCompactThreshold(undefined, 200_000), 144_000);
  assert.equal(effectiveBotAutoCompactThreshold(240_000, 1_048_576), 240_000);
  assert.equal(effectiveBotAutoCompactThreshold(240_000, 200_000), 144_000);
  assert.equal(effectiveBotAutoCompactThreshold(120_000, null), 120_000);
  assert.equal(effectiveBotAutoCompactThreshold(null, 1_048_576), null);
  assert.equal(effectiveBotAutoCompactThreshold(0, 1_048_576), null);
});

test("BotAutoCompactor debounces idle Bot threads, checks commands/queue, and enforces hysteresis", async t => {
  const home = mkdtempSync(join(tmpdir(), "lpbot-compact-"));
  const store = new Store(home), hosts = new Hosts();
  const bot = daemon("bot", home);
  const host = store.addHost("bot", "local");
  const config = { enabled: true, configGeneration: 1, hostId: host.id, botCwd: home, provider: "pi", model: "test", autoCompactTokens: 160_000 };
  store.setBotConfig(config);
  store.saveBotThread({ workspaceId, hostId: host.id, pinned: false, title: "Coordinator", createdAt: 1, updatedAt: 1, deletedAt: null, archivedAt: null });
  bot.workspace(workspaceId);
  hosts.attach(host.id, bot.driver as never, bot.api as never);
  await hosts.configureBot(config, [workspaceId]);

  const compactor = new BotAutoCompactor(store, hosts, { debounceMs: 25, cooldownMs: 60, hysteresisTokens: 30_000 });
  compactor.configure(config);
  t.after(async () => { compactor.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });

  // Busy agent above threshold must NOT compact.
  bot.agent(agentId, workspaceId, { status: "running", lastUsage: { contextWindowUsedTokens: 180_000, contextWindowMaxTokens: 1_000_000 } });
  await delay(60);
  assert.equal(bot.state.sends.length, 0);

  // Turning idle with a queued message must NOT compact.
  const origQueue = bot.driver.listAgentQueue;
  bot.driver.listAgentQueue = async () => ({ items: [{ id: "q1" }] } as never);
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 180_000, contextWindowMaxTokens: 1_000_000 } });
  await delay(60);
  assert.equal(bot.state.sends.length, 0);

  // Clearing queue and re-triggering compacts with the lp-autocompact prefix and records compaction telemetry.
  bot.driver.listAgentQueue = origQueue;
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 181_000, contextWindowMaxTokens: 1_000_000 } });
  await until(() => bot.state.sends.length === 1);
  assert.equal(bot.state.sends[0].text, BOT_AUTO_COMPACT_PROMPT);
  assert.match(bot.state.sends[0].options.messageId, new RegExp(`^${BOT_AUTO_COMPACT_MESSAGE_PREFIX}`));
  const recorded = store.botThreadCompactions(workspaceId);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].contextBefore, 181_000);
  assert.equal(recorded[0].threshold, 160_000);
  assert.equal(recorded[0].contextAfter, null);

  // Hysteresis: staying slightly above threshold (< +30K) must NOT loop even after cooldown.
  await delay(90);
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 195_000, contextWindowMaxTokens: 1_000_000 } });
  await delay(70);
  assert.equal(bot.state.sends.length, 1);

  // Dropping below threshold resets hysteresis AND backfills contextAfter on the persisted compaction record.
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 45_000, contextWindowMaxTokens: 1_000_000 } });
  assert.equal(store.botThreadCompactions(workspaceId)[0].contextAfter, 45_000);
  await delay(20);
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 170_000, contextWindowMaxTokens: 1_000_000 } });
  await until(() => bot.state.sends.length === 2);

  // Unsupported provider (or only a skill named "compact") never receives /compact.
  const otherAgent = randomUUID();
  bot.driver.listCommands = async () => ({ commands: [{ name: "compact", description: "Skill", kind: "skill" }] } as never);
  bot.agent(otherAgent, workspaceId, { provider: "custom", status: "idle", lastUsage: { contextWindowUsedTokens: 200_000, contextWindowMaxTokens: 1_000_000 } });
  await delay(70);
  assert.equal(bot.state.sends.length, 2);
});

test("BotAutoCompactor retries after transient send failure via backoff and skips pending local queues", async t => {
  const home = mkdtempSync(join(tmpdir(), "lpbot-compact-retry-"));
  const store = new Store(home), hosts = new Hosts();
  const bot = daemon("bot", home);
  const host = store.addHost("bot", "local");
  const config = { enabled: true, configGeneration: 1, hostId: host.id, botCwd: home, provider: "pi", model: "test", autoCompactTokens: 160_000 };
  store.setBotConfig(config);
  store.saveBotThread({ workspaceId, hostId: host.id, pinned: false, title: "Coordinator", createdAt: 1, updatedAt: 1, deletedAt: null, archivedAt: null });
  bot.workspace(workspaceId);
  hosts.attach(host.id, bot.driver as never, bot.api as never);
  await hosts.configureBot(config, [workspaceId]);

  let localQueued = true;
  const compactor = new BotAutoCompactor(store, hosts, {
    debounceMs: 15,
    cooldownMs: 35,
    hysteresisTokens: 30_000,
    hasPendingLocalQueue: () => localQueued,
  });
  compactor.configure(config);
  t.after(async () => { compactor.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });

  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 180_000, contextWindowMaxTokens: 1_000_000 } });
  await delay(45);
  assert.equal(bot.state.sends.length, 0);

  // First send fails transiently; compactor must schedule backoff retry without being blocked by hysteresis.
  localQueued = false;
  bot.state.failSend = true;
  bot.agent(agentId, workspaceId, { status: "idle", lastUsage: { contextWindowUsedTokens: 181_000, contextWindowMaxTokens: 1_000_000 } });
  await until(() => bot.state.sends.length === 1);
  bot.state.failSend = false;
  await until(() => bot.state.sends.length === 2);
});

test("PATCH /api/bot/config validates and persists autoCompactTokens including null to disable", async t => {
  const { http } = await fixture(t);
  const badLow = await http("/bot/config", "PATCH", { autoCompactTokens: 10_000 });
  assert.equal(badLow.status, 400);
  const badHigh = await http("/bot/config", "PATCH", { autoCompactTokens: 2_000_000 });
  assert.equal(badHigh.status, 400);

  const set120 = await http("/bot/config", "PATCH", { autoCompactTokens: 120_000 });
  assert.equal(set120.status, 200);
  assert.equal((await set120.json()).config.autoCompactTokens, 120_000);

  const disable = await http("/bot/config", "PATCH", { autoCompactTokens: null });
  assert.equal(disable.status, 200);
  assert.equal((await disable.json()).config.autoCompactTokens, null);
});

test("Smart check-in silently skips healthy workers until ceiling, and wakes early on context/error/needs_input", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const f = await fixture(t), { bot, linux, store } = f;
  const d = await f.dispatch(" --check-in 15m");
  bot.agent(agentId, workspaceId, { status: "idle" });
  const refreshHealthy = () => {
    const list = linux.state.timelines.get(d.agentId) ?? [];
    list.push({ timestamp: new Date(Date.now()).toISOString(), item: { type: "tool_call", name: "bash", text: "running test" } });
    linux.state.timelines.set(d.agentId, list);
    linux.agent(d.agentId, d.workspaceId, {
      status: "running",
      updatedAt: new Date(Date.now()).toISOString(),
      lastUsage: { contextWindowUsedTokens: 50_000, contextWindowMaxTokens: 200_000 },
    });
  };

  // 15m, 30m, 45m: healthy worker skips waking Bot and records lastHealthyCheckAt.
  for (let i = 1; i <= 3; i++) {
    t.mock.timers.tick(14 * 60_000);
    refreshHealthy();
    t.mock.timers.tick(60_000);
    await until(() => JSON.parse(store.setting(`bot-checkin:${d.dispatchId}`)!).healthySkips === i);
    assert.equal(bot.state.sends.length, 0, `expected silent skip at ${i * 15}m`);
    const saved = JSON.parse(store.setting(`bot-checkin:${d.dispatchId}`)!);
    assert.equal(saved.lastHealthyAt, Date.now());
  }

  // 60m safety ceiling wakes Bot with periodic reason.
  t.mock.timers.tick(14 * 60_000);
  refreshHealthy();
  t.mock.timers.tick(60_000);
  await until(() => bot.state.sends.length === 1);
  const periodic = f.event(bot.state.sends[0]);
  assert.equal(periodic.kind, "check_in");
  assert.equal(periodic.attempts[0].checkInReason, "periodic");

  // Urgent early wake: worker context hits >=70% before next 15m interval (after 5m urgent cooldown).
  t.mock.timers.tick(5 * 60_000);
  linux.agent(d.agentId, d.workspaceId, {
    status: "running",
    updatedAt: new Date(Date.now()).toISOString(),
    lastUsage: { contextWindowUsedTokens: 150_000, contextWindowMaxTokens: 200_000 },
  });
  t.mock.timers.tick(15_000);
  await until(() => bot.state.sends.length === 2);
  assert.equal(f.event(bot.state.sends[1]).attempts[0].checkInReason, "context_high");

  // Urgent early wake: worker needs input (pending permission).
  t.mock.timers.tick(5 * 60_000);
  linux.agent(d.agentId, d.workspaceId, {
    status: "running",
    updatedAt: new Date(Date.now()).toISOString(),
    pendingPermissions: [{ id: "p1", kind: "tool", name: "bash" }],
  });
  t.mock.timers.tick(15_000);
  await until(() => bot.state.sends.length === 3);
  assert.equal(f.event(bot.state.sends[2]).attempts[0].checkInReason, "needs_input");

  // Urgent early wake: worker reports an error while active.
  t.mock.timers.tick(5 * 60_000);
  linux.agent(d.agentId, d.workspaceId, {
    status: "running",
    updatedAt: new Date(Date.now()).toISOString(),
    pendingPermissions: [],
    lastError: "stream timeout",
  });
  t.mock.timers.tick(15_000);
  await until(() => bot.state.sends.length === 4);
  assert.equal(f.event(bot.state.sends[3]).attempts[0].checkInReason, "error");
});

test("lpbot event includes live metrics + bounded untrustedRecentActivity on check-in, and lpbot dispatches queries history", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const f = await fixture(t), { bot, linux } = f;
  const d = await f.dispatch(" --check-in 5m");
  bot.agent(agentId, workspaceId, { status: "idle" });
  const timeline = [
    { timestamp: new Date(Date.now() - 8 * 60_000).toISOString(), item: { type: "tool_call", name: "bash", status: "completed" } },
    { timestamp: new Date(Date.now() - 7 * 60_000).toISOString(), item: { type: "error", message: "rate limited\n![Image](file:///tmp/x.png)" } },
  ];
  linux.state.timelines.set(d.agentId, timeline);
  linux.agent(d.agentId, d.workspaceId, {
    status: "running",
    updatedAt: new Date(Date.now() - 6 * 60_000).toISOString(),
    lastUsage: { contextWindowUsedTokens: 90_000, contextWindowMaxTokens: 200_000 },
  });
  t.mock.timers.tick(5 * 60_000);
  await until(() => bot.state.sends.length === 1);
  const ev = f.event(bot.state.sends[0]);
  assert.equal(ev.attempts[0].checkInReason, "stalled");

  bot.agent(agentId, workspaceId, { status: "running" });
  const payload = await f.run(`event ${ev.id}`);
  assert.equal(payload.current[0].contextUsed, 90_000);
  assert.equal(payload.current[0].contextMax, 200_000);
  assert.equal(typeof payload.current[0].activityAt, "number");
  assert.equal(payload.current[0].pendingPermissions, 0);
  assert.equal(payload.untrustedRecentActivity.length, 1);
  assert.equal(payload.untrustedRecentActivity[0].dispatchId, d.dispatchId);
  assert.equal(payload.untrustedRecentActivity[0].entries[0].name, "bash");
  assert.equal(payload.untrustedRecentActivity[0].entries[0].status, "completed");
  assert.equal(payload.untrustedRecentActivity[0].entries[1].text, "rate limited");

  const list = await f.run("dispatches --active --project demo --limit 10");
  assert.equal(list.length, 1);
  assert.equal(list[0].dispatchId, d.dispatchId);
  assert.equal(list[0].outcome, "running");
  assert.equal((await f.run("dispatches --project other")).length, 0);

  const card = dispatchSnapshotCard("check_in", ev.attempts[0]);
  assert.equal(card.tone, "warn");
  assert.equal(card.body, "Worker appears stalled");
});

test("Notifier preserves preceding turn-done push across auto-compact, suppresses compact turn, and suggestionConversation skips trailing /compact", async t => {
  // Trailing /compact without an assistant_message preserves the preceding assistant turn for suggestions.
  assert.deepEqual(
    suggestionConversation([
      { role: "user", text: "Plan the release" },
      { role: "assistant", text: "Here is the plan." },
      { role: "user", text: BOT_AUTO_COMPACT_PROMPT },
    ]),
    [
      { role: "user", text: "Plan the release" },
      { role: "assistant", text: "Here is the plan." },
    ],
  );

  const home = mkdtempSync(join(tmpdir(), "lpbot-notify-"));
  const store = new Store(home), hosts = new Hosts();
  const bot = daemon("bot", home);
  const host = store.addHost("bot", "local");
  let clock = 1_750_000_000_000;
  store.addSession({ id: "s1", secretHash: "h1", label: "desktop", created: 1, lastSeen: 1, expires: clock + 86_400_000 });
  store.savePushSubscription({
    endpoint: "https://push.example/sub",
    sessionId: "s1",
    p256dh: "k",
    auth: "a",
    prefs: { attention: true, turns: true, failures: true },
    created: 1,
  });
  let compacting = false;
  const timers: Array<{ at: number; run: () => void; cancelled: boolean }> = [];
  const sent: string[] = [];
  const notifier = new Notifier({
    store,
    hosts,
    sender: { send: async (_sub, payload) => { sent.push(payload); } },
    isViewing: () => false,
    deviceActive: () => true,
    hostLabel: () => "bot",
    isAutoCompacting: () => compacting,
    now: () => clock,
    schedule: (run, ms) => {
      const entry = { at: clock + ms, run, cancelled: false };
      timers.push(entry);
      return () => { entry.cancelled = true; };
    },
  });
  hosts.attach(host.id, bot.driver as never, bot.api as never);
  t.after(async () => { notifier.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });

  // 1. Real Bot turn finishes and enters 45s active-device grace window.
  bot.state.timelines.set(agentId, [
    { timestamp: new Date(clock - 1500).toISOString(), item: { type: "user_message", clientMessageId: "real-turn-1", text: "hi" } },
    { timestamp: new Date(clock - 500).toISOString(), item: { type: "assistant_message", text: "Real summary ready" } },
  ]);
  const realRunning = {
    key: `${host.id}:${agentId}`, hostId: host.id, id: agentId, workspaceId, title: "Bot", status: "running", turnActive: true,
    provider: "pi", deliveryModes: ["queue" as const], cwd: home, project: "bot", projectKey: null, activityAt: clock - 1000,
    turnStartedAt: clock - 2000, attention: false, state: "running" as const, unread: false, lastError: null,
    pendingPermissions: [], model: "test", thinking: null, modeId: null, contextUsed: 180_000, contextMax: 1_000_000, rewind: [],
  };
  const realIdle = { ...realRunning, status: "idle", turnActive: false, state: "unread" as const, unread: true, activityAt: clock };
  notifier.transition(realRunning, realIdle);
  await delay(20);
  assert.equal(sent.length, 0);

  // 2. 25s later, auto-compact starts (unread: true -> false, idle -> running) and finishes (running -> idle):
  //    must NOT drop the real turn's pending push, and must NOT emit a second push for /compact.
  clock += 25_000;
  compacting = true;
  const compactRunning = { ...realIdle, status: "running", turnActive: true, state: "running" as const, unread: false, turnStartedAt: clock };
  notifier.transition(realIdle, compactRunning);
  clock += 2_000;
  const compactIdle = { ...compactRunning, status: "idle", turnActive: false, state: "unread" as const, unread: true, activityAt: clock, contextUsed: 40_000 };
  notifier.transition(compactRunning, compactIdle);
  await delay(20);
  assert.equal(sent.length, 0);

  // 3. Grace period expires at +45s: the real turn's push delivers intact!
  compacting = false;
  clock += 25_000;
  for (const tmr of timers) if (!tmr.cancelled && tmr.at <= clock) tmr.run();
  await until(() => sent.length === 1);
  assert.match(sent[0], /Real summary ready/);
});

test("parseBotEventCard, linkCompactionRows and summarizeOutlinePreview classify compact and scheduled turns", () => {
  const compactions = new Map([
    [`${BOT_AUTO_COMPACT_MESSAGE_PREFIX}1`, {
      messageId: `${BOT_AUTO_COMPACT_MESSAGE_PREFIX}1`,
      agentId,
      contextBefore: 165_000,
      contextMax: 1_048_576,
      threshold: 160_000,
      contextAfter: 38_000,
      startedAt: 1000,
      completedAt: 75_000,
    }],
  ]);
  const autoCard = parseBotEventCard({
    type: "user_message",
    clientMessageId: `${BOT_AUTO_COMPACT_MESSAGE_PREFIX}1`,
    text: BOT_AUTO_COMPACT_PROMPT,
  }, undefined, compactions);
  assert.deepEqual(autoCard, {
    kind: "compact",
    auto: true,
    customInstructions: "",
    contextBefore: 165_000,
    contextAfter: 38_000,
    contextMax: 1_048_576,
    threshold: 160_000,
    durationMs: 74_000,
  });

  const manualCard = parseBotEventCard({ type: "user_message", text: "/compact Keep test notes" });
  assert.deepEqual(manualCard, { kind: "compact", auto: false, customInstructions: "Keep test notes" });

  const runs = new Map([
    ["legacy-uuid", {
      id: "r1", scheduleId: "s1", scheduleName: "sync-cpp2cs", cron: "@once 2026-12-22T21:58:00Z",
      messageId: "legacy-uuid", outcome: "completed" as const, scheduledFor: 1, startedAt: 1000, endedAt: 16_000,
    }],
  ]);
  const schedCard = parseBotEventCard({ type: "user_message", clientMessageId: "legacy-uuid", text: "8-minute check-in:\ncheck CI" }, runs);
  assert.deepEqual(schedCard, {
    kind: "schedule",
    name: "sync-cpp2cs",
    cadence: "One-time",
    outcome: "completed",
    durationMs: 15_000,
    prompt: "8-minute check-in:\ncheck CI",
    preview: "8-minute check-in: check CI",
  });
  assert.equal(formatScheduleCadence("@every 30m"), "Every 30m");

  const prefixOnly = parseBotEventCard({ type: "user_message", clientMessageId: `${BOT_SCHEDULE_MESSAGE_PREFIX}abc`, text: "Run check" });
  assert.equal(prefixOnly?.kind, "schedule");
  assert.equal(parseBotEventCard({ type: "user_message", text: "Normal human question" }), null);

  const row = (seqStart: number, item: { type: string; [key: string]: unknown }, ts = "2026-12-22T00:00:00.000Z") => ({
    seqStart, seqEnd: seqStart, timestamp: ts, provider: "pi", item,
  });
  const linked = linkCompactionRows([
    row(1, { type: "compaction", status: "completed" }), // standalone overflow compaction: NOT absorbed
    row(2, { type: "user_message", clientMessageId: `${BOT_AUTO_COMPACT_MESSAGE_PREFIX}2`, text: BOT_AUTO_COMPACT_PROMPT }, "2026-12-22T00:00:00.000Z"),
    row(3, { type: "compaction", status: "loading" }, "2026-12-22T00:00:01.000Z"),
    row(4, { type: "compaction", status: "completed" }, "2026-12-22T00:01:15.000Z"),
    row(5, { type: "assistant_message", text: "next reply" }),
    row(6, { type: "compaction", status: "completed" }), // standalone after assistant: NOT absorbed
  ]);
  assert.equal(linked.absorbed.has(1), false);
  assert.equal(linked.absorbed.has(3), true);
  assert.equal(linked.absorbed.has(4), true);
  assert.equal(linked.absorbed.has(6), false);
  assert.deepEqual(linked.states.get(2), { status: "completed", durationMs: 75_000 });

  assert.equal(summarizeOutlinePreview(BOT_AUTO_COMPACT_PROMPT), "Auto-compact");
  assert.equal(summarizeOutlinePreview("/compact focus"), "Compact context");
});

test("GET /api/bot/threads/:ws/schedule-runs exposes thread schedule runs and compaction records", async t => {
  const { http, store } = await fixture(t);
  const now = Date.now();
  store.saveBotSchedule({
    id: "sched-1", name: "ci-check", cron: "@every 15m", timezone: "UTC", prompt: "Check CI",
    targetMode: "thread", targetWorkspaceId: workspaceId, provider: null, model: null, thinkingOptionId: null,
    modeId: null, maxRuns: null, runCount: 0, expiresAt: null, status: "active", pauseReason: null,
    lastRunAt: null, nextRunAt: now, createdAt: now, updatedAt: now,
  });
  const claim = store.claimBotSchedule("sched-1", now, now + 900_000, now)!;
  assert.match(claim.messageId, new RegExp(`^${BOT_SCHEDULE_MESSAGE_PREFIX}`));
  store.bindBotScheduleRun(claim.id, workspaceId, agentId);
  store.recordBotCompaction(workspaceId, {
    messageId: `${BOT_AUTO_COMPACT_MESSAGE_PREFIX}rec1`,
    agentId,
    contextBefore: 170_000,
    contextMax: 1_000_000,
    threshold: 160_000,
    contextAfter: 40_000,
    startedAt: now,
    completedAt: now + 60_000,
  });

  const res = await http(`/bot/threads/${workspaceId}/schedule-runs`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].messageId, claim.messageId);
  assert.equal(body.items[0].scheduleName, "ci-check");
  assert.equal(body.items[0].cron, "@every 15m");
  assert.equal(body.compactions.length, 1);
  assert.equal(body.compactions[0].contextBefore, 170_000);
  assert.equal(body.compactions[0].contextAfter, 40_000);

  assert.equal((await http("/bot/threads/wks_missing/schedule-runs")).status, 404);
});
