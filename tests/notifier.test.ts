import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIVE_GRACE_MS, Notifier, PROJECT_COOLDOWN_MS, type PushMessage } from "../src/server/notifier.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import type { AgentSummary } from "../src/shared/wire.ts";

const summary = (extra: Partial<AgentSummary> = {}): AgentSummary => ({
  key: "h:a",
  hostId: "h",
  id: "a",
  title: "Fix the tests",
  status: "idle",
  provider: "codex",
  cwd: "/code/repo",
  project: "repo",
  projectKey: null,
  activityAt: 1000,
  workspaceId: null,
  attention: false,
  state: "done",
  unread: false,
  lastError: null,
  pendingPermissions: [],
  ...extra,
});

const entry = (item: Record<string, unknown>, at = 1000) => ({ item, timestamp: new Date(at).toISOString() });
const reply = (text: string) => entry({ type: "assistant_message", text });

function setup(timeline: (id: string) => Promise<ReturnType<typeof entry>[]> = async () => []) {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-notify-"));
  const store = new Store(directory);
  store.addSession({ id: "s1", secretHash: "test", label: "test", created: 0, lastSeen: 0, expires: 1e15 });
  const sent: { endpoint: string; message: PushMessage }[] = [];
  const failing = new Set<string>();
  let now = 1000;
  let timers: { at: number; run: () => void }[] = [];
  let viewing = false;
  let active = false;
  const viewedAt = new Map<string, number>();
  const hosts = new Hosts();
  const attach = (hostId: string, serverId: string, { synced = false, connected = true } = {}) => hosts.clients.set(hostId, {
    connectionGeneration: 1, directory: { synced }, workspaces: { synced },
    driver: {
      getConnectionState: () => ({ status: connected ? "connected" : "offline" }),
      getLastServerInfoMessage: () => ({ serverId }),
      fetchAgentTimeline: async (id: string) => ({ entries: await timeline(id) }),
    },
  } as never);
  attach("h", "local");
  const notifier = new Notifier({
    store,
    hosts,
    sender: {
      async send(subscription, payload) {
        if (failing.has(subscription.endpoint)) throw Object.assign(new Error("gone"), { statusCode: 410 });
        sent.push({ endpoint: subscription.endpoint, message: JSON.parse(payload) });
      },
    },
    isViewing: () => viewing,
    deviceActive: () => active,
    viewedSince: (key, at) => viewing || (viewedAt.get(key) ?? -Infinity) >= at,
    hostLabel: () => "MacBook",
    now: () => now,
    schedule: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => { timers = timers.filter((t) => t !== timer); };
    },
  });
  const subscribe = (endpoint: string, prefs = { attention: true, turns: true }) =>
    store.savePushSubscription({ endpoint, sessionId: "s1", p256dh: "k", auth: "a", prefs, created: 0 });
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    store,
    notifier,
    hosts,
    attach,
    sent,
    failing,
    subscribe,
    settle,
    tick: (ms: number) => {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const timer of due) timer.run();
    },
    view: (on: boolean) => (viewing = on),
    activeDevice: (on: boolean) => (active = on),
    glance: (key: string) => viewedAt.set(key, now),
    cleanup: () => {
      notifier.dispose();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("needs-input and turn-end transitions notify; first sight and idle changes do not", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/1");
    t.subscribe("https://push.example/2", { attention: true, turns: false });
    t.notifier.transition(null, summary({ status: "running" })); // baseline
    await t.settle();
    assert.equal(t.sent.length, 0);

    const permission = { id: "p1", name: "Bash", title: "run npm test", kind: "tool" };
    t.notifier.transition(summary({ status: "running" }), summary({ status: "running", attention: true, pendingPermissions: [permission] }));
    await t.settle();
    assert.equal(t.sent.length, 2, "attention goes to both devices");
    assert.deepEqual(
      { title: t.sent[0].message.title, body: t.sent[0].message.body, url: t.sent[0].message.url, badge: t.sent[0].message.badge },
      { title: "repo · needs your input", body: "The agent wants to run npm test — MacBook", url: "/?session=h%3Aa", badge: 1 },
    );
    assert.equal(t.sent[0].message.tag, "project:h:repo", "one notification per project");
    assert.equal(t.notifier.waitingCount, 1);

    t.sent.length = 0;
    t.notifier.transition(summary({ status: "running", attention: true, pendingPermissions: [permission] }), summary({ status: "running" }));
    t.notifier.transition(summary({ status: "running" }), summary({ status: "idle", activityAt: 1000 }));
    await t.settle();
    assert.equal(t.sent.length, 0, "a turn end right after a push for the project waits for the cooldown");
    t.tick(PROJECT_COOLDOWN_MS);
    assert.deepEqual(t.sent.map((s) => [s.endpoint, s.message.title]), [["https://push.example/1", "repo · turn finished"]]);
    assert.equal(t.notifier.waitingCount, 0);

    t.sent.length = 0;
    t.notifier.transition(summary(), summary({ title: "Renamed" }));
    await t.settle();
    assert.equal(t.sent.length, 0, "idle metadata changes are silent");
  } finally {
    t.cleanup();
  }
});

