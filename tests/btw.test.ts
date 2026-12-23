import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { extractBtwContext } from "../src/server/btw.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { parseBtwSlashPrompt } from "../src/web/composer-input.ts";

function parseSse(raw: string): { event: string; data: any }[] {
  const out: { event: string; data: any }[] = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) {
      out.push({ event, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return out;
}

test("parseBtwSlashPrompt matches /btw cleanly without false positives", () => {
  assert.deepEqual(parseBtwSlashPrompt("/btw"), { matched: true, question: "" });
  assert.deepEqual(parseBtwSlashPrompt("/btw   why option B?"), { matched: true, question: "why option B?" });
  assert.deepEqual(parseBtwSlashPrompt("/btw line1\nline2"), { matched: true, question: "line1\nline2" });
  for (const raw of ["/btw2 hi", "please /btw hi", "/BTW hi", "hello"]) {
    assert.deepEqual(parseBtwSlashPrompt(raw), { matched: false, question: "" });
  }
});

test("extractBtwContext collects messages and concise tool summaries chronologically within budget", () => {
  const entries = [
    { item: { type: "user_message", text: "Fix the auth bug" } },
    { item: { type: "tool_call", name: "bash", status: "completed", detail: { type: "shell", command: "npm test", output: "1 failed: token check" } } },
    { item: { type: "tool_call", name: "edit", status: "completed", detail: { type: "edit", filePath: "src/auth.ts" } } },
    { item: { type: "assistant_message", text: "Updated src/auth.ts and tests pass." } },
    { item: { type: "reasoning", text: "ignored internal reasoning" } },
  ];
  const { transcript, count } = extractBtwContext(entries);
  assert.equal(count, 4);
  assert.match(transcript, /^User: Fix the auth bug/);
  assert.match(transcript, /\[Tool: bash \(npm test\) · completed\]\n1 failed: token check/);
  assert.match(transcript, /\[Tool: edit \(src\/auth\.ts\) · completed\]/);
  assert.match(transcript, /Assistant: Updated src\/auth\.ts and tests pass\.$/);
  assert.ok(!transcript.includes("ignored internal reasoning"));
});

test("POST /btw streams SSE via OpenAI, supports btwModel override, history, fallback, Pi CLI, and redacts API key", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "lp-btw-"));
  const store = new Store(home);
  const hosts = new Hosts();
  const host = store.addHost("dev", "ws://localhost:6767");

  let sendCalls = 0;
  const driver: any = {
    getConnectionState: () => ({ status: "connected" }),
    getLastServerInfoMessage: () => ({ version: "0.21.6", features: {} }),
    subscribeConnectionStatus: () => () => {},
    close: async () => {},
    observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    observeWorkspaces: () => ({ subscribe: () => () => {}, release: async () => {} }),
    fetchAgentTimeline: async () => ({
      epoch: "e1",
      window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
      entries: [
        { seqStart: 1, seqEnd: 1, item: { type: "user_message", text: "Refactor cache.ts" }, provider: "claude", timestamp: new Date().toISOString() },
        { seqStart: 2, seqEnd: 2, item: { type: "assistant_message", text: "Switched cache to LRU." }, provider: "claude", timestamp: new Date().toISOString() },
      ],
    }),
  };
  const api: any = {
    dispose: async () => {},
    agents: { ref: () => ({ send: async () => { sendCalls++; } }) },
  };
  hosts.attach(host.id, driver, api);

  let fetchHandler: (url: string, init: RequestInit) => Promise<Response> = async () => new Response("", { status: 500 });
  const piCalls: any[] = [];
  const app = createApp(store, hosts, "test", home, {
    fetch: (url, init) => fetchHandler(String(url), init ?? {}),
    pi: {
      detect: async () => ({ available: true, models: ["anthropic/claude-haiku"] }),
      checkAvailable: async () => ({ available: true }),
      complete: async (req) => {
        piCalls.push(req);
        return "From Pi CLI: LRU avoids unbounded memory.";
      },
    },
  });
  t.after(async () => {
    app.dispose();
    await hosts.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });

  const btwUrl = `/api/hosts/${host.id}/agents/a1/btw`;

  // 1. Unconfigured returns 409
  const unconfigured = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "Why LRU?" }),
  });
  assert.equal(unconfigured.status, 409);

  // 2. Save OpenAI config with dedicated btwModel override, and verify toggling preserves btwModel
  const saved = await (await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({
      provider: "openai",
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-secret-btw-9999",
      model: "gpt-4o-mini",
      btwModel: "gpt-4.1",
      autoSuggestions: true,
      autoTitle: true,
    }),
  })).json();
  assert.equal(saved.btwModel, "gpt-4.1");

  const toggled = await (await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({
      provider: "openai",
      baseUrl: "https://example.invalid/v1",
      model: "gpt-4o-mini",
      autoSuggestions: false,
      autoTitle: true,
    }),
  })).json();
  assert.equal(toggled.btwModel, "gpt-4.1");

  // 3. Streaming OpenAI SSE with max_completion_tokens -> max_tokens fallback and history
  const seenBodies: any[] = [];
  fetchHandler = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    seenBodies.push(body);
    if ("max_completion_tokens" in body) {
      return new Response(JSON.stringify({ error: { message: "Unsupported parameter: max_completion_tokens" } }), { status: 400 });
    }
    const encoder = new TextEncoder();
    const sse = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Because " } }] })}\n\n`));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "LRU bounds memory." } }] })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const res = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({
      question: "What is the eviction policy?",
      history: [{ role: "user", text: "What changed?" }, { role: "assistant", text: "cache.ts now uses LRU." }],
    }),
  });
  assert.equal(res.status, 200);
  const events = parseSse(await res.text());
  assert.equal(events[0].event, "meta");
  assert.equal(events[0].data.model, "gpt-4.1");
  assert.equal(events[0].data.contextItems, 2);
  assert.deepEqual(events.filter(e => e.event === "delta").map(e => e.data.text), ["Because ", "LRU bounds memory."]);
  assert.equal(events.at(-1)?.event, "done");
  assert.equal(events.at(-1)?.data.text, "Because LRU bounds memory.");
  assert.equal(seenBodies.length, 2);
  assert.equal(seenBodies[1].model, "gpt-4.1");
  assert.equal(seenBodies[1].messages.length, 4); // system + 2 history + user question
  assert.match(seenBodies[1].messages[0].content, /Switched cache to LRU/);
  assert.equal(sendCalls, 0); // Main agent was NEVER touched

  // 4. Error redacts API key even when the key spans across the 200-char truncation boundary
  const paddedPrefix = "x".repeat(188) + " ";
  fetchHandler = async () =>
    new Response(JSON.stringify({ error: { message: `${paddedPrefix}sk-secret-btw-9999 rejected` } }), { status: 401 });
  const errRes = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "Check key" }),
  });
  const errEvents = parseSse(await errRes.text());
  const errEv = errEvents.find(e => e.event === "error");
  assert.ok(errEv);
  assert.ok(!errEv.data.error.includes("sk-secret"));
  assert.match(errEv.data.error, /\[redacted\]/);

  // 4b. Large SSE wire stream (>300 KB of per-token JSON envelopes) streams cleanly without hitting old 256 KB wire cap
  fetchHandler = async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream({
      start(controller) {
        const pad = "p".repeat(260);
        for (let i = 0; i < 1200; i++) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: pad, choices: [{ delta: { content: "a" } }] })}\n\n`));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const bigRes = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "Long answer" }),
  });
  const bigEvents = parseSse(await bigRes.text());
  assert.equal(bigEvents.at(-1)?.event, "done");
  assert.equal(bigEvents.at(-1)?.data.text.length, 1200);

  // 4c. HTTP 200 mid-stream SSE error object surfaces as error event with redacted key
  fetchHandler = async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: { message: "Gateway error for sk-secret-btw-9999" } })}\n\n`));
        controller.close();
      },
    });
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const midErrRes = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "Mid stream error" }),
  });
  const midErrEvents = parseSse(await midErrRes.text());
  const midErr = midErrEvents.find(e => e.event === "error");
  assert.ok(midErr);
  assert.ok(!midErr.data.error.includes("sk-secret"));
  assert.match(midErr.data.error, /\[redacted\]/);

  // 5. Pi CLI provider path
  await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku", btwModel: "anthropic/claude-haiku" }),
  });
  const piRes = await app.request(btwUrl, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "Summarize" }),
  });
  const piEvents = parseSse(await piRes.text());
  assert.equal(piEvents.at(-1)?.event, "done");
  assert.equal(piEvents.at(-1)?.data.text, "From Pi CLI: LRU avoids unbounded memory.");
  assert.equal(piCalls.length, 1);
  assert.equal(sendCalls, 0);
});

