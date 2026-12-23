<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { AgentSummary } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import MarkdownMessage from "./MarkdownMessage.vue";
import { agentPath } from "./use-api.ts";
import { dialogOpen } from "./use-dialog.ts";

interface BtwTurn {
  id: number;
  question: string;
  answer: string;
  streaming: boolean;
  error: string;
}

const MAX_HISTORY_TEXT = 16_000;

const props = defineProps<{ agent: AgentSummary }>();
const emit = defineEmits<{
  toComposer: [text: string];
  unauthorized: [];
}>();

const visible = ref(false);
const turns = ref<BtwTurn[]>([]);
const model = ref("");
const liveWorkers = ref(0);
const followUp = ref("");
const copied = ref(false);
const cardEl = ref<HTMLElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);

let nextId = 1;
let abortController: AbortController | null = null;
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const streaming = computed(() => turns.value.some((t) => t.streaming));
const latestAnswer = computed(() => {
  for (let i = turns.value.length - 1; i >= 0; i--) {
    if (turns.value[i].answer.trim()) return turns.value[i].answer.trim();
  }
  return "";
});

function scrollToBottom() {
  const el = bodyEl.value;
  if (!el) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
  if (nearBottom) {
    el.scrollTop = el.scrollHeight;
  }
}

function stopStream() {
  abortController?.abort();
  abortController = null;
  if (turns.value.some((t) => t.streaming)) {
    turns.value = turns.value.map((t) => (t.streaming ? { ...t, streaming: false } : t));
  }
}

function dismiss() {
  stopStream();
  visible.value = false;
  turns.value = [];
  model.value = "";
  liveWorkers.value = 0;
  followUp.value = "";
  copied.value = false;
}

function openEmpty() {
  visible.value = true;
  void nextTick(() => inputEl.value?.focus());
}