test("failed turns, dedupe, stale ends, viewing suppression and dead subscriptions", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/live");
    t.subscribe("https://push.example/dead");
    t.failing.add("https://push.example/dead");
    t.notifier.transition(summary({ status: "running" }), summary({ status: "error" }));
    await t.settle();
    assert.equal(t.sent[0].message.title, "repo · turn failed");
    assert.deepEqual(t.store.pushSubscriptions().map((s) => s.endpoint), ["https://push.example/live"], "410 forgets the device");

    t.sent.length = 0;
    t.notifier.transition(summary({ status: "running" }), summary({ status: "idle" }));
    t.notifier.transition(summary({ status: "running" }), summary({ status: "idle" }));
    await t.settle();
    t.tick(PROJECT_COOLDOWN_MS);
    assert.equal(t.sent.length, 1, "a repeat within the dedupe window is dropped");

    t.tick(20 * 60_000);
    t.sent.length = 0;
    t.notifier.transition(summary({ status: "running" }), summary({ status: "idle", activityAt: 1000 }));
    await t.settle();
    assert.equal(t.sent.length, 0, "a turn end seen long after it happened is not announced");

    t.view(true);
    t.notifier.transition(summary(), summary({ attention: true }));
    await t.settle();
    assert.equal(t.sent.length, 0, "no push for the conversation you are looking at");
    assert.equal(t.notifier.waitingCount, 1, "but the badge count still tracks it");
  } finally {
    t.cleanup();
  }
});


test("viewing suppresses all devices; expired devices cannot receive pushes", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/desktop");
    t.store.addSession({ id: "s2", secretHash: "phone", label: "phone", created: 0, lastSeen: 0, expires: 2000 });
    t.store.savePushSubscription({ endpoint: "https://push.example/phone", sessionId: "s2", p256dh: "k", auth: "a", prefs: { attention: true, turns: true }, created: 0 });
    t.view(true);
    t.notifier.transition(summary(), summary({ attention: true }));
    await t.settle();
    assert.equal(t.sent.length, 0);
    t.view(false);
    t.sent.length = 0;
    t.tick(20_000);
    t.notifier.transition(summary(), summary({ attention: true }));
    await t.settle();
    assert.deepEqual(t.sent.map(s => s.endpoint), ["https://push.example/desktop"]);
    assert.deepEqual(t.store.pushSubscriptions().map(s => s.sessionId), ["s1"]);
  } finally { t.cleanup(); }
});


test("turn notifications use the agent reply, with safe fallback and one lookup for all devices", async () => {
  let reads = 0;
  const t = setup(async () => { reads++; return [reply("Fixed the bug.\nAll tests pass.")]; });
  try {
    t.subscribe("https://push.example/1"); t.subscribe("https://push.example/2");
    t.notifier.transition(summary({ status: "running" }), summary());
    await t.settle();
    assert.equal(reads, 1);
    assert.equal(t.sent.length, 2);
    assert.equal(t.sent[0].message.body, "Fixed the bug. All tests pass. — MacBook");
  } finally { t.cleanup(); }
  for (const preview of [async () => [], async () => { throw new Error("offline"); }]) {
    const f = setup(preview);
    try {
      f.subscribe("https://push.example/1");
      f.notifier.transition(summary({ status: "running" }), summary());
      await f.settle();
      assert.equal(f.sent[0].message.body, "The agent finished this turn. — MacBook");
    } finally { f.cleanup(); }
  }
});