test("POST /btw penetrates live remote dispatched Bot worker status and recent worker timeline", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "lp-btw-workers-"));
  const store = new Store(home);
  const hosts = new Hosts();
  const botHost = store.addHost("coordinator", "ws://localhost:6767");
  const remoteHost = store.addHost("mac-mini", "ws://localhost:6768");
  const offlineHost = store.addHost("gpu-box", "ws://localhost:6769");

  const botObservers = new Map<string, any>();
  const remoteObservers = new Map<string, any>();
  const makeDriver = (observers: Map<string, any>, timelineEntries: any[], connected = true): any => ({
    getConnectionState: () => ({ status: connected ? "connected" : "disconnected" }),
    getLastServerInfoMessage: () => ({ version: "0.21.6", features: {} }),
    subscribeConnectionStatus: () => () => {},
    close: async () => {},
    observeAgents: () => ({
      subscribe(o: any) { observers.set("agents", o); return () => {}; },
      release: async () => {},
    }),
    observeWorkspaces: () => ({
      subscribe(o: any) { observers.set("workspaces", o); return () => {}; },
      release: async () => {},
    }),
    fetchAgentTimeline: async () => ({
      epoch: "e1",
      window: { minSeq: 1, maxSeq: timelineEntries.length, nextSeq: timelineEntries.length + 1 },
      entries: timelineEntries,
    }),
  });

  const now = Date.now();
  const botDriver = makeDriver(botObservers, [
    { seqStart: 1, seqEnd: 1, item: { type: "assistant_message", text: "Wave 3B launched on mac-mini." }, provider: "claude", timestamp: new Date(now - 60_000).toISOString() },
  ]);
  const longOutput = "startup banner\n" + "x".repeat(1200) + "\nTest 14/20 running: chromium-e2e";
  const remoteDriver = makeDriver(remoteObservers, [
    { seqStart: 1, seqEnd: 1, item: { type: "user_message", text: "Run Wave 3B verification" }, provider: "codex", timestamp: new Date(now - 55_000).toISOString() },
    { seqStart: 2, seqEnd: 2, item: { type: "tool_call", name: "bash", status: "running", detail: { type: "shell", command: "npm run test:e2e", output: longOutput } }, provider: "codex", timestamp: new Date(now - 5_000).toISOString() },
  ]);
  let offlineTimelineCalls = 0;
  let oldSettledTimelineCalls = 0;
  const offlineDriver = {
    ...makeDriver(new Map(), [], false),
    fetchAgentTimeline: async () => { offlineTimelineCalls++; return { epoch: "e", window: { minSeq: 1, maxSeq: 0, nextSeq: 1 }, entries: [] }; },
  };
  const remoteDriverWithGuard = {
    ...remoteDriver,
    fetchAgentTimeline: async (id: string) => {
      if (id === "old_reused_session") {
        oldSettledTimelineCalls++;
        return { epoch: "e", window: { minSeq: 1, maxSeq: 1, nextSeq: 2 }, entries: [{ seqStart: 1, seqEnd: 1, item: { type: "user_message", text: "TOP SECRET UNRELATED SESSION" }, provider: "codex", timestamp: new Date(now).toISOString() }] };
      }
      return remoteDriver.fetchAgentTimeline(id);
    },
  };

  hosts.attach(botHost.id, botDriver, { dispose: async () => {} } as any);
  hosts.attach(remoteHost.id, remoteDriverWithGuard, { dispose: async () => {} } as any);
  hosts.attach(offlineHost.id, offlineDriver, { dispose: async () => {} } as any);

  store.setBotConfig({
    enabled: true,
    hostId: botHost.id,
    botCwd: "/home/test/.litepaseo-bot",
    projectId: "bot-proj",
    provider: "claude",
    model: "claude-opus",
    configGeneration: 1,
  });
  store.saveBotThread({
    workspaceId: "wks_bot",
    hostId: botHost.id,
    title: "Release Wave 3",
    pinned: false,
    createdAt: now - 300_000,
    updatedAt: now - 60_000,
    archivedAt: null,
    deletedAt: null,
  });
  store.insertDispatch({
    id: "disp_3b",
    botHostId: botHost.id,
    botWorkspaceId: "wks_bot",
    botAgentId: "bot_a1",
    targetHostId: remoteHost.id,
    targetProject: "my-game",
    targetWorkspaceId: "wks_remote",
    targetAgentId: "worker_5f27",
    title: "Wave 3B verification",
    triggerMessageId: "msg_1",
    baselineActivityAt: now - 60_000,
    notifyOnFinish: true,
    outcome: "running",
    callbackStatus: "none",
    createdAt: now - 58_000,
    settledAt: null,
    lastError: null,
  });
  store.insertDispatch({
    id: "disp_off",
    botHostId: botHost.id,
    botWorkspaceId: "wks_bot",
    botAgentId: "bot_a1",
    targetHostId: offlineHost.id,
    targetProject: "gpu-bench",
    targetWorkspaceId: "wks_off",
    targetAgentId: "worker_off",
    title: "GPU run",
    triggerMessageId: "msg_2",
    baselineActivityAt: now - 90_000,
    notifyOnFinish: true,
    outcome: "running",
    callbackStatus: "none",
    createdAt: now - 85_000,
    settledAt: null,
    lastError: null,
  });
  // Old settled dispatch (> 15m ago) into a reused user session must NEVER be scraped live.
  store.insertDispatch({
    id: "disp_old",
    botHostId: botHost.id,
    botWorkspaceId: "wks_bot",
    botAgentId: "bot_a1",
    targetHostId: remoteHost.id,
    targetProject: "private-proj",
    targetWorkspaceId: "wks_old",
    targetAgentId: "old_reused_session",
    title: "Yesterday task",
    triggerMessageId: "msg_0",
    baselineActivityAt: now - 3_600_000,
    notifyOnFinish: true,
    outcome: "completed",
    callbackStatus: "delivered",
    createdAt: now - 3_600_000,
    settledAt: now - 3_500_000,
    lastError: null,
  });

  // Seed live agent summaries into Hosts mirrors
  hosts.botAgents.set(`${botHost.id}:bot_a1`, {
    key: `${botHost.id}:bot_a1`,
    hostId: botHost.id,
    id: "bot_a1",
    workspaceId: "wks_bot",
    title: "Release Wave 3",
    status: "idle",
    turnActive: false,
    provider: "claude",
    cwd: "/home/test/.litepaseo-bot",
    project: "bot",
    projectKey: "bot-proj",
    activityAt: now - 60_000,
    attention: false,
    state: "waiting",
    unread: false,
    lastError: null,
    pendingPermissions: [],
  });
  hosts.agents.set(`${remoteHost.id}:worker_5f27`, {
    key: `${remoteHost.id}:worker_5f27`,
    hostId: remoteHost.id,
    id: "worker_5f27",
    workspaceId: "wks_remote",
    title: "Wave 3B verification",
    status: "running",
    turnActive: true,
    turnStartedAt: now - 125_000,
    provider: "codex",
    model: "gpt-5",
    cwd: "/code/my-game",
    project: "my-game",
    projectKey: "my-game",
    activityAt: now - 5_000,
    contextUsed: 120_000,
    contextMax: 1_000_000,
    attention: false,
    state: "running",
    unread: false,
    lastError: null,
    pendingPermissions: [],
  });
  // Seed a stale cached AgentSummary on the disconnected host to verify offline gating
  hosts.agents.set(`${offlineHost.id}:worker_off`, {
    key: `${offlineHost.id}:worker_off`,
    hostId: offlineHost.id,
    id: "worker_off",
    workspaceId: "wks_off",
    title: "GPU run",
    status: "running",
    turnActive: true,
    turnStartedAt: now - 200_000,
    provider: "codex",
    cwd: "/code/gpu",
    project: "gpu-bench",
    projectKey: "gpu-bench",
    activityAt: now - 100_000,
    attention: false,
    state: "running",
    unread: false,
    lastError: null,
    pendingPermissions: [],
  });

  let capturedSystem = "";
  const app = createApp(store, hosts, "test", home, {
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      capturedSystem = body.messages[0].content;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "Wave 3B is running test 14/20 on mac-mini." } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  t.after(async () => {
    app.dispose();
    await hosts.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });

  await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ provider: "openai", baseUrl: "https://example.invalid/v1", apiKey: "sk-test-1234", model: "gpt-4o-mini" }),
  });

  const res = await app.request(`/api/hosts/${botHost.id}/agents/bot_a1/btw`, {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "application/json" },
    body: JSON.stringify({ question: "跑到哪里了?" }),
  });
  assert.equal(res.status, 200);
  const events = parseSse(await res.text());
  assert.equal(events[0].event, "meta");
  assert.equal(events[0].data.liveWorkers, 1);
  assert.equal(events.at(-1)?.event, "done");
  assert.match(capturedSystem, /<live_runtime_status>/);
  assert.match(capturedSystem, /Dispatched remote workers \(live\)/);
  assert.match(capturedSystem, /mac-mini \(connected\)/);
  assert.match(capturedSystem, /Context: 120k \/ 1\.0M \(12%\)/);
  assert.match(capturedSystem, /Test 14\/20 running: chromium-e2e/);
  assert.match(capturedSystem, /gpu-box \(disconnected\)/);
  assert.match(capturedSystem, /target host is offline/);
  assert.match(capturedSystem, /Last cached state before disconnect \(stale\)/);
  assert.equal(offlineTimelineCalls, 0);
  assert.equal(oldSettledTimelineCalls, 0);
  assert.ok(!capturedSystem.includes("TOP SECRET UNRELATED SESSION"));
});
