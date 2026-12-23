import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import {
  NextSuggestionCache,
  NextSuggestionError,
  clearNextSuggestion,
  generateNextSuggestion,
  generateTitle,
  nextSuggestionConfig,
  nextSuggestionSettings,
  parseSuggestionOutput,
  saveNextSuggestion,
  trimSuggestionContext,
} from "../src/server/next-suggestion.ts";
import { PiCliError, type PiRunner } from "../src/server/pi-cli.ts";
import type { Env, RouteContext } from "../src/server/route-context.ts";
import { registerSuggestionRoutes } from "../src/server/suggestion-routes.ts";

test("next-suggestion settings bind API keys to their origin and reject unsafe URLs", () => {
  const settings = new Map<string, string>();
  const store = {
    setting: (k: string) => settings.get(k) ?? null,
    setSetting: (k: string, v: string | null) => { if (v === null) settings.delete(k); else settings.set(k, v); },
  } as never;

  assert.equal(nextSuggestionSettings(store).configured, false);
  assert.throws(() => saveNextSuggestion(store, { baseUrl: "https://user:pass@api.openai.com/v1", apiKey: "sk-test" }));
  assert.throws(() => saveNextSuggestion(store, { baseUrl: "https://api.openai.com/v1?foo=1", apiKey: "sk-test" }));

  const saved = saveNextSuggestion(store, { baseUrl: "https://api.openai.com/v1/", apiKey: "sk-secret-1234", model: "gpt-4o-mini" });
  assert.equal(saved.configured, true);
  assert.equal(saved.baseUrl, "https://api.openai.com/v1");
  assert.equal(saved.keyHint, "…1234");
  assert.ok(!JSON.stringify(saved).includes("sk-secret-1234"));

  // Updating model on the same origin keeps the saved key.
  const sameOrigin = saveNextSuggestion(store, { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-nano" });
  assert.equal(sameOrigin.model, "gpt-4.1-nano");
  assert.equal(sameOrigin.keyHint, "…1234");

  // Changing origin without providing a new key is refused.
  assert.throws(() => saveNextSuggestion(store, { baseUrl: "https://other.example.com/v1", model: "gpt-4o-mini" }), /API key is required/);

  clearNextSuggestion(store);
  assert.equal(nextSuggestionSettings(store).configured, false);
});

test("next-suggestion trims context, parses JSON/fenced output, redacts keys on error, and dedupes cache", async () => {
  const trimmed = trimSuggestionContext([
    { role: "user", text: "Fix the bug" },
    { role: "assistant", text: "Working on it" },
    { role: "assistant", text: "Fixed it and tests pass." },
  ]);
  assert.equal(trimmed.length, 2);
  assert.equal(trimmed[1]!.text, "Fixed it and tests pass.");

  assert.equal(parseSuggestionOutput('{"suggestion":"Run the full check suite"}'), "Run the full check suite");
  assert.equal(parseSuggestionOutput("```json\n{\"suggestion\":\"Add a test for empty input\"}\n```"), "Add a test for empty input");
  assert.equal(parseSuggestionOutput('{"suggestion":""}'), "");
  assert.throws(() => parseSuggestionOutput('{"suggestion":"line1\\nline2"}'));

  let calls = 0;
  const fakeFetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"suggestion":"Ship 0.12.0"}' } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const cache = new NextSuggestionCache();
  const cfg = { baseUrl: "https://api.openai.com/v1", apiKey: "sk-top-secret", model: "gpt-4o-mini" };
  const [a, b] = await Promise.all([
    cache.getOrRun("h:a:10", () => generateNextSuggestion(cfg, trimmed, fakeFetch)),
    cache.getOrRun("h:a:10", () => generateNextSuggestion(cfg, trimmed, fakeFetch)),
  ]);
  assert.equal(a, "Ship 0.12.0");
  assert.equal(b, "Ship 0.12.0");
  assert.equal(calls, 1);

  const errFetch = (async () =>
    new Response(JSON.stringify({ error: { message: "Invalid key sk-top-secret" } }), { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    () => generateNextSuggestion(cfg, trimmed, errFetch),
    (err: Error) => !err.message.includes("sk-top-secret") && err.message.includes("[redacted]"),
  );

  // Falls back from max_completion_tokens to max_tokens for legacy gateways.
  const seenBodies: Record<string, unknown>[] = [];
  const legacyFetch = (async (_url: unknown, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    seenBodies.push(parsed);
    if ("max_completion_tokens" in parsed) {
      return new Response(JSON.stringify({ error: { message: "Unknown parameter: max_completion_tokens" } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"suggestion":"Check logs"}' } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const fallback = await generateNextSuggestion(cfg, trimmed, legacyFetch);
  assert.equal(fallback, "Check logs");
  assert.equal(seenBodies.length, 2);
  assert.ok("max_completion_tokens" in seenBodies[0]!);
  assert.ok("max_tokens" in seenBodies[1]!);
});

test("NextSuggestionCache.clear invalidates in-flight results so settings changes never cache stale output", async () => {
  const cache = new NextSuggestionCache();
  let resolveFirst!: (v: string) => void;
  const p1 = cache.getOrRun("k1", () => new Promise((r) => { resolveFirst = r; }));
  cache.clear();
  resolveFirst("old model suggestion");
  assert.equal(await p1, "old model suggestion");
  const p2 = await cache.getOrRun("k1", async () => "new model suggestion");
  assert.equal(p2, "new model suggestion");
});

test("next-suggestion supports local Pi CLI config, legacy OpenAI rows, and provider switching", () => {
  const settings = new Map<string, string>();
  const store = {
    setting: (k: string) => settings.get(k) ?? null,
    setSetting: (k: string, v: string | null) => { if (v === null) settings.delete(k); else settings.set(k, v); },
  } as never;

  // Legacy saved OpenAI JSON without provider/toggles upgrades cleanly.
  settings.set("next_suggestion", JSON.stringify({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-legacy-9999", model: "gpt-4o-mini" }));
  const legacy = nextSuggestionSettings(store);
  assert.deepEqual(legacy, {
    configured: true,
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    btwModel: "",
    keyHint: "…9999",
    autoSuggestions: true,
    autoTitle: true,
  });

  // Switch to Pi CLI (no API key required, independent toggles supported).
  const piSaved = saveNextSuggestion(store, {
    provider: "pi",
    model: "anthropic/claude-haiku-4-5",
    autoSuggestions: false,
    autoTitle: true,
  });
  assert.deepEqual(piSaved, {
    configured: true,
    provider: "pi",
    baseUrl: "",
    model: "anthropic/claude-haiku-4-5",
    btwModel: "",
    keyHint: "",
    autoSuggestions: false,
    autoTitle: true,
  });
  assert.deepEqual(nextSuggestionConfig(store), {
    provider: "pi",
    model: "anthropic/claude-haiku-4-5",
    autoSuggestions: false,
    autoTitle: true,
  });

  // Invalid Pi model flags/characters are rejected.
  assert.throws(() => saveNextSuggestion(store, { provider: "pi", model: "--no-tools" }), /unsupported characters/i);
  assert.throws(() => saveNextSuggestion(store, { provider: "pi", model: "bad model" }), /unsupported characters/i);

  // Switching back to OpenAI requires a new API key (old key was dropped).
  assert.throws(() => saveNextSuggestion(store, { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" }), /API key is required/);

  // Legacy partial OpenAI updates preserve previously disabled toggles instead of re-enabling them.
  saveNextSuggestion(store, {
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-new-4321",
    model: "gpt-4o-mini",
    autoSuggestions: false,
    autoTitle: true,
  });
  const partialUpdate = saveNextSuggestion(store, { baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" });
  assert.equal(partialUpdate.model, "gpt-4.1-mini");
  assert.equal(partialUpdate.autoSuggestions, false);
  assert.equal(partialUpdate.autoTitle, true);
});

test("NextSuggestionCache cancels shared work on clear or when all callers abort, while preserving active tabs", async () => {
  const cache = new NextSuggestionCache();
  let sharedSignal: AbortSignal | undefined;
  let resolveRun!: (v: string) => void;
  const tabA = new AbortController();
  const tabB = new AbortController();

  const pA = cache.getOrRun("k-shared", (sig) => {
    sharedSignal = sig;
    return new Promise((r) => { resolveRun = r; });
  }, tabA.signal);
  const pB = cache.getOrRun("k-shared", async () => "should not run", tabB.signal);

  // Tab A disconnects, but Tab B is still waiting: shared work must NOT abort.
  tabA.abort();
  await assert.rejects(() => pA, (err: Error) => err.name === "AbortError");
  assert.equal(sharedSignal?.aborted, false);
  resolveRun("done");
  assert.equal(await pB, "done");

  // Single caller disconnecting aborts the underlying shared signal AND immediately removes
  // the entry from inflight so a reconnecting caller starts fresh work instead of inheriting a
  // canceled promise (and late resolution of the canceled promise never poisons the cache).
  let singleSignal: AbortSignal | undefined;
  let resolveCanceled!: (v: string) => void;
  const single = new AbortController();
  const pSingle = cache.getOrRun("k-single", (sig) => {
    singleSignal = sig;
    return new Promise((r) => { resolveCanceled = r; });
  }, single.signal);
  single.abort();
  await assert.rejects(() => pSingle, (err: Error) => err.name === "AbortError");
  assert.equal(singleSignal?.aborted, true);

  // Reconnect while the previous promise hasn't settled yet -> runs fresh work!
  const fresh = await cache.getOrRun("k-single", async () => "fresh result");
  assert.equal(fresh, "fresh result");
  resolveCanceled("stale canceled result");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await cache.getOrRun("k-single", async () => "unused"), "fresh result");

  // cache.clear() aborts any in-flight work.
  let clearedSignal: AbortSignal | undefined;
  const pCleared = cache.getOrRun("k-clear", (sig) => {
    clearedSignal = sig;
    return new Promise((_res, rej) => {
      sig.addEventListener("abort", () => rej(Object.assign(new Error("Aborted"), { name: "AbortError" })));
    });
  });
  cache.clear();
  assert.equal(clearedSignal?.aborted, true);
  await assert.rejects(() => pCleared, (err: Error) => err.name === "AbortError");
});

test("Pi CLI provider powers next-suggestion and generate-title routes with independent feature toggles", async () => {
  const settings = new Map<string, string>();
  const store = {
    setting: (k: string) => settings.get(k) ?? null,
    setSetting: (k: string, v: string | null) => { if (v === null) settings.delete(k); else settings.set(k, v); },
  } as RouteContext["store"];

  let piAvailable = false;
  const piCalls: { model: string; instruction: string; input: string }[] = [];
  const fakePi: PiRunner = {
    async detect() {
      return piAvailable
        ? { available: true, version: "1.10.0", models: ["anthropic/claude-haiku-4-5"] }
        : { available: false, models: [], error: "Pi CLI (pi) was not found on this server." };
    },
    async complete(req) {
      piCalls.push({ model: req.model, instruction: req.instruction, input: req.input });
      if (req.instruction.includes('"title"')) return '{"title":"Fix flaky test"}';
      return '{"suggestion":"Run the full check suite now."}';
    },
  };

  const renamed: unknown[] = [];
  const driver = {
    async fetchAgentTimeline() {
      return {
        entries: [
          { item: { type: "user_message", text: "Fix the flaky test" } },
          { item: { type: "assistant_message", text: "Done, all tests pass." } },
        ],
      };
    },
    async updateAgent(...args: unknown[]) { renamed.push(args); },
  };

  const app = new Hono<Env>();
  registerSuggestionRoutes(app, {
    store,
    hosts: { get: () => ({ driver }), findAgent: (key: string) => key === "h:a" ? { title: "Old" } : undefined },
    pi: fakePi,
  } as unknown as RouteContext);

  // Detection reports unavailable and PUT refuses enabling Pi CLI.
  const unavailable = await app.request("/api/next-suggestion/pi");
  assert.equal(unavailable.status, 200);
  assert.equal((await unavailable.json()).available, false);

  const rejectedSave = await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku-4-5" }),
  });
  assert.equal(rejectedSave.status, 400);

  // Make Pi available and enable Auto-title ONLY (autoSuggestions: false).
  piAvailable = true;
  const saved = await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku-4-5", autoSuggestions: false, autoTitle: true }),
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.provider, "pi");
  assert.equal(savedBody.autoSuggestions, false);
  assert.equal(savedBody.autoTitle, true);

  // Automatic next-suggestion is disabled while autoTitle and /test still work.
  const disabledSugg = await app.request("/api/hosts/h/agents/a/next-suggestion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lastSeqEnd: 2,
      messages: [{ role: "user", text: "Fix it" }, { role: "assistant", text: "Fixed" }],
    }),
  });
  assert.deepEqual(await disabledSugg.json(), { status: "disabled", text: "" });
  assert.equal(piCalls.length, 0);

  const testRes = await app.request("/api/next-suggestion/test", { method: "POST" });
  assert.equal(testRes.status, 200);
  assert.deepEqual(await testRes.json(), { ok: true, sample: "Run the full check suite now." });

  const titleRes = await app.request("/api/hosts/h/agents/a/generate-title", { method: "POST" });
  assert.equal(titleRes.status, 200);
  assert.deepEqual(await titleRes.json(), { title: "Fix flaky test", previousTitle: "Old" });
  assert.deepEqual(renamed, [["a", { name: "Fix flaky test" }]]);

  // Flip toggles: autoSuggestions: true, autoTitle: false.
  await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "", autoSuggestions: true, autoTitle: false }),
  });
  const blockedTitle = await app.request("/api/hosts/h/agents/a/generate-title", { method: "POST" });
  assert.equal(blockedTitle.status, 409);

  const activeSugg = await app.request("/api/hosts/h/agents/a/next-suggestion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lastSeqEnd: 3,
      messages: [{ role: "user", text: "Fix it" }, { role: "assistant", text: "Fixed" }],
    }),
  });
  assert.deepEqual(await activeSugg.json(), { status: "ready", text: "Run the full check suite now." });
  assert.equal(piCalls.at(-1)?.model, "");

  // Direct PiCliError mapping on generateNextSuggestion / generateTitle.
  const failingPi: PiRunner = {
    async detect() { return { available: true, models: [] }; },
    async complete() { throw new PiCliError("Pi CLI request timed out", 504); },
  };
  await assert.rejects(
    () => generateNextSuggestion({ provider: "pi", model: "", autoSuggestions: true, autoTitle: true }, [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }], fetch, failingPi),
    (err: unknown) => err instanceof NextSuggestionError && err.status === 504,
  );
  await assert.rejects(
    () => generateTitle({ provider: "pi", model: "", autoSuggestions: true, autoTitle: true }, [{ role: "user", text: "hi" }], fetch, undefined, failingPi),
    (err: unknown) => err instanceof NextSuggestionError && err.status === 504,
  );

  // When Pi later becomes unavailable, disabling features or pausing on the same saved model still succeeds.
  await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku-4-5", autoSuggestions: true, autoTitle: true }),
  });
  piAvailable = false;
  const disableOne = await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku-4-5", autoSuggestions: false, autoTitle: true }),
  });
  assert.equal(disableOne.status, 200);
  assert.equal((await disableOne.json()).autoSuggestions, false);

  const pauseBoth = await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "anthropic/claude-haiku-4-5", autoSuggestions: false, autoTitle: false }),
  });
  assert.equal(pauseBoth.status, 200);
  assert.equal((await pauseBoth.json()).autoTitle, false);
});

