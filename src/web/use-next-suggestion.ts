import { computed, onScopeDispose, ref, watch } from "vue";
import type { TimelineRow } from "../shared/wire.ts";

type SuggestionMessage = { role: "user" | "assistant"; text: string };
const RISKY_SUGGESTION = /[`$|<>]|(^|\s)[.~]?\/[\w.-]|https?:|www\.|\b(rm|sudo|delete|drop|remove|reset|force|push|deploy|publish|release|merge|token|password|passwd|secret|credential|api[ _-]?key|ssh)\b|删除|推送|部署|发布|密码|密钥|令牌/i;

export function useNextSuggestion({ getRows, isActivePane, request, offer }: {
  getRows: () => TimelineRow[] | null;
  isActivePane: () => boolean;
  request: (lastSeqEnd: number, messages: SuggestionMessage[]) => Promise<{ status: string; text?: string }>;
  offer: (seqStart: number, text: string) => void;
}) {
  let disposed = false;
  const nativeSuggestion = ref<{ seqEnd: number; status: "loading" | "ready"; text: string } | null>(null);
  const nativeSuggestionRisky = computed(() => !!nativeSuggestion.value?.text && RISKY_SUGGESTION.test(nativeSuggestion.value.text));
  let suggestionTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestionRequestedSeq = -1;

  const suggestionTarget = computed(() => {
    const rows = getRows();
    if (!rows?.length) return null;
    // Skip if the legacy next-input daemon plugin already appended a suggestion row at the tail.
    const tail = rows.slice(-3);
    if (tail.some((r) => r.item.type === "plugin" && r.item.pluginId === "next-input")) return null;
    const lastMsg = [...rows].reverse().find((r) => r.item.type === "assistant_message" || r.item.type === "user_message");
    if (!lastMsg || lastMsg.item.type !== "assistant_message" || !String(lastMsg.item.text ?? "").trim()) return null;
    const messages: SuggestionMessage[] = [];
    for (const r of rows) {
      if (r.item.type === "user_message" && String(r.item.text ?? "").trim()) messages.push({ role: "user", text: String(r.item.text) });
      else if (r.item.type === "assistant_message" && String(r.item.text ?? "").trim()) messages.push({ role: "assistant", text: String(r.item.text) });
    }
    if (!messages.some((m) => m.role === "user")) return null;
    return { seqEnd: lastMsg.seqEnd, seqStart: lastMsg.seqStart, messages: messages.slice(-12) };
  });

  function scheduleSuggestion() {
    pauseSuggestion();
    const target = suggestionTarget.value;
    if (!target) {
      nativeSuggestion.value = null;
      return;
    }
    if (!isActivePane() || target.seqEnd === suggestionRequestedSeq) return;
    nativeSuggestion.value = null;
    const seqEnd = target.seqEnd;
    const seqStart = target.seqStart;
    const messages = target.messages;
    suggestionTimer = setTimeout(async () => {
      suggestionTimer = undefined;
      if (disposed || !isActivePane() || suggestionTarget.value?.seqEnd !== seqEnd) return;
      suggestionRequestedSeq = seqEnd;
      nativeSuggestion.value = { seqEnd, status: "loading", text: "" };
      try {
        const res = await request(seqEnd, messages);
        if (disposed || suggestionTarget.value?.seqEnd !== seqEnd) return;
        if (res?.status === "ready" && typeof res.text === "string" && res.text.trim()) {
          nativeSuggestion.value = { seqEnd, status: "ready", text: res.text.trim() };
          offer(seqStart, res.text.trim());
        } else {
          nativeSuggestion.value = null;
        }
      } catch {
        if (!disposed && nativeSuggestion.value?.seqEnd === seqEnd) nativeSuggestion.value = null;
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
  return { nativeSuggestion, nativeSuggestionRisky, scheduleSuggestion, pauseSuggestion };
}
