import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { hostRouteFixture } from "./host-route-fixture.ts";

test("branch suggestions and creating checkout-branch and checkout-pr sessions", async (t) => {
  const calls: { method: string; args: unknown }[] = [];
  const { app, host, headers } = hostRouteFixture(t, {
    getBranchSuggestions: async (opts: unknown) => {
      calls.push({ method: "getBranchSuggestions", args: opts });
      return { branches: ["main", "feat/worktree"], error: null };
    },
  }, {
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "claude",
            enabled: true,
            status: "ready",
            models: [{ id: "claude-opus-4", label: "Opus 4", isDefault: true, isSelectable: true }],
          },
        ],
      }),
    },
    agents: {
      create: async (opts: unknown) => {
        calls.push({ method: "agents.create", args: opts });
        return { id: "agent-wt-1" };
      },
    },
  });
  const brRes = await app.request(`/api/hosts/${host.id}/branches?cwd=/home/dev/repo`, { headers });
  assert.equal(brRes.status, 200);
  assert.deepEqual(await brRes.json(), { branches: ["main", "feat/worktree"] });

  const wtBranch = await app.request(`/api/hosts/${host.id}/agents`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      idempotencyKey: randomUUID(),
      cwd: "/home/dev/repo",
      provider: "claude",
      model: "claude-opus-4",
      prompt: "Review branch",
      worktree: { mode: "checkout-branch", branch: "feat/worktree" },
    }),
  });
  assert.equal(wtBranch.status, 201);
  assert.deepEqual((calls.at(-1)?.args as any)?.worktree, { mode: "checkout-branch", branch: "feat/worktree" });

  const wtPr = await app.request(`/api/hosts/${host.id}/agents`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      idempotencyKey: randomUUID(),
      cwd: "/home/dev/repo",
      provider: "claude",
      model: "claude-opus-4",
      prompt: "Review PR",
      worktree: { mode: "checkout-pr", prNumber: 123 },
    }),
  });
  assert.equal(wtPr.status, 201);
  assert.deepEqual((calls.at(-1)?.args as any)?.worktree, { mode: "checkout-pr", prNumber: 123 });
});

test("importable sessions return provider errors and import by provider handle", async (t) => {
  const calls: { method: string; args: unknown }[] = [];
  const { app, host, headers } = hostRouteFixture(t, {
    fetchRecentProviderSessions: async (opts: unknown) => {
      calls.push({ method: "fetchRecentProviderSessions", args: opts });
      return {
        entries: [
          {
            providerId: "claude",
            providerLabel: "Claude Code",
            providerHandleId: "sess-1",
            cwd: "/home/dev/repo",
            title: "Refactor parser",
            firstPromptPreview: "Refactor parser",
            lastPromptPreview: "Looks good",
            lastActivityAt: "2026-11-24T10:00:00Z",
          },
        ],
        filteredAlreadyImportedCount: 2,
        providerErrors: [{ provider: "codex", message: "timed out" }],
      };
    },
    importAgent: async (input: unknown) => {
      calls.push({ method: "importAgent", args: input });
      return { id: "agent-imported-1" };
    },
  });
  const impList = await app.request(`/api/hosts/${host.id}/importable-sessions?q=parser&limit=25`, { headers });
  assert.equal(impList.status, 200);
  const impJson = (await impList.json()) as any;
  assert.equal(impJson.entries.length, 1);
  assert.equal(impJson.entries[0].providerHandleId, "sess-1");
  assert.equal(impJson.providerErrors[0].provider, "codex");

  const impDo = await app.request(`/api/hosts/${host.id}/import-session`, {
    method: "POST",
    headers,
    body: JSON.stringify({ providerId: "claude", providerHandleId: "sess-1", cwd: "/home/dev/repo" }),
  });
  assert.equal(impDo.status, 201);
  assert.equal(((await impDo.json()) as any).key, `${host.id}:agent-imported-1`);
});

test("import session forwards newWorkspace only when opted in", async (t) => {
  const calls: unknown[] = [];
  const f = hostRouteFixture(t, {
    importAgent: async (input: unknown) => { calls.push(input); return { id: "a" }; },
  });
  for (const newWorkspace of [true, false, undefined]) {
    assert.equal((await f.request("/import-session", { providerId: "claude", providerHandleId: "session", newWorkspace })).status, 201);
    assert.deepEqual(calls.at(-1), { providerId: "claude", providerHandleId: "session", ...(newWorkspace ? { newWorkspace: true } : {}) });
  }
});

test("fork context round-trips as a text attachment on the new agent", async (t) => {
  let createdBody: any = null;
  const { app, host, headers } = hostRouteFixture(t, {
    buildAgentForkContext: async () => ({
      attachment: {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Forked history",
        text: "User: hello\nAssistant: world",
      },
      itemCount: 2,
    }),
  }, {
    agents: {
      create: async (payload: any) => {
        createdBody = payload;
        return { id: "new-agent" };
      },
    },
  });
  const forkRes = await app.request(`/api/hosts/${host.id}/agents/a1/fork-context`, { method: "POST", headers });
  assert.equal(forkRes.status, 200);
  const forkData = await forkRes.json();
  const createRes = await app.request(`/api/hosts/${host.id}/agents`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      cwd: "/repo",
      provider: "codex",
      model: "gpt-5",
      prompt: "Continue",
      attachments: [forkData.attachment],
    }),
  });
  assert.equal(createRes.status, 201);
  assert.equal(createdBody.attachments[0].type, "text");
  assert.equal(createdBody.attachments[0].contextKind, "chat_history");
});

test("oversized JSON session requests return 413", async (t) => {
  const { app, host, headers } = hostRouteFixture(t, {});
  const bigBody = JSON.stringify({ text: "x".repeat(1_200_000) });
  const limitRes = await app.request(`/api/hosts/${host.id}/agents`, { method: "POST", headers, body: bigBody });
  assert.equal(limitRes.status, 413);
});