async function ask(rawQuestion: string) {
  const question = rawQuestion.trim();
  if (!question) {
    openEmpty();
    return;
  }
  visible.value = true;
  stopStream();

  // Build ephemeral side-conversation history from clean prior turns (respecting server 16k char bound).
  const history: { role: "user" | "assistant"; text: string }[] = [];
  for (const prev of turns.value) {
    if (!prev.error && prev.question && prev.answer.trim()) {
      history.push({ role: "user", text: prev.question.slice(0, MAX_HISTORY_TEXT) });
      history.push({ role: "assistant", text: prev.answer.trim().slice(0, MAX_HISTORY_TEXT) });
    }
  }
  const boundedHistory = history.slice(-16);

  const turn: BtwTurn = { id: nextId++, question, answer: "", streaming: true, error: "" };
  turns.value = [...turns.value, turn];
  void nextTick(() => {
    const el = bodyEl.value;
    if (el) el.scrollTop = el.scrollHeight;
  });

  const controller = new AbortController();
  abortController = controller;
  const targetKey = props.agent.key;
  const isCurrent = () => abortController === controller && !controller.signal.aborted && props.agent.key === targetKey;
  const updateTurn = (patch: Partial<BtwTurn>) => {
    if (!isCurrent()) return;
    Object.assign(turn, patch);
    turns.value = [...turns.value];
  };

  try {
    const response = await fetch(`/api${agentPath(props.agent)}/btw`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-litepaseo": "1" },
      body: JSON.stringify({ question, history: boundedHistory }),
      signal: controller.signal,
    });

    if (response.status === 401) {
      if (isCurrent()) emit("unauthorized");
      updateTurn({ streaming: false, error: "Sign in required." });
      return;
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (HTTP ${response.status})`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      updateTurn({ streaming: false, error: "Empty response from /btw." });
      return;
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "message";
    let dataLines: string[] = [];
    let receivedTerminal = false;

    const dispatchEvent = () => {
      if (!dataLines.length) {
        currentEvent = "message";
        return;
      }
      const raw = dataLines.join("\n");
      dataLines = [];
      const event = currentEvent;
      currentEvent = "message";

      let payload: any;
      try {
        payload = JSON.parse(raw);
      } catch {
        return;
      }
      if (!isCurrent()) return;
      if (event === "meta") {
        if (typeof payload.model === "string") model.value = payload.model;
        if (typeof payload.liveWorkers === "number") liveWorkers.value = payload.liveWorkers;
      } else if (event === "delta") {
        if (typeof payload.text === "string" && payload.text) {
          updateTurn({ answer: turn.answer + payload.text });
          void nextTick(scrollToBottom);
        }
      } else if (event === "done") {
        receivedTerminal = true;
        if (typeof payload.model === "string" && payload.model) model.value = payload.model;
        updateTurn({
          answer: !turn.answer && typeof payload.text === "string" ? payload.text : turn.answer,
          streaming: false,
        });
      } else if (event === "error") {
        receivedTerminal = true;
        updateTurn({
          error: typeof payload.error === "string" ? payload.error : "/btw request failed.",
          streaming: false,
        });
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line === "") {
          dispatchEvent();
        } else if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim() || "message";
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
        nl = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const line = buffer.replace(/\r$/, "");
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    dispatchEvent();
    if (isCurrent() && (!receivedTerminal || turn.streaming)) {
      updateTurn({
        streaming: false,
        ...(!receivedTerminal ? { error: "Connection closed before /btw finished." } : {}),
      });
    }
  } catch (error) {
    if (isCurrent()) {
      updateTurn({
        error: (error as Error)?.message || "/btw request failed.",
        streaming: false,
      });
    }
  } finally {
    if (abortController === controller) abortController = null;
    if (visible.value && props.agent.key === targetKey) {
      void nextTick(() => inputEl.value?.focus());
    }
  }
}

function submitFollowUp() {
  const q = followUp.value.trim();
  if (!q || streaming.value) return;
  followUp.value = "";
  void ask(q);
}

async function copyLatest() {
  if (!latestAnswer.value) return;
  try {
    await navigator.clipboard.writeText(latestAnswer.value);
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1600);
  } catch {
    // ignore clipboard failure
  }
}

function sendToComposer() {
  if (!latestAnswer.value) return;
  emit("toComposer", latestAnswer.value);
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!visible.value || event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
  // Ignore Escape when the dock is hidden (e.g. file viewer or terminal tab active via v-show).
  if (!cardEl.value || !cardEl.value.offsetParent) return;
  event.preventDefault();
  dismiss();
}

watch(() => props.agent.key, () => {
  if (visible.value) dismiss();
});

onMounted(() => window.addEventListener("keydown", onWindowKeydown));
onUnmounted(() => {
  clearTimeout(copyTimer);
  stopStream();
  window.removeEventListener("keydown", onWindowKeydown);
});

defineExpose({ ask, openEmpty, dismiss, visible });
</script>

<template>
  <section v-if="visible" ref="cardEl" class="btw-card" role="region" aria-label="Side question">
    <header class="btw-head">
      <span class="btw-pill">/btw</span>
      <span class="btw-note">Ephemeral · not added to context</span>
      <span v-if="liveWorkers > 0" class="btw-workers" :title="`Included live status from ${liveWorkers} remote/child agent${liveWorkers === 1 ? '' : 's'}`">
        {{ liveWorkers }} live {{ liveWorkers === 1 ? "worker" : "workers" }}
      </span>
      <span v-if="model" class="btw-model truncate" :title="model">{{ model }}</span>
      <span class="grow"></span>
      <button v-if="streaming" type="button" class="btn btn-sm btn-ghost" @click="stopStream">
        <Icon name="stop" :size="12" />Stop
      </button>
      <button type="button" class="icon-btn" aria-label="Close /btw (Esc)" title="Dismiss (Esc)" @click="dismiss">
        <Icon name="close" :size="14" />
      </button>
    </header>

    <div ref="bodyEl" class="btw-body">
      <p v-if="!turns.length" class="btw-empty">
        Ask a quick side question about this conversation without interrupting or polluting the main agent's context.
      </p>
      <div v-for="turn in turns" :key="turn.id" class="btw-turn">
        <div class="btw-q">{{ turn.question }}</div>
        <div v-if="turn.answer" class="btw-a">
          <MarkdownMessage :content="turn.answer" :final="!turn.streaming" />
        </div>
        <div v-if="turn.error" class="btw-error" role="alert">
          <Icon name="alert" :size="13" /><span>{{ turn.error }}</span>
        </div>
        <div v-else-if="turn.streaming && !turn.answer" class="btw-loading">
          <span class="spinner spinner-sm"></span> Thinking…
        </div>
      </div>
    </div>

    <footer class="btw-foot">
      <form class="btw-form" @submit.prevent="submitFollowUp">
        <input
          ref="inputEl"
          v-model="followUp"
          type="text"
          class="btw-input"
          :placeholder="turns.length ? 'Ask a follow-up…' : 'Ask a side question…'"
          aria-label="Ask a /btw side question"
          :disabled="streaming"
        />
        <button type="submit" class="btn btn-sm btn-ghost" :disabled="streaming || !followUp.trim()" aria-label="Send side question">
          <Icon name="send" :size="13" />
        </button>
      </form>
      <div v-if="latestAnswer && !streaming" class="btw-actions">
        <button type="button" class="btn btn-sm btn-ghost" @click="copyLatest">
          <Icon :name="copied ? 'check' : 'copy'" :size="13" />{{ copied ? "Copied" : "Copy" }}
        </button>
        <button type="button" class="btn btn-sm btn-ghost" title="Insert into main composer" @click="sendToComposer">
          <Icon name="edit" :size="13" />To composer
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.btw-card {
  display: flex;
  flex-direction: column;
  margin-bottom: 8px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  background: var(--surface-1);
  box-shadow: 0 4px 18px color-mix(in srgb, #000 10%, transparent);
  overflow: hidden;
}
.btw-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--accent) 7%, var(--surface-1));
  font-size: 12px;
}
.btw-pill {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent);
}
.btw-note {
  color: var(--fg-muted);
  white-space: nowrap;
}
.btw-workers {
  flex: none;
  color: var(--accent);
  font-weight: 500;
  white-space: nowrap;
}
.btw-note + .btw-workers::before {
  content: "· ";
  color: var(--fg-muted);
}
@media (max-width: 600px) {
  .btw-note + .btw-workers::before { content: ""; }
}
.btw-model {
  max-width: 180px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--fg-muted);
  opacity: 0.85;
}
.grow { flex: 1; }
.truncate { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }

.btw-body {
  max-height: 36vh;
  overflow: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13.5px;
}
.btw-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--fg-muted);
}
.btw-turn {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.btw-turn + .btw-turn {
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}
.btw-q {
  align-self: flex-start;
  padding: 4px 9px;
  border-radius: 8px;
  background: var(--user-bubble);
  color: var(--fg);
  font-size: 13px;
  font-weight: 500;
  white-space: pre-wrap;
  word-break: break-word;
}
.btw-a {
  min-width: 0;
}
.btw-a :deep(.markdown-body) {
  font-size: 13.5px;
}
.btw-loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--fg-muted);
  font-size: 12.5px;
}
.btw-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--danger);
  font-size: 12.5px;
}

.btw-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-top: 1px solid var(--border);
  background: var(--surface-2);
  flex-wrap: wrap;
}
.btw-form {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 180px;
}
.btw-input {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface-0);
  color: var(--fg);
  font-size: 12.5px;
}
.btw-input:focus {
  outline: none;
  border-color: var(--accent);
}
.btw-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
@media (max-width: 600px) {
  .btw-note { display: none; }
}
</style>
