import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import { isTimelineTurnTrigger } from "@getpaseo/protocol/timeline-turn";

export type TurnInitiator =
  | { kind: "agent"; agentId: string; serverId?: string }
  | { kind: "user"; messageId?: string };

interface TimelineReader {
  fetchAgentTimeline(agent: string, options: { direction: "tail"; limit: number; projection: "projected"; wholeTurns: false }): Promise<{
    entries: {
      timestamp: string;
      item: { type: string; text?: string; name?: string; agentMessage?: AgentMessage; clientMessageId?: string; messageId?: string };
    }[];
  }>;
}

const TAIL_LIMIT = 200;
const notifications = new Set(["agent_finished", "agent_errored", "agent_needs_permission", "agent_closed"]);

/** A wake-up can start a new turn, but the prompt that delegated the work may be much older. */
export async function notificationPreview(
  driver: TimelineReader,
  agent: string,
  startedAt?: number | null,
  endedAt?: number,
): Promise<{ preview: string | null; initiator: TurnInitiator | null }> {
  const { entries } = await driver.fetchAgentTimeline(agent, { direction: "tail", limit: TAIL_LIMIT, projection: "projected", wholeTurns: false });
  const start = Math.max(0, entries.length - TAIL_LIMIT);
  let preview: string | null = null;
  let currentTurn = true;
  for (let i = entries.length - 1; i >= start; i--) {
    const { timestamp, item } = entries[i];
    const at = Date.parse(timestamp);
    if (endedAt && at > endedAt) continue;
    if ((startedAt && at < startedAt) || isTimelineTurnTrigger(item)) currentTurn = false;
    if (item.type === "user_message") {
      return { preview, initiator: { kind: "user", messageId: item.clientMessageId ?? item.messageId } };
    }
    if (item.type === "tool_call") {
      const notification = item.name && notifications.has(item.name);
      if (!notification && item.agentMessage?.event === "message") {
        const { id, serverId } = item.agentMessage.sender;
        return { preview, initiator: { kind: "agent", agentId: id, serverId } };
      }
      if (item.agentMessage) currentTurn = false;
    }
    if (currentTurn && !preview && item.type === "assistant_message") {
      const text = item.text?.replace(/\s+/g, " ").trim();
      if (text) preview = text.slice(0, 240);
    }
  }
  return { preview, initiator: null };
}