test("failed turns show their error and viewing suppression avoids timeline reads", async () => {
  let reads = 0;
  const t = setup(async () => { reads++; return [reply("reply")]; });
  try {
    t.subscribe("https://push.example/1");
    t.notifier.transition(summary({ status: "running" }), summary({ status: "error", lastError: "Provider unavailable" }));
    await t.settle();
    assert.equal(t.sent[0].message.body, "Provider unavailable — MacBook");
    assert.equal(reads, 1, "failed turns also check the initiator");
    t.view(true);
    t.notifier.transition(summary({ status: "running" }), summary());
    await t.settle();
    assert.equal(reads, 1);
  } finally { t.cleanup(); }
});


test("viewing is rechecked after preparing the reply preview", async () => {
  let finish!: (value: ReturnType<typeof entry>[]) => void;
  const t = setup(() => new Promise(resolve => { finish = resolve; }));
  try {
    t.subscribe("https://push.example/phone");
    t.notifier.transition(summary({ status: "running" }), summary());
    t.view(true);
    finish([reply("Finished")]);
    await t.settle();
    assert.equal(t.sent.length, 0);
  } finally { t.cleanup(); }
});

const agent = (id: string, title: string, extra: Partial<AgentSummary> = {}) =>
  summary({ key: `h:${id}`, id, title, ...extra });
const finish = (t: ReturnType<typeof setup>, id: string, title: string) =>
  t.notifier.transition(agent(id, title, { status: "running", unread: false }), agent(id, title, { unread: true }));

test("a project's finished turns merge into one push per cooldown; needing input is never held", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/phone");
    finish(t, "a", "Fix tests");
    await t.settle();
    assert.deepEqual(t.sent.map((s) => s.message.title), ["repo · turn finished"], "a quiet project's first event goes out at once");

    t.sent.length = 0;
    finish(t, "b", "Docs");
    finish(t, "c", "Refactor");
    t.notifier.transition(agent("x", "Other", { status: "running", project: "other", projectKey: "other" }), agent("x", "Other", { project: "other", projectKey: "other" }));
    await t.settle();
    assert.deepEqual(t.sent.map((s) => s.message.title), ["other · turn finished"], "projects are throttled separately");

    t.sent.length = 0;
    t.tick(PROJECT_COOLDOWN_MS);
    assert.equal(t.sent.length, 1, "one push for the held turns");
    assert.deepEqual(
      { title: t.sent[0].message.title, body: t.sent[0].message.body, tag: t.sent[0].message.tag, url: t.sent[0].message.url },
      {
        title: "repo · 3 finished",
        body: "Done · Refactor: The agent finished this turn.\nDone · Docs: The agent finished this turn.\nDone · Fix tests: The agent finished this turn.\n— MacBook",
        tag: "project:h:repo",
        url: "/?session=h%3Ac",
      },
      "the push lists everything still unseen in the project, newest first",
    );

    t.sent.length = 0;
    t.notifier.transition(agent("a", "Fix tests", { unread: true }), agent("a", "Fix tests")); // opened
    t.notifier.transition(agent("b", "Docs", { unread: true }), agent("b", "Docs", { status: "running" })); // replied
    t.notifier.transition(agent("d", "Deploy", { status: "running" }), agent("d", "Deploy", { status: "running", attention: true }));
    await t.settle();
    assert.deepEqual(
      { title: t.sent[0].message.title, body: t.sent[0].message.body, url: t.sent[0].message.url },
      {
        title: "repo · 1 needs input, 1 finished",
        body: "Needs input · Deploy: The agent is waiting for your input.\nDone · Refactor: The agent finished this turn.\n— MacBook",
        url: "/?session=h%3Ad",
      },
      "input goes out within the cooldown; seen or resumed conversations drop out",
    );

    t.sent.length = 0;
    t.tick(PROJECT_COOLDOWN_MS);
    assert.equal(t.sent.length, 0, "nothing new: no push");
  } finally { t.cleanup(); }
});

test("held turns are dropped when seen before the cooldown ends; long digests are capped", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/phone");
    finish(t, "a", "A");
    await t.settle();
    finish(t, "b", "B");
    t.notifier.transition(agent("b", "B", { unread: true }), agent("b", "B"));
    t.sent.length = 0;
    t.tick(PROJECT_COOLDOWN_MS);
    assert.equal(t.sent.length, 0);

    for (const id of ["c", "d", "e", "f", "g"]) finish(t, id, id.toUpperCase());
    await t.settle();
    assert.equal(t.sent.length, 1, "the cooldown had ended: c goes out at once, the rest wait");
    t.sent.length = 0;
    t.tick(PROJECT_COOLDOWN_MS);
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0].message.title, "repo · 6 finished");
    assert.match(t.sent[0].message.body, /^Done · G: .*\n.*\n.*\nDone · D: .*\n\+2 more\n— MacBook$/);
  } finally { t.cleanup(); }
});

