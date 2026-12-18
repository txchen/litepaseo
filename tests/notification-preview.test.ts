import test from "node:test";
import assert from "node:assert/strict";
import { notificationPreview } from "../src/server/notification-preview.ts";
const row = (type: string, text: string, at: number, extra?: { name?: string; clientMessageId?: string }) =>
  ({ timestamp: new Date(at).toISOString(), item: { type, text, ...extra } });
const reader = (entries: ReturnType<typeof row>[]) => ({ fetchAgentTimeline: async () => ({ entries }) });

test("preview chooses the latest assistant answer, skipping tools and reasoning", async () => {
  const driver = reader([
    row("user_message", "My initial prompt", 1000),
    row("assistant_message", "Working on it", 1100),
    row("reasoning", "private reasoning", 1200),
    row("assistant_message", "Fixed it.\n\nTests pass.", 1300),
    row("tool_call", "tool output", 1400),
  ]);
  assert.deepEqual(await notificationPreview(driver, "a", 1000, 1500), {
    preview: "Fixed it. Tests pass.", initiator: { kind: "user", messageId: undefined },
  });
});

test("preview never substitutes a prompt or an earlier turn; queued new turns are excluded", async () => {
  const entries = [row("assistant_message", "Old answer", 500), row("user_message", "New prompt", 1000)];
  assert.equal((await notificationPreview(reader(entries), "a", 1000, 1500)).preview, null);
  assert.equal((await notificationPreview(reader([entries[0]]), "a", 1000, 1500)).preview, null);
  entries.push(row("assistant_message", "Current answer", 1300), row("user_message", "Queued prompt", 1600), row("assistant_message", "Next answer", 1700));
  assert.equal((await notificationPreview(reader(entries), "a", 1000, 1500)).preview, "Current answer");
});

test("a queued prompt predating the turn supplies its initiator without hiding the new reply", async () => {
  const prompt = row("user_message", "Queued prompt", 900, { clientMessageId: "queued" });
  assert.deepEqual(await notificationPreview(reader([prompt, row("assistant_message", "New reply", 1200)]), "a", 1000), {
    preview: "New reply", initiator: { kind: "user", messageId: "queued" },
  });
});

test("a wake-up without a reply never previews an earlier answer, even without a start time", async () => {
  for (const name of ["agent_finished", "heartbeat", "agent_message", "provider_switch"]) {
    const trigger = name === "provider_switch" ? row(name, "", 900) : row("tool_call", "", 900, { name });
    const driver = reader([row("user_message", "Prompt", 500), row("assistant_message", "Old answer", 800), trigger]);
    assert.deepEqual(await notificationPreview(driver, "a"), {
      preview: null, initiator: { kind: "user", messageId: undefined },
    }, name);
  }
});

test("empty timelines fall back and long replies are bounded", async () => {
  assert.deepEqual(await notificationPreview(reader([]), "a"), { preview: null, initiator: null });
  assert.equal((await notificationPreview(reader([row("assistant_message", "x".repeat(1000), 1000)]), "a")).preview?.length, 240);
});

test("one bounded projected tail finds the original sender across lifecycle notifications and turn boundaries", async () => {
  const calls: unknown[] = [];
  const sender = { id: "outer", serverId: "remote" };
  const tool = (name: string, event?: "message" | "finished") => ({
    timestamp: new Date(700).toISOString(),
    item: { type: "tool_call", name, agentMessage: event && { event, sender, text: "private" } },
  });
  const driver = { async fetchAgentTimeline(id: string, options: unknown) {
    calls.push([id, options]);
    return { entries: [
      row("user_message", "Older prompt", 100), tool("agent_message", "message"), row("assistant_message", "Earlier reply", 800),
      tool("agent_message", "finished"), tool("agent_errored"), tool("agent_needs_permission"), tool("agent_closed"), tool("agent_finished"),
      row("assistant_message", "Final reply", 1200), row("user_message", "Next prompt", 1600),
    ] };
  } };
  assert.deepEqual(await notificationPreview(driver, "child", 1000, 1500), {
    preview: "Final reply", initiator: { kind: "agent", agentId: "outer", serverId: "remote" },
  });
  assert.deepEqual(calls, [["child", { direction: "tail", limit: 200, projection: "projected", wholeTurns: false }]]);
});
