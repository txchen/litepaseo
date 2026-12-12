import { confirmAction } from "./confirm.ts";
import { openStream } from "./event-stream.ts";
import { computed, nextTick, onUnmounted, provide, reactive, ref, watch, type Ref } from "vue";
import type { AgentSummary, PendingProviderSwitch, MessageDeliveryMode, Permission, ServerQueuedMessage as QueuedMessage } from "../shared/wire.ts";
import { AttachmentStore, type LocalAttachment } from "./attachment-store.ts";
import { ComposerStore } from "./composer-store.ts";
import { OptimisticStore } from "./optimistic-messages.ts";
import { prefs } from "./preferences.ts";
import { newId } from "./id.ts";
import { localStorageOrNull, safeSetItem } from "./safe-storage.ts";
import { SUGGESTIONS } from "./suggestions.ts";
import { agentPath as path, type Api } from "./use-api.ts";

export interface PastedBlock {
  id: number;
  text: string;
  lines: number;
  expanded: boolean;
}

/** No turn in flight: the moment a queued message may go. */
function turnIdle(a: AgentSummary) {
  return a.turnActive === false || (a.turnActive === undefined && a.status !== "running" && a.status !== "initializing");
}

/**
 * Writing to the open agent: per-agent drafts and staged attachments, sending (now, steered,
 * interrupting or queued), the delivery check for messages whose outcome is unknown, the send
 * queue, next-input suggestions and short composer notices. It lives as long as the app, so
 * drafts, uploads and queues survive switching pages; ComposerDock renders it.
 */
