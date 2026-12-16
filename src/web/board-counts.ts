import { laneOf, type AgentSummary } from "../shared/wire.ts";

export function boardCounts(agents: Iterable<AgentSummary>, hostByServer?: ReadonlyMap<string, string>,
  lookup?: (key: string) => AgentSummary | undefined) {
  if (!lookup) {
    const byKey = new Map(Array.from(agents, a => [a.key, a]));
    agents = byKey.values();
    lookup = key => byKey.get(key);
  }
  const counts = { needs_input: 0, running: 0, review: 0 };
  for (const agent of agents) {
    if (agent.state === "unread" && agent.parentAgentId) {
      const host = agent.parentServerId ? hostByServer?.get(agent.parentServerId) : agent.hostId;
      const parent = host && lookup(host + ":" + agent.parentAgentId);
      if (parent && parent !== agent) continue;
    }
    const lane = laneOf(agent.state);
    if (lane !== "done") counts[lane]++;
  }
  return counts;
}