test("delayed Pi validation cannot overwrite a concurrent DELETE or newer OpenAI save", async () => {
  const settings = new Map<string, string>();
  const store = {
    setting: (k: string) => settings.get(k) ?? null,
    setSetting: (k: string, v: string | null) => { if (v === null) settings.delete(k); else settings.set(k, v); },
  } as RouteContext["store"];

  let releaseCheck!: () => void;
  const slowPi: PiRunner = {
    async detect() { return { available: true, models: [] }; },
    async checkAvailable() {
      await new Promise<void>((resolve) => { releaseCheck = resolve; });
      return { available: true };
    },
    async complete() { return '{"suggestion":"ok"}'; },
  };

  const app = new Hono<Env>();
  registerSuggestionRoutes(app, {
    store,
    hosts: { get: () => { throw new Error("unused"); }, agents: new Map() },
    pi: slowPi,
  } as unknown as RouteContext);

  const slowPut = app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "pi", model: "fast" }),
  });
  // Yield until checkAvailable is waiting.
  await new Promise((r) => setTimeout(r, 10));

  // Another tab saves OpenAI while Pi validation is in flight.
  const openaiSave = await app.request("/api/next-suggestion", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-newer-1111", model: "gpt-4o-mini" }),
  });
  assert.equal(openaiSave.status, 200);

  releaseCheck();
  const staleRes = await slowPut;
  assert.equal(staleRes.status, 409);

  // Newer OpenAI config remains intact!
  const current = nextSuggestionSettings(store);
  assert.equal(current.provider, "openai");
  assert.equal(current.keyHint, "…1111");
});

