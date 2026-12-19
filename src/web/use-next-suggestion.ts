import { computed, onScopeDispose, watch } from "vue";
import type { TimelineRow } from "../shared/wire.ts";
import { hasDispatchHeader } from "./dispatch-updates.ts";
import { RISKY_SUGGESTION, type ComposerSuggestion } from "./suggestions.ts";

type SuggestionMessage = { role: "user" | "assistant"; text: string };

export function useNextSuggestion({ agentKey, cache, getRows, isActivePane, request }: {
  agentKey: string;
  cache: Map<string, ComposerSuggestion>;
  getRows: () => TimelineRow[] | null;
  isActivePane: () => boolean;
  request: (lastSeqEnd: number, messages: SuggestionMessage[]) => Promise<{ status: string; text?: string }>;
}) {
  let disposed = false;
  let suggestionTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestionRequestedSeq = -1;

  const suggestionTarget = computed(() => {
    const rows = getRows();
    // A remounted view must verify its tail before displaying or discarding a cached reply.
    if (!rows) return undefined;
    const lastMsg = rows.findLast((r) => r.item.type === "assistant_message" || r.item.type === "user_message");
    if (!lastMsg || lastMsg.item.type !== "assistant_message" || !String(lastMsg.item.text ?? "").trim()) return null;
    if (rows.some((r) => r.seqStart > lastMsg.seqStart && r.item.type === "plugin" && r.item.pluginId === "next-input")) return null;
    const messages: SuggestionMessage[] = [];
    for (const { item } of rows) {
      if (item.type !== "user_message" && item.type !== "assistant_message") continue;
      const text = String(item.text ?? "");
      if (!text.trim()) continue;
      // Omit system-delivered dispatch callbacks so the model never mimics their headers as user replies,
      // while keeping the Bot's assistant summaries so suggestions still work after worker updates.
      if (item.type === "user_message" && hasDispatchHeader(text.trimStart())) continue;
      const role = item.type === "user_message" ? "user" : "assistant";
      if (role === "assistant" && messages.at(-1)?.role === "assistant") messages.pop();
      messages.push({ role, text });
    }
    const context = messages.slice(-12);
    if (!context.some((m) => m.role === "user")) return null;
    return { seqEnd: lastMsg.seqEnd, seqStart: lastMsg.seqStart, messages: context };
  });
  const suggestionSeqEnd = computed(() => suggestionTarget.value?.seqEnd);

  function scheduleSuggestion() {
    pauseSuggestion();
    const target = suggestionTarget.value;
    if (target === undefined) return;
    const cached = cache.get(agentKey);
    if (cached?.source === "native") {
      if (cached.seqEnd === target?.seqEnd) return;
      cache.delete(agentKey);
    }
    if (!target || !isActivePane() || target.seqEnd === suggestionRequestedSeq) return;
    const { seqEnd, seqStart, messages } = target;
    suggestionTimer = setTimeout(async () => {
      suggestionTimer = undefined;
      if (disposed || !isActivePane() || suggestionSeqEnd.value !== seqEnd) return;
      suggestionRequestedSeq = seqEnd;
      try {
        const res = await request(seqEnd, messages);
        if (disposed || suggestionSeqEnd.value !== seqEnd || res?.status !== "ready" || typeof res.text !== "string") return;
        const text = res.text.trim();
        if (text) cache.set(agentKey, { seqEnd, seqStart, text, risky: RISKY_SUGGESTION.test(text), source: "native" });
      } catch {
        // Suggestions are optional; don't interrupt composing or retry on every timeline update.
      }
    }, 600);
  }
  watch(suggestionTarget, scheduleSuggestion, { immediate: true });

  function pauseSuggestion() {
    clearTimeout(suggestionTimer);
    suggestionTimer = undefined;
  }
  onScopeDispose(() => {
    disposed = true;
    pauseSuggestion();
  });
  return { suggestionSeqEnd, scheduleSuggestion, pauseSuggestion };
}
