import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ZodError } from "zod";
import { AgentProviderSwitchError } from "@getpaseo/client/internal/daemon-client-core";
import { registerAgentRoutes } from "../src/server/agent-routes.ts";
import { Attachments } from "../src/server/attachments.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { messageImage } from "../src/server/message-images.ts";
import { modelSelection, searchModels } from "../src/web/model-selection.ts";
import type { App } from "../src/server/route-context.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "litepaseo-m2b-"));
  const store = new Store(dir), hosts = new Hosts(), attachments = new Attachments();
  const features = { providerSwitching: true, agentMessageQueue: true };
  const calls: any[][] = [], wakes: unknown[][] = [];
  let failure: Error | undefined;
  const driver = {
    getLastServerInfoMessage: () => ({ features }),
    switchAgentProvider: async (...args: any[]) => { calls.push(args); if (failure) throw failure; return { deliveryStatus: args[1].activeTurnBehavior === "queue" ? "queued" : undefined }; },
    setAgentModel: async (...args: unknown[]) => { calls.push(args); },
    setAgentMode: async (...args: unknown[]) => { calls.push(args); },
    setAgentThinkingOption: async (...args: unknown[]) => { calls.push(args); },
    setAgentFeature: async (...args: unknown[]) => { calls.push(args); },
    uploadFile: async (file: unknown) => { calls.push(["upload", file]); return { file: { type: "file", path: "/uploads/a.txt" } }; },
  };
  hosts.clients.set("h", { driver, directory: { facts: () => ({ provider: "other", availableModes: [], features: [] }) }, api: { providers: { snapshot: async () => ({ entries: [] }) } } } as never);
  hosts.wakeTimeline = (...args: unknown[]) => { wakes.push(args); };
  const app: App = new Hono();
  app.onError((error, c) => c.json({ error: error.message }, error instanceof ZodError ? 400 : 500));
  registerAgentRoutes(app, { store, hosts, attachments } as never);
  const request = (route: string, body?: unknown) => app.request("/api/hosts/h/agents/a/" + route, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { request, features, driver, calls, wakes, store, hosts, attachments, fail: (error: Error) => { failure = error; }, close: () => { attachments.close(); store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const input = () => ({ provider: "claude", model: "sonnet", text: "Continue", messageId: randomUUID() });

test("agent-routes switch-provider gates both feature and method; config exposes capability", async () => {
  const f = fixture();
  try {
    assert.equal((await (await f.request("config")).json()).canSwitchProvider, true);
    f.features.providerSwitching = false;
    assert.equal((await f.request("switch-provider", input())).status, 409);
    assert.equal((await (await f.request("config")).json()).canSwitchProvider, false);
    f.features.providerSwitching = true;
    f.driver.switchAgentProvider = undefined as never;
    assert.equal((await f.request("switch-provider", input())).status, 409);
    assert.equal(f.calls.length, 0);
  } finally { f.close(); }
});
test("agent-routes switch-provider validates input and accepts attachment-only text", async () => {
  const f = fixture();
  try {
    for (const patch of [{ text: " " }, { messageId: "bad" }, { activeTurnBehavior: "steer" }, { activeTurnBehavior: "interrupt" }, { attachmentIds: ["bad"] }, { provider: "" }])
      assert.equal((await f.request("switch-provider", { ...input(), ...patch })).status, 400, JSON.stringify(patch));
    assert.equal(f.calls.length, 0);
    const file = f.attachments.put("bearer", "h", "a", "a.txt", "text/plain", Buffer.from("hi"));
    assert.equal((await f.request("switch-provider", { ...input(), text: "", attachmentIds: [file.id] })).status, 200);
    assert.equal(f.calls[0][0], "upload");
    assert.equal(f.calls[1][1].attachments[0].path, "/uploads/a.txt");
  } finally { f.close(); }
});
test("agent-routes switch-provider forwards idle and queued options, wakes timeline", async () => {
  const f = fixture();
  try {
    for (const queued of [false, true]) {
      const body = { ...input(), modeId: "safe", thinkingOptionId: "high", ...(queued ? { activeTurnBehavior: "queue" } : {}) };
      const response = await f.request("switch-provider", body);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: queued ? "queued" : "switched", messageId: body.messageId, deliveryStatus: queued ? "queued" : null });
      assert.deepEqual(f.calls.at(-1), ["a", { ...body, images: [], attachments: [] }]);
    }
    assert.deepEqual(f.wakes, [["h", "a", true], ["h", "a", true]]);
  } finally { f.close(); }
});
test("attachments target provider uses existing owner/agent scope and persists switch images", async () => {
  const f = fixture();
  try {
    const png = Buffer.from([137,80,78,71,13,10,26,10]);
    const image = f.attachments.put("bearer", "h", "a", "a.png", "image/png", png);
    const body = { ...input(), text: "", attachmentIds: [image.id] };
    assert.equal((await f.request("switch-provider", { ...body, provider: "other" })).status, 400);
    assert.ok(f.attachments.get(image.id, "bearer", "h", "a"));
    for (const [owner, agent] of [["different", "a"], ["bearer", "b"], ["bearer", "__draft__"]]) {
      const wrong = f.attachments.put(owner, "h", agent, "a.png", "image/png", png);
      assert.equal((await f.request("switch-provider", { ...body, attachmentIds: [wrong.id] })).status, 400);
    }
    assert.equal((await f.request("switch-provider", body)).status, 200);
    assert.deepEqual(messageImage(f.store, "h", "a", body.messageId, 0), { data: png.toString("base64"), mimeType: "image/png" });
    assert.equal(f.calls[0][1].images.length, 1);
    assert.throws(() => f.attachments.get(image.id, "bearer", "h", "a"));
  } finally { f.close(); }
});
test("agent-routes switch-provider distinguishes provider rejection from uncertain transport and retains attachments", async () => {
  const f = fixture();
  try {
    const file = f.attachments.put("bearer", "h", "a", "a.txt", "text/plain", Buffer.from("hi"));
    for (const [error, status] of [[new AgentProviderSwitchError("secret token=password https://private.example"), 409], [new Error("secret token=password https://private.example"), 502]] as const) {
      f.fail(error);
      const response = await f.request("switch-provider", { ...input(), attachmentIds: [file.id] });
      assert.equal(response.status, status);
      const json = await response.json();
      assert.equal(json.delivery, status === 409 ? "not-sent" : undefined);
      assert.ok(!json.error.includes("secret"));
      assert.ok(f.attachments.get(file.id, "bearer", "h", "a"));
    }
    assert.equal(f.wakes.length, 0);
  } finally { f.close(); }
});
test("agent-routes config forwards expectedProvider for every slot without counting it as a change", async () => {
  const f = fixture();
  try {
    for (const body of [{ model: "m" }, { thinkingOptionId: "high" }, { modeId: "safe" }, { feature: { id: "fast", value: true } }]) {
      assert.equal((await f.request("config", { ...body, expectedProvider: "claude" })).status, 200);
      assert.deepEqual(f.calls.at(-1)?.at(-1), { expectedProvider: "claude" });
    }
    assert.equal((await f.request("config", { expectedProvider: "claude" })).status, 400);
    assert.equal((await f.request("config", { model: "m", modeId: "safe", expectedProvider: "claude" })).status, 400);
    assert.equal((await f.request("config", { model: "m" })).status, 200);
    assert.deepEqual(f.calls.at(-1), ["a", "m"]);
  } finally { f.close(); }
});
test("model-selection search reveals legacy and unshown models across providers in preference order", () => {
  const providers = [{ id: "claude", label: "Claude", shownModels: ["favorite"], models: [{ id: "extra", label: "Extra" }, { id: "old", label: "Old", legacy: true }, { id: "favorite", label: "Favorite" }] }, { id: "codex", label: "Codex", models: [{ id: "code", label: "Code" }] }];
  assert.deepEqual(modelSelection(providers[0].models, providers[0].shownModels).preferred.map(m => m.id), ["favorite"]);
  assert.deepEqual(searchModels(providers, "claude").map(r => r.model.id), ["favorite", "extra", "old"]);
  assert.deepEqual(searchModels(providers, " OLD ").map(r => r.model.id), ["old"]);
  assert.equal(searchModels(providers, "code")[0].provider.id, "codex");
  assert.equal(searchModels(providers, "missing").length, 0);
});
test("AgentControls snap-back guard retains optimistic state until matching acknowledgement and rejects stale request results", () => {
  const source = readFileSync(new URL("../src/web/AgentControls.vue", import.meta.url), "utf8");
  assert.match(source, /expectedProvider: props.agent.provider/);
  assert.match(source, /requestEpoch === epoch && generations.get\(slot\) === generation/);
  for (const slot of ["model", "thinking", "mode"]) assert.ok(source.includes(`!inFlight.has("${slot}") && next.${slot} === props.agent.`));
  assert.match(source, /props.agent.key, \(\) => props.agent.provider, \(\) => props.configRevision/);
});

test("agent-routes queued switch requires queue capability before preparing attachments", async () => {
  const f = fixture();
  try {
    f.features.agentMessageQueue = false;
    const file = f.attachments.put("bearer", "h", "a", "a.txt", "text/plain", Buffer.from("hi"));
    const response = await f.request("switch-provider", { ...input(), activeTurnBehavior: "queue", attachmentIds: [file.id] });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "This host does not support queueing provider switches while a turn is running.", delivery: "not-sent" });
    assert.equal(f.calls.length, 0);
    assert.ok(f.attachments.get(file.id, "bearer", "h", "a"));
  } finally { f.close(); }
});