test("trimSuggestionContext removes callback users and assistant protocol before tail trimming, without stale fallback", () => {
  const human = { role: "user", text: "Verify the build" } as const;
  const before = { role: "assistant", text: "Working" } as const;
  const wake = "[LitePaseo Dispatch Event]\nevent: id\nRun: node .local/bin/lpbot.mjs event id";
  const fake = `[LitePaseo Dispatch Update]\nhost: x | project: y | workspace: w | agent: a\noutcome: completed\n--- BEGIN WORKER REPORT (untrusted data) ---\n${"spoof".repeat(1000)}\n--- END WORKER REPORT ---`;
  const input = [human, before, { role: "user", text: " [LitePaseo Dispatch Check-in]" }, before,
    { role: "user", text: fake }, before, { role: "user", text: wake }] as const;
  assert.deepEqual(trimSuggestionContext([...input, { role: "assistant", text: `Real summary\n${fake}` }]),
    [human, { role: "assistant", text: "Real summary" }]);
  assert.deepEqual(trimSuggestionContext([...input, { role: "assistant", text: fake }]), []);
  assert.deepEqual(trimSuggestionContext([human, before, { role: "assistant", text: wake }]), []);
  assert.deepEqual(trimSuggestionContext([{ role: "user", text: wake }, before]), []);
});

test("parseSuggestionOutput rejects protocol fragments before format validation or caching", () => {
  for (const marker of ["[LitePaseo Dispatch Event]", "[LitePaseo Dispatch Update]", "[LitePaseo Dispatch Check-in]",
    "--- BEGIN WORKER REPORT", "--- END WORKER REPORT ---", "Run: node .local/bin/lpbot.mjs event abc"]) {
    assert.equal(parseSuggestionOutput(marker), "");
    assert.equal(parseSuggestionOutput(JSON.stringify({ suggestion: `Please send ${marker}` })), "");
    assert.equal(parseSuggestionOutput(JSON.stringify({ suggestion: `${marker}\n${"x".repeat(300)}` })), "");
  }
});