test("while a device is in use, pushes wait; a conversation opened meanwhile is not pushed", async () => {
  const t = setup();
  try {
    t.subscribe("https://push.example/phone");
    t.activeDevice(true);
    finish(t, "a", "Fix tests");
    finish(t, "b", "Docs");
    await t.settle();
    assert.equal(t.sent.length, 0, "the device in use gets the first look");
    t.tick(5_000);
    t.glance("h:a"); // clicked over a few seconds later, then moved on
    t.tick(ACTIVE_GRACE_MS["turn-done"]);
    assert.deepEqual(
      t.sent.map((s) => [s.message.title, s.message.url]),
      [["repo · turn finished", "/?session=h%3Ab"]],
      "only the conversation still unseen after the grace goes out",
    );

    t.sent.length = 0;
    t.notifier.transition(agent("c", "Deploy", { status: "running" }), agent("c", "Deploy", { status: "running", attention: true }));
    await t.settle();
    assert.equal(t.sent.length, 0);
    t.tick(ACTIVE_GRACE_MS.attention);
    assert.deepEqual(t.sent.map((s) => s.message.title), ["repo · 1 needs input, 1 finished"], "input waits less, and lists the earlier unseen turn");

    t.sent.length = 0;
    t.activeDevice(false);
    t.tick(PROJECT_COOLDOWN_MS);
    t.notifier.transition(agent("d", "Lint", { status: "running" }), agent("d", "Lint", { status: "error" }));
    await t.settle();
    assert.equal(t.sent.length, 1, "nobody at a device: no wait");
  } finally { t.cleanup(); }
});

for (const [failures, turns] of [[true, false], [false, true], [undefined, true], [undefined, false]] as const) {
  test(`turn preference isolation: failures=${failures}, turns=${turns}`, async () => {
    const t = setup();
    try {
      t.store.savePushSubscription({ endpoint: "https://push.example/split", sessionId: "s1", p256dh: "k", auth: "a", prefs: { attention: true, failures, turns }, created: 0 });
      t.notifier.transition(summary({ status: "running" }), summary({ status: "error" }));
      await t.settle();
      assert.equal(t.sent.length, (failures ?? turns) ? 1 : 0);
      t.notifier.transition(summary({ key: "h:b", status: "running", cwd: "/other", project: "other" }), summary({ key: "h:b", cwd: "/other", project: "other" }));
      await t.settle();
      assert.equal(t.sent.length, Number(failures ?? turns) + Number(turns));
    } finally { t.cleanup(); }
  });
}

test("digest cache separates failure-only and completion-only devices", async () => {
  const t = setup();
  try {
    for (const [endpoint, failures, turns] of [["failures", true, false], ["completions", false, true]] as const)
      t.store.savePushSubscription({ endpoint: `https://push.example/${endpoint}`, sessionId: "s1", p256dh: "k", auth: "a", prefs: { attention: true, failures, turns }, created: 0 });
    t.notifier.transition(summary({ status: "running" }), summary({ status: "error" }));
    await t.settle();
    assert.deepEqual(t.sent.map(s => s.endpoint), ["https://push.example/failures"]);
    t.notifier.transition(summary({ key: "h:b", status: "running" }), summary({ key: "h:b" }));
    t.tick(PROJECT_COOLDOWN_MS);
    await t.settle();
    assert.deepEqual(t.sent.map(s => s.endpoint), ["https://push.example/failures", "https://push.example/completions"]);
    assert.ok(!t.sent[1].message.body.includes("failed"));
  } finally { t.cleanup(); }
});

test("digest cache isolates failures when attention and turns are identical", async () => {
  const t = setup();
  try {
    for (const failures of [true, false])
      t.store.savePushSubscription({ endpoint: `https://push.example/${failures}`, sessionId: "s1", p256dh: "k", auth: "a", prefs: { attention: true, turns: false, failures }, created: 0 });
    t.notifier.transition(summary({ status: "running" }), summary({ status: "error" }));
    await t.settle();
    assert.deepEqual(t.sent.map(s => s.endpoint), ["https://push.example/true"]);
    t.sent.length = 0;
    t.notifier.transition(summary({ status: "error" }), summary({ status: "running" }));
    t.notifier.transition(summary({ status: "running" }), summary());
    await t.settle();
    t.tick(PROJECT_COOLDOWN_MS);
    await t.settle();
    assert.deepEqual(t.sent, [], "ordinary finishes reach neither subscription");
  } finally { t.cleanup(); }
});

