import test from "node:test";
import assert from "node:assert/strict";
import {
  NextSuggestionCache,
  clearNextSuggestion,
  generateNextSuggestion,
  nextSuggestionSettings,
  parseSuggestionOutput,
  saveNextSuggestion,
  trimSuggestionContext,
} from "../src/server/next-suggestion.ts";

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
