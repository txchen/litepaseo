import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { Hono } from "hono";
import { parseTitleOutput, saveNextSuggestion } from "../src/server/next-suggestion.ts";
import { registerSuggestionRoutes } from "../src/server/suggestion-routes.ts";
import type { Env, RouteContext } from "../src/server/route-context.ts";
import { toolDisplay } from "../src/web/timeline-display.ts";
import { clipPreview } from "../src/web/row-hover-preview.ts";

test("plain and JSON titles are single-line, unquoted and bounded", () => {
  assert.equal(parseTitleOutput('  ## “**修复\n测试**” '), "修复 测试");
  assert.equal(parseTitleOutput('```json\n{"title":"Fix `build`"}\n```'), "Fix build");
  assert.equal(parseTitleOutput('{"other":123}'), "");
  assert.equal(parseTitleOutput("[Backend] Fix auth"), "[Backend] Fix auth");
  assert.equal(parseTitleOutput("Fix\u0000 \x1b[31mauth\x1b[0m\u009f"), "Fix auth");
  assert.equal(parseTitleOutput('Here is your title: {"title":"Fix auth"} Done.'), "Fix auth");
  assert.equal(parseTitleOutput('```my_lang-2\n"Fix\\nauth"\n```'), "Fix auth");
  assert.equal(parseTitleOutput("🌱".repeat(100)), "🌱".repeat(80));
});

test("generate-title validates settings and context, retries legacy token field and renames once", async () => {
  const app = new Hono<Env>();
  const settings = new Map<string, string | null>();
  const store = { setting: k => settings.get(k) ?? null, setSetting: (k, v) => { settings.set(k, v); } } as RouteContext["store"];
  const entries: { item: { type: string; text?: unknown } }[] = [{ item: { type: "reasoning", text: "private" } }];
  const updates: unknown[] = [];
  const driver = {
    async fetchAgentTimeline(id: string, options: unknown) {
      assert.equal(id, "a");
      assert.deepEqual(options, { direction: "tail", limit: 200, projection: "projected", wholeTurns: false });
      return { entries };
    },
    async updateAgent(...args: unknown[]) { updates.push(args); },
  };
  let calls = 0;
  registerSuggestionRoutes(app, {
    store, hosts: { get: () => ({ driver }), findAgent: (key: string) => key === "h:a" ? { title: "Old" } : undefined },
    fetch: async (url: string, init: { body: string }) => {
      assert.equal(url, "https://example.test/v1/chat/completions");
      const body = JSON.parse(init.body);
      assert.equal(body.tools, undefined);
      const messages = JSON.parse(body.messages[1].content).conversation;
      assert.equal(messages.length, 1);
      assert.equal(messages[0].role, "user");
      assert.equal(messages[0].text.length, 4000);
      if (++calls === 1) {
        assert.ok(body.max_completion_tokens);
        return new Response("unsupported max_completion_tokens", { status: 400 });
      }
      assert.ok(body.max_tokens);
      return Response.json({ choices: [{ message: { content: "**New**" } }] });
    },
  } as unknown as RouteContext);
  const post = () => app.request("/api/hosts/h/agents/a/generate-title", { method: "POST" });
  assert.equal((await post()).status, 409);
  saveNextSuggestion(store, { baseUrl: "https://example.test/v1", model: "mock", apiKey: "test-key" });
  assert.equal((await post()).status, 400);
  assert.equal(calls, 0);
  entries.push({ item: { type: "user_message", text: "x".repeat(6000) } });
  entries.push(...Array(70).fill({ item: { type: "tool_call" } }), { item: { type: "assistant_message", text: 3 } });
  assert.deepEqual(await (await post()).json(), { title: "New", previousTitle: "Old" });
  assert.deepEqual(updates, [["a", { name: "New" }]]);
  assert.equal(calls, 2);
});

test("nonzero numeric exit codes supplement existing meta", () => {
  const meta = (detail: Record<string, unknown>) => toolDisplay({ detail: { type: "shell", ...detail } }).meta;
  assert.equal(meta({ exitCode: 1 }), "exit 1");
  assert.equal(meta({ exit_code: -2 }), "exit -2");
  assert.equal(meta({ exitCode: 0 }), "");
  assert.equal(meta({ exit_code: "1" }), "");
  assert.equal(meta({ type: "write", content: "hello", exitCode: 3 }), "1 line · exit 3");
});

test("hover clipping limits text and preserves diff colors", () => {
  assert.equal(clipPreview("a".repeat(1400)).truncated, false);
  assert.equal(clipPreview("a".repeat(1401)).lines[0].text.length, 1400);
  assert.deepEqual(clipPreview("a".repeat(1399) + "\nb"), { lines: [{ text: "a".repeat(1399) }], truncated: true });
  const diff = Array(15).fill({ text: "+new", kind: "add" });
  assert.deepEqual(clipPreview(diff), { lines: diff.slice(0, 14), truncated: true });
  assert.equal(clipPreview(diff.map(l => l.text).join("\n")).lines.length, 14);
});

test("title route returns 404 for unknown hosts, redacts upstream errors and skips disconnected renames", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-title-"));
  const store = new Store(directory);
  try {
    saveNextSuggestion(store, { apiKey: "secret-test-key" });
    const hosts = new Hosts();
    let updates = 0;
    hosts.clients.set("h", { driver: {
      fetchAgentTimeline: async () => ({ entries: [{ item: { type: "assistant_message", text: "Hello" } }] }),
      updateAgent: async () => { updates++; },
    } } as never);
    const controller = new AbortController();
    let calls = 0;
    let upstream: AbortSignal | null | undefined;
    const app = createApp(store, hosts, "test-token", directory, { fetch: async (_, init) => {
      if (++calls === 1) return Response.json({ error: { message: "Invalid secret-test-key" } }, { status: 401 });
      upstream = init?.signal;
      controller.abort();
      return Response.json({ choices: [{ message: { content: "Too late" } }] });
    } });
    const post = (host: string) => app.request(`/api/hosts/${host}/agents/a/generate-title`, {
      method: "POST", headers: { authorization: "Bearer test-token" }, signal: controller.signal,
    });
    assert.equal((await post("missing")).status, 404);
    const failure = await post("h");
    assert.equal(failure.status, 502);
    assert.deepEqual(await failure.json(), { error: "AI service failed: Invalid [redacted]" });
    assert.equal((await post("h")).status, 499);
    assert.equal(upstream?.aborted, true);
    assert.equal(updates, 0);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