test("Notifier.test counts only successful push deliveries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "litepaseo-notify-test-"));
  const store = new Store(dir);
  try {
    store.addSession({ id: "s1", secretHash: "h", label: "t", created: 0, lastSeen: 0, expires: 1e15 });
    store.savePushSubscription({ endpoint: "https://ok.example/1", sessionId: "s1", p256dh: "k", auth: "a", prefs: { attention: true, turns: true }, created: 0 });
    store.savePushSubscription({ endpoint: "https://fail.example/2", sessionId: "s1", p256dh: "k", auth: "a", prefs: { attention: true, turns: true }, created: 0 });
    const notifier = new Notifier({
      store,
      hosts: new Hosts(),
      sender: {
        async send(sub) {
          if (sub.endpoint.includes("fail")) throw Object.assign(new Error("gone"), { statusCode: 410 });
        },
      },
      isViewing: () => false,
      deviceActive: () => false,
      viewedSince: () => false,
      hostLabel: () => "Host",
    });
    assert.equal(await notifier.test("s1"), 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const fromAgent = (id: string, serverId?: string) => entry({
  type: "tool_call", name: "agent_message", agentMessage: { event: "message", sender: { id, serverId }, text: "Delegated task" },
}, 500);
const fromUser = (messageId?: string, clientMessageId?: string) => entry({ type: "user_message", messageId, clientMessageId }, 600);
const endTurn = (t: ReturnType<typeof setup>, next: AgentSummary, turnStartedAt = 700) =>
  t.notifier.transition({ ...next, state: "running", status: "running", turnActive: true, turnStartedAt, attention: false, pendingPermissions: [] }, next);

test("waiting for delegates is not a finish; only the final summary notifies", async ctx => {
  const t = setup(async () => [fromUser(), reply("Final summary")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  endTurn(t, summary({ state: "waiting", waitingOn: 2 }));
  endTurn(t, summary({ state: "waiting" }));
  endTurn(t, summary({ waitingOn: 1 }));
  await t.settle();
  assert.equal(t.sent.length, 0);
  endTurn(t, summary({ waitingOn: 0 }));
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.body), ["Final summary — MacBook"]);
  endTurn(t, summary({ status: "error", waitingOn: 1 }));
  await t.settle();
  assert.equal(t.sent[1].message.body, "The agent could not finish this turn. — MacBook");
});

for (const remote of [false, true]) {
  test(`${remote ? "cross-host" : "local"} sender suppresses completion and failure only until it disappears`, async ctx => {
    const t = setup(async () => [fromAgent("a", remote ? "remote" : undefined), reply("Child result")]);
    ctx.after(t.cleanup);
    t.subscribe("phone");
    t.attach("other", "remote");
    const sender = remote ? summary({ key: "other:a", hostId: "other" }) : summary();
    const directory = remote ? t.hosts.botAgents : t.hosts.agents;
    directory.set(sender.key, sender);
    const child = agent("b", "Child");
    const failed = { ...child, status: "error", lastError: "Child failed" };
    endTurn(t, child);
    endTurn(t, failed);
    await t.settle();
    assert.equal(t.sent.length, 0);
    directory.delete(sender.key);
    if (remote) t.hosts.agents.set("h:a", summary()); // same ID, wrong server
    endTurn(t, child);
    await t.settle();
    endTurn(t, failed);
    await t.settle();
    assert.deepEqual(t.sent.map(s => s.message.body), ["Child result — MacBook", "Child failed — MacBook"]);
  });
}

test("a disconnected remote sender retained in the directory cannot suppress a worker push", async ctx => {
  const t = setup(async () => [fromAgent("a", "remote")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  t.attach("other", "remote", { connected: false });
  t.hosts.agents.set("other:a", summary({ key: "other:a", hostId: "other" }));
  endTurn(t, agent("b", "Child"));
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.url), ["/?session=h%3Ab"]);
});

test("self-referencing senders and parents are not delegates", async ctx => {
  const t = setup(async id => id === "a" ? [fromAgent(id)] : []);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  for (const id of ["a", "b"]) {
    t.hosts.agents.set(`h:${id}`, agent(id, id, { state: "waiting" }));
    endTurn(t, agent(id, id, { parentAgentId: id, project: id }));
    await t.settle();
  }
  assert.deepEqual(t.sent.map(s => s.message.url), ["/?session=h%3Aa", "/?session=h%3Ab"]);
});

test("initializing → error checks the delegate's prompt even when activityAt predates it", async ctx => {
  const t = setup(async () => [fromAgent("a")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  t.hosts.agents.set("h:a", summary());
  const child = agent("b", "Child", { activityAt: 100 });
  t.notifier.transition({ ...child, status: "initializing", turnActive: true }, { ...child, status: "error" });
  await t.settle();
  assert.equal(t.sent.length, 0);
});

test("A → B → C: waking B with agent_finished keeps A as initiator and leaves the project cooldown free for A", async ctx => {
  const t = setup(async id => [
    id === "a" ? fromUser("prompt") : fromAgent(id === "b" ? "a" : "b"),
    entry({ type: "tool_call", name: "agent_finished" }, 700), reply(`${id} result`),
  ]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  for (const id of ["a", "b"]) t.hosts.agents.set(`h:${id}`, agent(id, id));
  for (const id of ["c", "b", "a"]) {
    finish(t, id, id);
    await t.settle();
  }
  assert.deepEqual(t.sent.map(s => s.message.body), ["a result — MacBook"]);
  t.tick(PROJECT_COOLDOWN_MS);
  assert.equal(t.sent.length, 1);
});

test("a human taking over a child overrides its waiting parent and recent delegated turn", async ctx => {
  const timeline = [fromAgent("a")];
  const t = setup(async () => timeline);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  t.hosts.agents.set("h:a", summary({ state: "waiting" }));
  const child = agent("b", "Child", { parentAgentId: "a" });
  endTurn(t, child);
  await t.settle();
  assert.equal(t.sent.length, 0);
  timeline.push(fromUser(), reply("Human answer"));
  endTurn(t, child);
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.body), ["Human answer — MacBook"]);
});

test("only a busy parent suppresses a child with missing or truncated provenance", async ctx => {
  const t = setup(async id => {
    if (id === "offline") throw new Error("offline");
    return [fromUser(), ...Array(200).fill(entry({ type: "reasoning" }))];
  });
  ctx.after(t.cleanup);
  t.subscribe("phone");
  t.attach("other", "remote");
  const child = agent("b", "Child", { parentAgentId: "a", parentServerId: "remote" });
  t.hosts.agents.set("h:a", summary({ state: "waiting" }));
  t.hosts.agents.set("other:a", summary({ key: "other:a", hostId: "other", status: "running" }));
  endTurn(t, child);
  endTurn(t, agent("offline", "Offline", { parentAgentId: "a", status: "error" }));
  await t.settle();
  assert.equal(t.sent.length, 0);
  t.hosts.agents.set("other:a", summary({ key: "other:a", hostId: "other" }));
  endTurn(t, child);
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.url), ["/?session=h%3Ab"]);
});

function dispatch(t: ReturnType<typeof setup>, notifyOnFinish = true) {
  const bot = agent("bot", "Bot", { workspaceId: "thread" });
  t.hosts.botAgents.set(bot.key, bot);
  t.store.saveBotThread({ workspaceId: "thread", hostId: "h", title: "Bot", pinned: false, createdAt: 1, updatedAt: 1, archivedAt: null, deletedAt: null });
  t.store.insertDispatch({ id: "dispatch", botHostId: "h", botAgentId: "bot", botWorkspaceId: "thread", targetHostId: "h",
    targetAgentId: "worker", targetWorkspaceId: "workspace", targetProject: "repo", title: "Task", triggerMessageId: "trigger",
    baselineActivityAt: 0, notifyOnFinish, outcome: "running", callbackStatus: "none", createdAt: 1, settledAt: null, lastError: null });
  return bot;
}

test("Bot waits silently for notifying dispatches, then pushes its final summary", async ctx => {
  const t = setup(async () => [fromUser(), reply("Final summary")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  const bot = dispatch(t);
  endTurn(t, bot);
  await t.settle();
  assert.equal(t.sent.length, 0, "running");
  t.store.queueDispatch("dispatch");
  endTurn(t, { ...bot, unread: true });
  await t.settle();
  assert.equal(t.sent.length, 0, "queued");
  t.store.settleDispatch("dispatch", "completed", null, "report");
  endTurn(t, bot);
  await t.settle();
  assert.equal(t.sent.length, 0, "callback pending");
  t.store.finishCallback("dispatch", "delivered");
  endTurn(t, bot);
  await t.settle();
  assert.deepEqual(t.sent.map(s => [s.message.kind, s.message.url, s.message.body]), [["turn-done", "/?bot=thread", "Final summary"]]);
});

test("hasActiveBotDispatches only suppresses the dispatching agent on its host and active thread", ctx => {
  const t = setup();
  ctx.after(t.cleanup);
  dispatch(t);
  const thread = t.store.botThread("thread")!;
  assert.equal(t.store.hasActiveBotDispatches("h", "thread", "bot"), true);
  assert.equal(t.store.hasActiveBotDispatches("h", "thread", "other"), false);
  assert.equal(t.store.hasActiveBotDispatches("other", "thread", "bot"), false);
  assert.equal(t.store.hasActiveBotDispatches("h", "other", "bot"), false);
  t.store.saveBotThread({ ...thread, archivedAt: 2 });
  assert.equal(t.store.hasActiveBotDispatches("h", "thread", "bot"), false);
  t.store.saveBotThread({ ...thread, deletedAt: 2 });
  assert.equal(t.store.hasActiveBotDispatches("h", "thread", "bot"), false);
});

test("Bot failures and attention still notify while waiting; detached and non-notifying work do not delay completion", async ctx => {
  const t = setup();
  ctx.after(t.cleanup);
  t.subscribe("phone");
  const bot = dispatch(t);
  endTurn(t, { ...bot, status: "error" });
  await t.settle();
  endTurn(t, { ...bot, attention: true, state: "needs_input" });
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.kind), ["turn-failed", "attention"]);
  t.store.detachCallbacks("h");
  t.store.insertDispatch({ ...t.store.dispatch("dispatch")!, id: "silent", notifyOnFinish: false, triggerMessageId: "silent" });
  t.tick(PROJECT_COOLDOWN_MS);
  endTurn(t, { ...bot, activityAt: 1000 + PROJECT_COOLDOWN_MS });
  await t.settle();
  assert.equal(t.sent[2].message.kind, "turn-done");
});

test("Bot worker notifications stay suppressed across callback delivery, but the Bot summary reaches the user", async ctx => {
  const t = setup(async id => id === "bot" ? [fromUser("callback"), reply("Bot summary")] : [fromUser("provider", "trigger")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  const bot = dispatch(t);
  const worker = agent("worker", "Worker");
  endTurn(t, worker);
  await t.settle();
  t.store.settleDispatch("dispatch", "completed", null, "report");
  t.store.finishCallback("dispatch", "delivered");
  endTurn(t, { ...worker, status: "error" });
  await t.settle();
  assert.equal(t.sent.length, 0);
  endTurn(t, bot);
  await t.settle();
  assert.deepEqual(t.sent.map(s => [s.message.title, s.message.url, s.message.body]), [["Bot", "/?bot=thread", "Bot summary"]]);
});

test("Bot dispatch needs the exact trigger, an attached callback and an active Bot thread and coordinator", async () => {
  for (const reason of ["other prompt", "other agent", "other host", "no callback", "detached", "archived", "deleted", "gone", "failed before send"]) {
    const t = setup(async () => [fromUser(reason === "other prompt" ? "human" : "trigger")]);
    try {
      t.subscribe("phone");
      const bot = dispatch(t, reason !== "no callback");
      if (reason === "detached") t.store.detachCallbacks("h");
      if (reason === "archived" || reason === "deleted") t.store.saveBotThread({ ...t.store.botThread("thread")!, [reason + "At"]: 100 });
      if (reason === "gone") t.hosts.botAgents.delete(bot.key);
      if (reason === "failed before send") t.store.settleDispatch("dispatch", "failed", "send rejected", null);
      t.attach("other", "remote");
      const worker = agent(reason === "other agent" ? "other" : "worker", "Worker");
      endTurn(t, reason === "other host" ? { ...worker, key: "other:worker", hostId: "other" } : worker);
      await t.settle();
      assert.equal(t.sent.length, 1, reason);
    } finally { t.cleanup(); }
  }
});

test("only an enabled coordinator in its Bot workspace or an unrevoked unsynced one can suppress pushes", async () => {
  for (const reason of ["removed", "wrong workspace", "disabled", "changed host", "revoked", "unsynced"]) {
    const timeline = [fromUser("trigger")];
    const t = setup(async () => timeline);
    try {
      t.subscribe("phone");
      const bot = dispatch(t);
      t.attach("h", "local", { synced: reason !== "unsynced" && reason !== "revoked" });
      t.store.setBotConfig({ hostId: reason === "changed host" ? "other" : "h", enabled: reason !== "disabled",
        configGeneration: 1, botCwd: "/bot", provider: "pi", model: "m" });
      if (["removed", "unsynced", "revoked"].includes(reason)) t.hosts.botAgents.delete(bot.key);
      if (reason === "removed") t.hosts.agents.set(bot.key, bot);
      if (reason === "wrong workspace") t.hosts.botAgents.set(bot.key, { ...bot, workspaceId: "other" });
      if (reason === "revoked") {
        t.store.enrollBotAgent("h", "thread", bot.id, "cookie");
        t.store.revokeBotAgent("h", bot.id);
      }
      const worker = agent("worker", "Worker");
      endTurn(t, worker);
      await t.settle();
      timeline.length = 0; // Exercise the same coordinator check without a prompt.
      endTurn(t, { ...worker, status: "error" });
      await t.settle();
      assert.deepEqual(t.sent.map(s => s.message.kind), reason === "unsynced" ? [] : ["turn-done", "turn-failed"], reason);
    } finally { t.cleanup(); }
  }
});

test("a long Bot turn stays delegated through settlement, but a later long human turn notifies", async ctx => {
  ctx.mock.method(Date, "now", () => 1000);
  const timeline = [fromUser("trigger"), ...Array(200).fill(entry({ type: "reasoning" }))];
  const t = setup(async () => timeline);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  dispatch(t);
  const worker = agent("worker", "Worker");
  endTurn(t, worker);
  await t.settle();
  assert.equal(t.sent.length, 0, "running");
  t.store.settleDispatch("dispatch", "completed", null, "report");
  t.store.finishCallback("dispatch", "delivered");
  endTurn(t, worker);
  await t.settle();
  assert.equal(t.sent.length, 0, "settled during the turn");
  timeline.push(entry({ type: "user_message", messageId: "human" }, 1100), ...Array(200).fill(entry({ type: "reasoning" }, 1200)));
  endTurn(t, { ...worker, activityAt: 1200 }, 1100);
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.kind), ["turn-done"]);
});

test("without a timeline, a failed dispatch with a callback suppresses a push but a queued dispatch does not", async ctx => {
  const t = setup(async () => { throw new Error("offline"); });
  ctx.after(t.cleanup);
  t.subscribe("phone");
  dispatch(t);
  t.store.queueDispatch("dispatch");
  const worker = agent("worker", "Worker");
  endTurn(t, worker);
  await t.settle();
  assert.deepEqual(t.sent.map(s => s.message.kind), ["turn-done"]);
  t.store.settleDispatch("dispatch", "failed", "worker failed", "report");
  endTurn(t, { ...worker, status: "error" });
  await t.settle();
  assert.equal(t.sent.length, 1);
});

test("attention bypasses delegation for child questions, worker permission requests and needs_input previews", async ctx => {
  const t = setup(async id => [id === "worker" ? fromUser("trigger") : fromAgent("a"), reply("Which file?")]);
  ctx.after(t.cleanup);
  t.subscribe("phone");
  dispatch(t);
  t.hosts.agents.set("h:a", summary({ state: "waiting" }));
  for (const [id, kind] of [["b", "question"], ["worker", "tool"], ["c", ""]]) {
    endTurn(t, agent(id, id, { state: "needs_input", attention: true, project: id, parentAgentId: "a",
      pendingPermissions: kind ? [{ id, name: "Bash", title: "run tests", kind }] : [] }));
    await t.settle();
  }
  assert.deepEqual(t.sent.map(s => [s.message.kind, s.message.body]), [
    ["attention", "The agent asks: run tests — MacBook"], ["attention", "The agent wants to run tests — MacBook"],
    ["attention", "Which file? — MacBook"],
  ]);
  assert.equal(t.notifier.waitingCount, 3);
});