export function useComposer({ active, selectedKey, authenticated, api, action, busy, showLatest, baselineSeqEnd }: {
  active: Readonly<Ref<AgentSummary | null>>;
  selectedKey: Readonly<Ref<string | null>>;
  authenticated: Readonly<Ref<boolean>>;
  api: Api;
  action: (fn: () => Promise<void>) => Promise<void>;
  busy: Readonly<Ref<boolean>>;
  /** Scrolls the open conversation to its newest message. */
  showLatest: () => void;
  /** Highest known timeline seqEnd of the open conversation, used for fallback deduplication. */
  baselineSeqEnd?: () => number;
}) {
  const providerSwitches = reactive(new Map<string, PendingProviderSwitch>());
  const configRevision = ref(0);
  const pendingProviderSwitch = computed(() => active.value ? providerSwitches.get(active.value.key) ?? null : null);
  function setProviderSwitch(draft: PendingProviderSwitch | null) {
    const a = active.value;
    if (!a) return;
    if (draft) providerSwitches.set(a.key, draft);
    else providerSwitches.delete(a.key);
  }
  watch(() => [active.value?.key, active.value?.provider], () => {
    const a = active.value;
    if (a && providerSwitches.get(a.key)?.provider.id === a.provider) providerSwitches.delete(a.key);
  });
  const drafts = new ComposerStore(() => localStorage);
  const attachments = new AttachmentStore();
  const optimistic = new OptimisticStore();
  const pastedByAgent = reactive(new Map<string, PastedBlock[]>());
  let pasteSeq = 0;
  /** The composer textarea (ComposerDock binds it). */
  const element = ref<HTMLTextAreaElement | null>(null);
  function autosize() {
    const el = element.value;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4)) + "px";
  }

  // ---- Send queue: messages waiting for the turn to end -----------------------------------------
  const queued = ref<QueuedMessage[]>([]);
  const queueAttempts = new Map<string, string>();
  const editingQueued = ref<string | null>(null), queuedText = ref("");
  let queueRead = 0;
  let queueSynced = false;
  async function refreshQueue() {
    const a = active.value;
    const read = ++queueRead;
    if (!a || !authenticated.value) { queued.value = []; queueSynced = true; return; }
    try {
      const result = await api(path(a) + "/queue");
      if (read === queueRead && active.value?.key === a.key) {
        queued.value = Array.isArray(result) ? result : [];
        queueSynced = true;
      }
    } catch {
      if (read === queueRead && active.value?.key === a.key) queueSynced = false;
    }
  }
  /** Every agent's queue size, for the sidebar; fed by the shared directory SSE stream (no extra SSE). */
  const queueSummary = ref<Record<string, { count: number; paused: boolean }>>({});
  let queueVersion = -1;
  const activeQueueKey = (a: AgentSummary) => (a.workspaceId ? `${a.hostId}:${a.workspaceId}` : a.key);
  const hasQueuedFor = (summary: Record<string, { count: number; paused: boolean }>, a: AgentSummary) =>
    !!(summary[activeQueueKey(a)]?.count || summary[a.key]?.count);
  function resetQueueSync() {
    queueVersion = -1;
  }
  function applyQueueSummary(summary: Record<string, { count: number; paused: boolean }>, version: number) {
    queueSummary.value = summary;
    const authoritative = queueVersion < 0;
    if (!authoritative && version === queueVersion) return;
    queueVersion = version;
    const a = active.value;
    if (!a || !authenticated.value) return;
    // Summaries cover watched native queues only; an absent count is not proof of an empty queue.
    queueSynced = false;
    void refreshQueue();
  }
  watch(authenticated, (signedIn) => {
    if (!signedIn) {
      queueSummary.value = {};
      queueVersion = -1;
      queued.value = [];
      queueSynced = false;
      queueRead++;
    }
  });
  watch([() => active.value?.key ?? null, authenticated], (_value, _old, onCleanup) => {
    const agent = active.value;
    if (agent && authenticated.value) {
      const stream = openStream({
        url: () => "/api" + path(agent) + "/queue/stream",
        onMessage: data => {
          if (active.value?.key !== agent.key || !Array.isArray(data)) return;
          queueRead++;
          queued.value = data;
          queueSynced = true;
        },
      });
      onCleanup(() => stream.close());
    }
    queueRead++; queued.value = [];
    const a = active.value;
    if (!a || !authenticated.value) {
      queueSynced = false;
      return;
    }
    queueSynced = false;
    void refreshQueue();
  });
  async function controlQueue(m: QueuedMessage, command: string) {
    const a = active.value; if (!a) return;
    await action(async () => { await api(path(a) + '/queue/' + encodeURIComponent(m.id) + '/control', 'POST', { action: command }); await refreshQueue(); });
  }
  async function removeQueued(m: QueuedMessage) {
    const a = active.value;
    if (!a) return;
    await action(async () => { await api(path(a) + "/queue/" + encodeURIComponent(m.id), "DELETE"); await refreshQueue(); });
  }
  async function beginEditQueued(m: QueuedMessage) {
    if (m.source !== "host") { editingQueued.value = m.id; queuedText.value = m.text; return; }
    const a = active.value;
    if (!a) return;
    const generation = drafts.generation;
    if ((m.attachmentNames.length || m.providerSwitch) && !(await confirmAction({
      title: "Withdraw queued message to edit?",
      message: "Editing withdraws this message from the host queue. Attachments and provider switch settings will need to be re-added before sending.",
      confirmLabel: "Withdraw and edit",
    }))) return;
    if (drafts.generation !== generation) return;
    await action(async () => {
      const result = await api(path(a) + "/queue/" + encodeURIComponent(m.id), "DELETE");
      if (drafts.generation !== generation) return;
      const text = result.item?.text ?? m.text;
      // Preserve even text typed during the withdrawal request, and never write into another agent.
      const existing = drafts.state(a.key).text;
      drafts.setText(a.key, existing ? existing + "\n\n" + text : text);
      if (active.value?.key !== a.key) return;
      showNotice([existing ? "Queued text appended; your existing draft was kept." : "Queued message moved to the composer.",
        m.providerSwitch ? `Select the provider switch to ${m.providerSwitch.provider} again before sending.` : "",
        m.attachmentNames.length ? "Reattach files before sending." : ""].filter(Boolean).join(" "));
      await refreshQueue();
      void nextTick(() => {
        if (drafts.generation !== generation || active.value?.key !== a.key) return;
        autosize(); element.value?.focus();
      });
    });
  }
  async function editQueued(m: QueuedMessage) {
    const a = active.value;
    if (!a) return;
    const text = queuedText.value;
    await action(async () => { await api(path(a) + "/queue/" + encodeURIComponent(m.id), "PATCH", { text }); editingQueued.value = null; await refreshQueue(); });
  }
  async function interruptWith(m: QueuedMessage) {
    const a = active.value;
    if (!a || busy.value || uncertain.value) return;
    await action(async () => {
      const native = m.source === "host";
      try {
        // The daemon acknowledges dispatch, not receipt. Outlast the SDK's 150s deadline.
        await api(path(a) + "/queue/" + encodeURIComponent(m.id) + "/send", "POST",
          native ? { behavior: deliveryModes.value.includes("steer") ? "steer" : "interrupt" } : undefined,
          native ? 165_000 : undefined);
      } finally {
        if (active.value?.key === a.key) await refreshQueue();
      }
    });
  }

  // ---- Voice input and notices --------------------------------------------------------------------
  /** Voice input shows only once a transcription service is set up in Settings. */
  const dictationReady = ref(false);
  async function loadDictation() {
    try { dictationReady.value = !!(await api("/dictation")).configured; } catch { /* keep the last answer */ }
  }
  /** Short-lived composer messages (dictation, model switches): cleared after a while or on dismiss. */
  const notice = ref("");
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  function showNotice(text: string) {
    notice.value = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.value = ""), 8000);
  }

  // ---- The draft ----------------------------------------------------------------------------------
  const selectedAttachments = computed(() => selectedKey.value ? attachments.get(selectedKey.value) : []);
  const pastedBlocks = computed(() => (selectedKey.value ? pastedByAgent.get(selectedKey.value) ?? [] : []));
  function addPastedBlock(text: string, lines: number) {
    const key = selectedKey.value;
    if (!key) return;
    const list = pastedByAgent.get(key) ?? [];
    pastedByAgent.set(key, [...list, { id: ++pasteSeq, text, lines, expanded: false }]);
  }
  function removePastedBlock(id: number) {
    const key = selectedKey.value;
    if (!key) return;
    const next = (pastedByAgent.get(key) ?? []).filter((b) => b.id !== id);
    if (next.length) pastedByAgent.set(key, next);
    else pastedByAgent.delete(key);
  }
  function clearPastedBlocks() {
    if (selectedKey.value) pastedByAgent.delete(selectedKey.value);
  }
  const prompt = computed({
    get: () => selectedKey.value ? drafts.state(selectedKey.value).text : "",
    set: (text: string) => { if (selectedKey.value) drafts.setText(selectedKey.value, text); },
  });
  const composerHasContent = computed(() => !!prompt.value.trim() || selectedAttachments.value.length > 0);
  const attachmentIncompatibility = ref("");
  const attachmentsReady = computed(() => !attachmentIncompatibility.value && selectedAttachments.value.every(e => !!e.id && !e.uploading && !e.error));
  const uncertain = computed(() => selectedKey.value ? drafts.unresolved(selectedKey.value)[0] ?? null : null);
  const savedDrafts = computed(() => selectedKey.value
    ? drafts.saved(selectedKey.value).filter(d => d.text !== prompt.value) : []);
  function restoreDraft(slot: string) {
    if (selectedKey.value) drafts.restore(selectedKey.value, slot);
  }

  // ---- Delivery check: messages whose outcome is unknown ------------------------------------------
  const checkingDelivery = ref(false), deliveryNotice = ref("");
  async function checkDelivery() {
    const agent = active.value;
    if (!agent || busy.value || checkingDelivery.value || document.hidden) return;
    const pending = drafts.unresolved(agent.key);
    if (!pending.length) return;
    const generation = drafts.generation;
    checkingDelivery.value = true;
    try {
      const result = await api(path(agent) + "/messages/status", "POST", { messageIds: pending.slice(0, 20).map(p => p.messageId) });
      if (generation !== drafts.generation) return;
      for (const id of result.confirmed ?? []) {
        const message = pending.find(p => p.messageId === id);
        if (message) { attachments.consume(agent.key, message.attachmentIds ?? []); drafts.confirm(agent.key, id); }
      }
      if (active.value?.key === agent.key) deliveryNotice.value = result.confirmed?.length ? "Delivery confirmed from conversation history." : "Not confirmed yet. No message has been resent.";
    } catch {
      if (active.value?.key === agent.key) deliveryNotice.value = "Unable to check delivery. Your message remains saved.";
    } finally { checkingDelivery.value = false; }
  }
  // Only arm the 15 s delivery poll while an unresolved message actually exists and the tab is visible.
  let deliveryTimer: ReturnType<typeof setTimeout> | undefined;
  function syncDeliveryTimer() {
    clearTimeout(deliveryTimer);
    deliveryTimer = undefined;
    if (!uncertain.value || document.hidden || !authenticated.value) return;
    deliveryTimer = setTimeout(async () => {
      deliveryTimer = undefined;
      await checkDelivery();
      syncDeliveryTimer();
    }, 15_000);
  }
  function onComposerVisibility() {
    if (document.hidden) {
      clearTimeout(deliveryTimer);
      deliveryTimer = undefined;
    } else {
      if (uncertain.value) void checkDelivery().finally(syncDeliveryTimer);
      const a = active.value;
      if (a && authenticated.value && (queued.value.length > 0 || queueSummary.value[activeQueueKey(a)]?.count || queueSummary.value[a.key]?.count)) {
        void refreshQueue();
      }
    }
  }
  document.addEventListener("visibilitychange", onComposerVisibility);
  watch([selectedKey, busy], () => {
    deliveryNotice.value = "";
    if (uncertain.value) void checkDelivery().finally(syncDeliveryTimer);
    else syncDeliveryTimer();
  }, { immediate: true });
  watch([uncertain, authenticated], () => {
    if (uncertain.value && !checkingDelivery.value) void checkDelivery().finally(syncDeliveryTimer);
    else syncDeliveryTimer();
  });
  function acknowledgeMessage() {
    if (selectedKey.value && uncertain.value) drafts.resolve(selectedKey.value, uncertain.value.messageId);
  }
  function onStorage(event: StorageEvent) {
    if (!event.storageArea || event.storageArea !== localStorageOrNull()) return;
    if (event.key === "litepaseo-composer-signout") {
      drafts.clear();
      attachments.clear();
      optimistic.clearAll();
      pastedByAgent.clear();
      providerSwitches.clear();
      suggestions.clear();
    } else drafts.onStorage(event.key, event.newValue); // O(1); ignores unrelated keys such as theme
  }
  window.addEventListener("storage", onStorage);

  // ---- Delivery mode ------------------------------------------------------------------------------
  const behavior = ref<MessageDeliveryMode>("steer");
  const running = computed(() => active.value?.status === "running");
  const deliveryModes = computed<MessageDeliveryMode[]>(() => active.value?.deliveryModes ?? ["queue", "interrupt"]);
  const deliveryMode = computed(() => deliveryModes.value.includes(behavior.value) ? behavior.value : "queue");
  watch([() => active.value?.key, () => deliveryModes.value.includes("steer"), () => prefs.defaultDeliveryMode], ([, canSteer, pref]) => {
    if (pref === "interrupt") behavior.value = "interrupt";
    else if (pref === "queue") behavior.value = "queue";
    else behavior.value = canSteer ? "steer" : "queue";
  }, { immediate: true });

  // ---- Next-input suggestions ---------------------------------------------------------------------
  // Rows ask through these; each conversation's newest ready one is its Tab completion, kept
  // while the conversation is cached out of view.
  const suggestions = reactive(new Map<string, { seqStart: number; text: string }>());
  function offerSuggestion(key: string, seqStart: number, text: string) {
    const current = suggestions.get(key);
    if (!current || seqStart >= current.seqStart) suggestions.set(key, { seqStart, text });
  }
  provide(SUGGESTIONS, {
    predict: (token) => {
      const a = active.value;
      if (!a) return Promise.resolve({ status: "expired", text: "" });
      return api(path(a) + "/suggestion", "POST", { token }, 65_000);
    },
    use: (text) => {
      prompt.value = text;
      void nextTick(() => {
        autosize();
        element.value?.focus();
      });
    },
    send: (text) => void sendText(text),
    offer: (seqStart, text) => {
      if (active.value) offerSuggestion(active.value.key, seqStart, text);
    },
  });
  const composerSuggestion = computed(() => {
    const offered = active.value && suggestions.get(active.value.key);
    return offered && !prompt.value ? offered.text : "";
  });

  // ---- Sending ------------------------------------------------------------------------------------
  async function send(overrideText?: string, restoreText?: string) {
    await sendText(overrideText ?? prompt.value, true, restoreText);
  }
  async function sendText(text: string, fromComposer = false, restoreText?: string) {
    const a = active.value;
    if (!a || (!text.trim() && (!fromComposer || !selectedAttachments.value.length)) || uncertain.value || busy.value || (fromComposer && !attachmentsReady.value)) return;
    const switchDraft = providerSwitches.get(a.key);
    if (switchDraft) {
      if (!turnIdle(a) && deliveryMode.value !== "queue") {
        showNotice("Provider switches cannot steer or interrupt. Choose Queue, wait for this turn to finish, or cancel the provider switch.");
        return;
      }
      const selected = fromComposer ? [...selectedAttachments.value] : [];
      if (fromComposer) drafts.setText(a.key, "");
      await deliver(a, text, selected, "send", { restore: fromComposer, restoreText, switchDraft, queueSwitch: !turnIdle(a) });
      return;
    }
    // If the sidebar reports queued items for this workspace but the detail read hasn't succeeded yet,
    // refresh first so an idle agent with a paused queue is never bypassed.
    if (deliveryMode.value === "queue" && turnIdle(a) && !queueSynced && hasQueuedFor(queueSummary.value, a)) {
      await refreshQueue();
      if (active.value?.key !== a.key) return;
    }
    // Queue mode: while a turn runs the message waits above the composer instead of entering
    // the conversation; it goes when the turn ends, or at once if the reader chooses to interrupt.
    if (deliveryMode.value === "queue" && (!turnIdle(a) || queued.value.length > 0)) {
      const selected = fromComposer ? [...selectedAttachments.value] : [];
      await action(async () => {
        const attachmentIds = selected.map(e => e.id!);
        const attempt = JSON.stringify([a.key, text, attachmentIds]);
        const id = queueAttempts.get(attempt) ?? newId();
        queueAttempts.set(attempt, id);
        try { await api(path(a) + "/queue", "POST", { id, text, attachmentIds }); }
        catch (e) { await refreshQueue(); throw e; }
        queueAttempts.delete(attempt);
        for (const entry of selected) attachments.remove(a.key, entry, true);
        if (fromComposer && drafts.state(a.key).text === (restoreText ?? text)) drafts.setText(a.key, "");
        suggestions.delete(a.key);
        await refreshQueue();
        void nextTick(autosize);
      });
      return;
    }
    const selected = fromComposer ? [...selectedAttachments.value] : [];
    if (fromComposer) drafts.setText(a.key, "");
    await deliver(a, text, selected, turnIdle(a) || deliveryMode.value === "queue" ? "send" : deliveryMode.value, { restore: fromComposer, restoreText });
  }
  /** Sends immediately; uncertain outcomes remain in the delivery check. */
  async function deliver(a: AgentSummary, text: string, selected: LocalAttachment[], mode: "send" | "steer" | "interrupt",
    { restore, restoreText, switchDraft, queueSwitch }: { restore: boolean; restoreText?: string; switchDraft?: PendingProviderSwitch; queueSwitch?: boolean }) {
    const state = drafts.state(a.key);
    const generation = drafts.generation;
    const sent = { text, messageId: newId(),
      attachmentIds: selected.map(e => e.id!), attachmentNames: selected.map(e => e.file.name) };
    drafts.begin(a.key, sent);
    // Show the user's message at 0 ms with its own image blob URLs so revoking staged
    // attachment previews on send never breaks the optimistic bubble before the real row lands.
    if (!queueSwitch) {
      const optimisticImages = selected.filter(e => !!e.preview).map(e => URL.createObjectURL(e.file));
      const optimisticFiles = selected.filter(e => !e.preview).map(e => e.file.name);
      optimistic.add({
        messageId: sent.messageId,
        agentKey: a.key,
        text,
        images: optimisticImages,
        attachmentNames: optimisticFiles,
        baselineSeqEnd: selectedKey.value === a.key ? (baselineSeqEnd?.() ?? -1) : -1,
      });
      if (selectedKey.value === a.key) showLatest();
    }
    let delivered = false;
    await action(async () => {
      try {
        const result = switchDraft
          ? await api(path(a) + "/switch-provider", "POST", { ...sent, provider: switchDraft.provider.id, model: switchDraft.model,
            modeId: switchDraft.modeId, thinkingOptionId: switchDraft.thinkingOptionId, ...(queueSwitch ? { activeTurnBehavior: "queue" } : {}) })
          : await api(path(a) + "/messages", "POST", { ...sent, behavior: mode });
        if (switchDraft) {
          if (providerSwitches.get(a.key) === switchDraft) providerSwitches.delete(a.key);
          configRevision.value++;
          if (result.status === "queued" || result.deliveryStatus === "queued") showNotice("Provider switch queued for after this turn");
        }
        delivered = true;
        if (generation !== drafts.generation) {
          optimistic.remove(a.key, sent.messageId);
          return;
        }
        if (switchDraft && (result.status === "queued" || result.deliveryStatus === "queued")) optimistic.remove(a.key, sent.messageId);
        else optimistic.markSent(a.key, sent.messageId);
        drafts.resolve(a.key, sent.messageId);
        for (const entry of selected) attachments.remove(a.key, entry, true);
        suggestions.delete(a.key);
        void nextTick(autosize);
        if (selectedKey.value === a.key) showLatest();
      } catch (e) {
        if (generation !== drafts.generation) {
          optimistic.remove(a.key, sent.messageId);
          return;
        }
        // On flaky mobile networks the real timeline row can arrive over SSE even when the
        // HTTP response drops or times out: treat that positive proof as delivered.
        if (optimistic.wasConfirmed(sent.messageId)) {
          delivered = true;
          drafts.resolve(a.key, sent.messageId);
          for (const entry of selected) attachments.remove(a.key, entry, true);
          suggestions.delete(a.key);
          void nextTick(autosize);
          return;
        }
        optimistic.remove(a.key, sent.messageId);
        const notSent = (e as { delivery?: string }).delivery === "not-sent";
        if (notSent) {
          drafts.resolve(a.key, sent.messageId);
          if ((e as { status?: number }).status !== 409)
            for (const entry of selected) entry.error = "Not sent. Retry the upload or remove this attachment.";
        }
        if (restore && !state.text) {
          drafts.restoreFailed(a.key, restoreText ? { ...sent, text: restoreText } : sent);
        }
        throw e;
      }
    });
    return delivered;
  }
  async function stop() {
    const a = active.value;
    if (a) await action(async () => void (await api(path(a) + "/stop", "POST")));
  }
  async function respond(p: Permission, response: Record<string, unknown>) {
    const a = active.value;
    if (!a) return;
    await action(async () => {
      await api(path(a) + "/permissions/" + encodeURIComponent(p.id), "POST", response);
    });
  }

  /**
   * "user": the person chose to sign out — drafts and staged files are erased here and in other
   * tabs, as expected on a shared computer. "ended": the session expired or was revoked elsewhere —
   * nothing the user wrote is erased; drafts and unconfirmed messages wait for sign-in.
   */
  function signedOut(reason: "user" | "ended") {
    if (reason === "user") {
      drafts.clear();
      queued.value = [];
      queueRead++;
      attachments.clear();
      optimistic.clearAll();
      pastedByAgent.clear();
      providerSwitches.clear();
      suggestions.clear();
      queueAttempts.clear();
      safeSetItem("litepaseo-composer-signout", newId());
    } else {
      // Staged uploads belonged to the old session; keep the files and let them upload again.
      attachments.forgetRemote("Sign in again, then retry the upload.");
    }
  }

  onUnmounted(() => {
    clearTimeout(noticeTimer);
    clearTimeout(deliveryTimer);
    attachments.clear();
    optimistic.clearAll();
    window.removeEventListener("storage", onStorage);
    document.removeEventListener("visibilitychange", onComposerVisibility);
  });

  return {
    pendingProviderSwitch, setProviderSwitch, configRevision,
    element, autosize,
    attachments, selectedAttachments, attachmentsReady, attachmentIncompatibility,
    pastedBlocks, addPastedBlock, removePastedBlock, clearPastedBlocks,
    optimistic,
    prompt, composerHasContent, uncertain, savedDrafts, restoreDraft, warning: drafts.warning,
    checkingDelivery, deliveryNotice, checkDelivery, acknowledgeMessage,
    queued, queueSummary, applyQueueSummary, resetQueueSync, editingQueued, queuedText, controlQueue, removeQueued, beginEditQueued, editQueued, interruptWith,
    dictationReady, loadDictation, notice, showNotice,
    behavior, running, deliveryModes, deliveryMode,
    offerSuggestion, composerSuggestion,
    send, sendText, stop, respond,
    signedOut,
  };
}

export type Composer = ReturnType<typeof useComposer>;
