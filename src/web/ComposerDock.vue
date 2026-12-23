<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import type { AgentBackgroundWorkItem, AgentSummary, SlashCommandOption } from "../shared/wire.ts";
import AgentControls from "./AgentControls.vue";
import AttachmentPanel from "./AttachmentPanel.vue";
import BackgroundWorkBar from "./BackgroundWorkBar.vue";
import BtwCard from "./BtwCard.vue";
import ComposerAutocomplete, { type AutocompleteTrigger } from "./ComposerAutocomplete.vue";
import DictationButton from "./DictationButton.vue";
import { prefs } from "./preferences.ts";
import { expandComposerSlashPrompt, extractClipboardFiles, insertDictatedText, insertTextAtSelection, parseBtwSlashPrompt, shouldSubmitOnEnter } from "./composer-input.ts";
import Icon from "./Icon.vue";
import PermissionForm from "./PermissionForm.vue";
import { agentPath as path, type Api } from "./use-api.ts";
import { htmlToMarkdownWithLinks } from "./paste-links.ts";
import type { Composer } from "./use-composer.ts";

/** Below the open conversation: permission requests, delivery notices, the send queue and the composer. */
const props = defineProps<{
  composer: Composer;
  agent: AgentSummary;
  api: Api;
  busy: boolean;
  hostConnected: boolean;
  backgroundWork?: AgentBackgroundWorkItem[];
  contextCompacted?: boolean;
  isBot?: boolean;
  hasGenUi?: () => boolean;
}>();
const emit = defineEmits<{
  /** The open agent's current model, as the composer chip names it ("" when unknown). */
  model: [value: { agentKey: string; modelId: AgentSummary["model"]; label: string }];
  unauthorized: [];
}>();
const {
  pendingProviderSwitch, setProviderSwitch, configRevision,
  element, autosize, attachments, selectedAttachments, attachmentsReady, attachmentIncompatibility,
  pastedBlocks, addPastedBlock, removePastedBlock, clearPastedBlocks,
  prompt, composerHasContent, uncertain, savedDrafts, restoreDraft, warning,
  checkingDelivery, deliveryNotice, checkDelivery, acknowledgeMessage,
  queued, editingQueued, queuedText, controlQueue, removeQueued, beginEditQueued, editQueued, interruptWith,
  dictationReady, notice, showNotice,
  behavior, running, deliveryModes, deliveryMode, composerSuggestion, fillSuggestion,
  send, sendText, stop, respond,
} = props.composer;
const coarsePointer = matchMedia("(pointer: coarse)").matches;

const attachmentPanel = ref<InstanceType<typeof AttachmentPanel> | null>(null);
const agentControls = ref<InstanceType<typeof AgentControls> | null>(null);
const autocomplete = ref<InstanceType<typeof ComposerAutocomplete> | null>(null);
const btwCard = ref<InstanceType<typeof BtwCard> | null>(null);

const stoppingBg = ref<string | null>(null);
async function stopBackgroundWork(item: AgentBackgroundWorkItem) {
  stoppingBg.value = item.id;
  try {
    await props.api(path(props.agent) + "/background-work/stop", "POST", item);
  } catch (e) {
    showNotice((e as Error).message || "Could not stop background task.");
  } finally {
    stoppingBg.value = null;
  }
}

const acTrigger = ref<AutocompleteTrigger | null>(null);
const acCommands = ref<SlashCommandOption[]>([]);
const LOCAL_BTW_COMMAND: SlashCommandOption = {
  name: "btw",
  description: "Ask an ephemeral side question without polluting context",
  argumentHint: "<question>",
  kind: "command",
};
const LOCAL_UI_COMMAND: SlashCommandOption = {
  name: "ui",
  description: "Ask for an interactive HTML/SVG view in chat",
  argumentHint: "<request>",
  kind: "command",
};
const LOCAL_LEARN_COMMAND: SlashCommandOption = {
  name: "learn",
  description: "Distill this task into a reusable skill in skills/",
  argumentHint: "[name or focus]",
  kind: "command",
};
const allCommands = computed(() => {
  let commands = props.isBot ? [LOCAL_LEARN_COMMAND, ...acCommands.value.filter(cmd => cmd.name !== "learn")] : acCommands.value;
  if (!commands.some(cmd => cmd.name === "ui")) commands = [LOCAL_UI_COMMAND, ...commands];
  return [LOCAL_BTW_COMMAND, ...commands.filter(cmd => cmd.name !== "btw")];
});
const acFiles = ref<string[]>([]);
const acLoading = ref(false);
const acDismissedAt = ref<string | null>(null);
const cmdCache = new Map<string, { at: number; list: SlashCommandOption[] }>();
let fileSearchTimer: ReturnType<typeof setTimeout> | undefined;
let fileSearchSeq = 0;

function detectTrigger(): AutocompleteTrigger | null {
  const el = element.value;
  const text = prompt.value;
  const caret = el ? (el.selectionStart ?? text.length) : text.length;
  const before = text.slice(0, caret);
  // Slash command only at the very start of the prompt (no whitespace yet).
  const slash = /^\/([^\s]*)$/.exec(before);
  if (slash) return { mode: "slash", query: slash[1]!, start: 0, end: caret };
  // File mention after start or whitespace.
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (mention) {
    const query = mention[1]!;
    const start = caret - query.length - 1;
    return { mode: "file", query, start, end: caret };
  }
  return null;
}

async function loadCommands() {
  const key = props.agent.key;
  const hit = cmdCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) {
    acCommands.value = hit.list;
    return;
  }
  acLoading.value = true;
  try {
    const list = (await props.api(path(props.agent) + "/commands")) as SlashCommandOption[];
    const clean = Array.isArray(list) ? list : [];
    cmdCache.set(key, { at: Date.now(), list: clean });
    if (props.agent.key === key) acCommands.value = clean;
  } catch {
    if (props.agent.key === key) acCommands.value = [];
  } finally {
    if (props.agent.key === key) acLoading.value = false;
  }
}

function scheduleFileSearch(q: string) {
  clearTimeout(fileSearchTimer);
  const key = props.agent.key;
  const hostId = props.agent.hostId;
  const cwd = props.agent.cwd;
  fileSearchTimer = setTimeout(async () => {
    const seq = ++fileSearchSeq;
    acLoading.value = true;
    try {
      const res = await props.api(`/hosts/${encodeURIComponent(hostId)}/fs/search?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(q)}&limit=30`);
      if (seq === fileSearchSeq && props.agent.key === key) acFiles.value = Array.isArray(res.files) ? res.files : [];
    } catch {
      if (seq === fileSearchSeq && props.agent.key === key) acFiles.value = [];
    } finally {
      if (seq === fileSearchSeq && props.agent.key === key) acLoading.value = false;
    }
  }, q ? 120 : 0);
}

function refreshAutocomplete() {
  const next = detectTrigger();
  if (!next) {
    acTrigger.value = null;
    acDismissedAt.value = null;
    return;
  }
  const sig = `${next.mode}:${next.start}:${next.query}`;
  if (acDismissedAt.value === sig) return;
  acDismissedAt.value = null;
  const prevMode = acTrigger.value?.mode;
  acTrigger.value = next;
  if (next.mode === "slash") {
    if (prevMode !== "slash" || !acCommands.value.length) void loadCommands();
  } else {
    scheduleFileSearch(next.query);
  }
}

function applyAutocomplete(replacement: string, trigger: AutocompleteTrigger) {
  const text = prompt.value;
  prompt.value = text.slice(0, trigger.start) + replacement + text.slice(trigger.end);
  acTrigger.value = null;
  const caret = trigger.start + replacement.length;
  void nextTick(() => {
    autosize();
    const el = element.value;
    if (el) {
      el.focus();
      el.setSelectionRange(caret, caret);
    }
  });
}

watch(() => props.agent.key, () => {
  acTrigger.value = null;
  acFiles.value = [];
  acCommands.value = cmdCache.get(props.agent.key)?.list ?? [];
});
// Read the child label after its agent props and config have updated together.
watch([() => props.agent.key, () => props.agent.model, () => agentControls.value?.activeModelLabel],
  ([agentKey, modelId, label]) => emit("model", { agentKey, modelId, label: label ?? "" }),
  { immediate: true, flush: "post" });

const dictation = ref<InstanceType<typeof DictationButton> | null>(null);
const dictationPreview = ref("");
const dictationPreviewElement = ref<HTMLDivElement | null>(null);
watch(dictationPreview, () => {
  const el = dictationPreviewElement.value;
  if (el) el.scrollTop = el.scrollHeight;
}, { flush: "post" });
/** Dictated text goes where the cursor is, with spacing that reads naturally. */
function insertDictation(text: string) {
  insertDictatedText(element.value, prompt.value, text, (v) => (prompt.value = v), autosize);
}

const dragging = ref(false);
function onDragLeave(event: DragEvent) {
  const form = event.currentTarget as HTMLElement;
  if (!form.contains(event.relatedTarget as Node | null)) dragging.value = false;
}
const promptHistory: string[] = [];
let historyIndex = -1;
let historyDraft = "";

const hasSubmittable = computed(() => composerHasContent.value || pastedBlocks.value.length > 0);
const isBtwPrompt = computed(() => parseBtwSlashPrompt(prompt.value).matched);

function insertFromBtw(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  prompt.value = prompt.value.trim() ? `${prompt.value.trim()}\n\n${trimmed}` : trimmed;
  void nextTick(() => {
    autosize();
    element.value?.focus();
  });
}

function recordHistory(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (promptHistory.at(-1) !== trimmed) promptHistory.push(trimmed);
  if (promptHistory.length > 50) promptHistory.shift();
  historyIndex = -1;
  historyDraft = "";
}

async function submitComposer() {
  const blocks = pastedBlocks.value.map((b) => b.text);
  const rawPrompt = blocks.length
    ? [prompt.value.trim(), ...blocks].filter(Boolean).join("\n\n")
    : prompt.value;
  const btw = parseBtwSlashPrompt(rawPrompt);
  if (btw.matched) {
    if (selectedAttachments.value.length) {
      showNotice("/btw is text-only and does not send attachments.");
      return;
    }
    recordHistory(rawPrompt);
    prompt.value = "";
    clearPastedBlocks();
    await nextTick();
    autosize();
    void btwCard.value?.ask(btw.question);
    return;
  }
  if (blocks.length) {
    recordHistory(prompt.value.trim() || rawPrompt.slice(0, 500));
    prompt.value = rawPrompt;
    clearPastedBlocks();
    await nextTick();
  } else {
    recordHistory(rawPrompt);
  }
  const expanded = expandComposerSlashPrompt(rawPrompt, props.isBot, props.hasGenUi?.() ?? false);
  if (expanded.expanded) {
    await send(expanded.text, rawPrompt);
  } else {
    await send();
  }
}

function pasteFiles(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data) return;
  const files = extractClipboardFiles(data);
  if (files.length) {
    event.preventDefault();
    void attachmentPanel.value?.addFiles(files);
    return;
  }
  const html = data.getData("text/html");
  const mdFromHtml = html ? htmlToMarkdownWithLinks(html) : null;
  const text = mdFromHtml ?? data.getData("text/plain");
  if (!text) return;
  const lines = text.split(/\r?\n/).length;
  if (text.length > 1500 || lines > 30) {
    event.preventDefault();
    addPastedBlock(text, lines);
    return;
  }
  if (mdFromHtml) {
    event.preventDefault();
    insertTextAtSelection(element.value, prompt.value, mdFromHtml, (v) => (prompt.value = v), autosize);
  }
}

watch(() => props.agent.key, () => {
  historyIndex = -1;
  historyDraft = "";
});
onUnmounted(() => {
  clearTimeout(fileSearchTimer);
});

const suggestion = computed(() => {
  if (hasSubmittable.value || (dictation.value && dictation.value.state !== "idle")) return null;
  return composerSuggestion.value;
});
const placeholder = computed(() => {
  if (suggestion.value && !coarsePointer) return suggestion.value.text;
  if (!running.value) return "Message this agent…";
  return deliveryMode.value === "queue" ? "Queue a message for when this turn ends"
    : deliveryMode.value === "steer" ? "Guide the current turn with a new instruction"
    : "Interrupt and send a new message";
});
function onKey(event: KeyboardEvent) {
  if (autocomplete.value?.onKeyDown(event)) return;
  if (event.key === "ArrowUp" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && promptHistory.length) {
    const el = element.value;
    const atStart = !prompt.value || (el && el.selectionStart === 0 && el.selectionEnd === 0 && historyIndex >= 0);
    if (atStart) {
      event.preventDefault();
      if (historyIndex < 0) {
        historyDraft = prompt.value;
        historyIndex = promptHistory.length - 1;
      } else if (historyIndex > 0) {
        historyIndex--;
      }
      prompt.value = promptHistory[historyIndex] ?? "";
      void nextTick(autosize);
      return;
    }
  }
  if (event.key === "ArrowDown" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && historyIndex >= 0) {
    event.preventDefault();
    if (historyIndex < promptHistory.length - 1) {
      historyIndex++;
      prompt.value = promptHistory[historyIndex] ?? "";
    } else {
      historyIndex = -1;
      prompt.value = historyDraft;
    }
    void nextTick(autosize);
    return;
  }
  if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && suggestion.value) {
    event.preventDefault();
    fillSuggestion(suggestion.value.text);
    return;
  }
  if (shouldSubmitOnEnter(event, coarsePointer, prefs.sendShortcut)) {
    event.preventDefault();
    acTrigger.value = null;
    void submitComposer();
  }
}

defineExpose({
  focusModel: () => agentControls.value?.focusModel(),
  pickerContext: () => agentControls.value?.pickerContext(),
  thinkingChoices: () => agentControls.value?.thinkingChoices() ?? [],
  cycleThinking: () => agentControls.value?.cycleThinking(),
});
</script>

<template>
  <div class="dock">
    <div class="dock-inner">
      <div v-if="agent.pendingPermissions.length" class="permission-stack">
        <PermissionForm v-for="p in agent.pendingPermissions" :key="agent.key + ':' + p.id" :permission="p" :busy="busy" @respond="respond(p, $event)" />
      </div>

      <p v-if="deliveryNotice" class="composer-notice" role="status">{{ deliveryNotice }}</p>
      <p v-if="warning" class="composer-notice is-warn" role="status"><Icon name="alert" :size="13" />{{ warning }}</p>
      <p v-if="notice" class="composer-notice" role="status">
        <Icon name="alert" :size="13" />{{ notice }}
        <button type="button" class="icon-btn" aria-label="Dismiss" @click="notice = ''"><Icon name="close" :size="12" /></button>
      </p>
      <details v-if="savedDrafts.length" class="saved-drafts">
        <summary>Other saved drafts ({{ savedDrafts.length }})</summary>
        <div v-for="draft in savedDrafts" :key="draft.slot" class="saved-draft">
          <p class="saved-draft-text">{{ draft.text }}</p>
          <button type="button" class="btn btn-sm btn-outline" @click="restoreDraft(draft.slot)">Restore draft</button>
        </div>
      </details>
      <div v-if="uncertain && !busy" class="uncertain">
        <Icon name="alert" :size="15" />
        <span class="grow">Delivery unknown. Check the conversation before sending again. Message: {{ uncertain.text }} {{ uncertain.attachmentNames?.join(", ") }}</span>
        <button class="btn btn-ghost" :disabled="checkingDelivery" @click="checkDelivery">{{ checkingDelivery ? "Checking…" : "Check delivery" }}</button>
        <button class="btn btn-ghost" @click="acknowledgeMessage">I checked</button>
      </div>

      <BackgroundWorkBar v-if="backgroundWork?.length" :items="backgroundWork" :stopping-id="stoppingBg" @stop="stopBackgroundWork" />

      <div v-if="queued.length" class="send-queue" role="list" aria-label="Queued messages">
        <div v-for="m in queued" :key="m.id" class="queue-item" :class="{ 'is-error': m.error }" role="listitem">
          <Icon :name="m.error ? 'alert' : 'clock'" :size="14" class="queue-icon" />
          <div class="queue-body">
            <template v-if="editingQueued === m.id">
              <textarea v-model="queuedText" aria-label="Queued message text" rows="3" />
              <button type="button" class="btn btn-ghost" :disabled="busy" @click="editQueued(m)">Save</button>
              <button type="button" class="btn btn-ghost" @click="editingQueued = null">Cancel</button>
            </template>
            <span v-else class="queue-text" :title="m.text">{{ m.text || "(attachments only)" }}</span>
            <span v-if="m.attachmentNames.length" class="queue-meta">{{ m.attachmentNames.join(", ") }}</span>
            <span v-if="m.source === 'host' && m.providerSwitch" class="queue-meta">Switch → {{ m.providerSwitch.provider }}</span>
            <span class="queue-meta">{{ m.sending ? 'Sending…' : m.source === 'host' ? (m.held ? 'Held on host' : !hostConnected ? 'Waiting for host' : 'Queued on host · waiting for turn') : m.error ? 'Delivery unknown · queue paused' : m.paused ? 'Paused' : !hostConnected ? 'Waiting for host' : 'Waiting for turn to finish' }}</span>
            <span v-if="m.error" class="queue-meta queue-error">{{ m.error }}</span>
          </div>
          <button v-if="m.source !== 'host'" class="btn btn-ghost" :disabled="busy || m.sending" @click="controlQueue(m, m.paused ? 'resume' : 'pause')">{{ m.paused ? 'Resume' : 'Pause' }}</button>
          <button v-if="m.source !== 'host'" class="btn btn-ghost" :disabled="busy || m.sending || queued[0].id === m.id" @click="controlQueue(m, 'up')" aria-label="Move queued message up">↑</button>
          <button v-if="m.error && m.source !== 'host'" class="btn btn-ghost" :disabled="busy" @click="controlQueue(m, 'check')">Check delivery</button>
          <button type="button" class="queue-send" :disabled="busy || !!uncertain || m.sending"
            :title="m.source === 'host' && running && deliveryModes.includes('steer') ? 'Steer the running turn with this message (may interrupt if unsupported at runtime)' : running ? 'Send now: stops the running turn' : 'Send now'" @click="interruptWith(m)">
            {{ m.source === "host" ? (running && deliveryModes.includes("steer") ? "Steer now" : "Send now") : running ? "Interrupt" : "Send" }}
          </button>
          <button type="button" class="icon-btn" :disabled="busy || m.sending" aria-label="Edit queued message" title="Edit" @click="beginEditQueued(m)"><Icon name="edit" :size="14" /></button>
          <button type="button" class="icon-btn" :disabled="busy || m.sending" aria-label="Remove queued message" title="Remove" @click="removeQueued(m)"><Icon name="close" :size="14" /></button>
        </div>
      </div>

      <BtwCard ref="btwCard" :agent="agent" @to-composer="insertFromBtw" @unauthorized="emit('unauthorized')" />

      <form
        class="composer"
        :class="{ 'is-dragging': dragging }"
        @submit.prevent="submitComposer"
        @dragover.prevent="dragging = true"
        @dragleave="onDragLeave"
        @drop.prevent="dragging = false; attachmentPanel?.addFiles($event.dataTransfer?.files)"
        @paste="pasteFiles"
      >
        <ComposerAutocomplete
          ref="autocomplete"
          :trigger="acTrigger"
          :commands="allCommands"
          :files="acFiles"
          :loading="acLoading"
          @select="applyAutocomplete"
          @close="acDismissedAt = acTrigger ? `${acTrigger.mode}:${acTrigger.start}:${acTrigger.query}` : null; acTrigger = null"
        />
        <AttachmentPanel @incompatibility="attachmentIncompatibility = $event" :capabilities-base="pendingProviderSwitch ? '/api/hosts/' + encodeURIComponent(agent.hostId) + '/draft/' + encodeURIComponent(pendingProviderSwitch.provider.id) : undefined" ref="attachmentPanel" :store="attachments" :agent-key="agent.key" :base="'/api' + path(agent)" :busy="busy || !!uncertain" />
        <div v-if="pastedBlocks.length" class="pasted-list">
          <div v-for="b in pastedBlocks" :key="b.id" class="pasted-chip">
            <div class="pasted-chip-head">
              <Icon name="file" :size="13" />
              <button type="button" class="link-btn" @click="b.expanded = !b.expanded">Pasted text · {{ b.lines }} lines · {{ b.text.length }} chars</button>
              <button type="button" class="icon-btn" aria-label="Remove pasted text" @click="removePastedBlock(b.id)"><Icon name="close" :size="12" /></button>
            </div>
            <pre v-if="b.expanded" class="pasted-preview">{{ b.text.slice(0, 4000) }}{{ b.text.length > 4000 ? "\n…" : "" }}</pre>
          </div>
        </div>
        <div v-if="dictationPreview" ref="dictationPreviewElement" class="dictation-preview" role="status" aria-live="polite">{{ dictationPreview }}</div>
        <div v-if="pendingProviderSwitch" class="composer-notice" role="status">
          Next message switches to {{ pendingProviderSwitch.provider.label }} · {{ pendingProviderSwitch.provider.models.find(m => m.id === pendingProviderSwitch?.model)?.label ?? pendingProviderSwitch.model }}
          <button type="button" @click="setProviderSwitch(null)">Cancel</button>
        </div>
        <div class="composer-input" :class="{ 'is-touch': coarsePointer, 'has-suggestion': !!suggestion && !coarsePointer }">
          <div v-if="suggestion?.source === 'native'" class="composer-suggestion">
            <button type="button" class="suggestion-fill" :aria-label="coarsePointer ? `Edit suggestion: ${suggestion.text}` : 'Edit suggestion'" :title="suggestion.text" @click="fillSuggestion(suggestion.text)">
              <template v-if="coarsePointer">{{ suggestion.text }}</template>
              <kbd v-else>Tab</kbd>
            </button>
            <button v-if="!suggestion.risky" type="button" class="icon-btn" title="Send suggestion" aria-label="Send suggestion" @click="sendText(suggestion.text)">
              <Icon name="send" :size="15" />
            </button>
          </div>
          <textarea
            ref="element"
            v-model="prompt"
            rows="1"
            :placeholder="placeholder"
            :required="!selectedAttachments.length && !pastedBlocks.length"
            @input="autosize(); refreshAutocomplete()"
            @click="refreshAutocomplete"
            @keyup="refreshAutocomplete"
            @keydown="onKey"
          ></textarea>
        </div>
        <div class="composer-bar">
          <button
            type="button"
            class="composer-tool"
            aria-label="Attach files"
            :title="attachmentPanel?.hint"
            :disabled="busy || !!uncertain || !attachmentPanel?.available"
            @click="attachmentPanel?.pick()"
          >
            <Icon name="plus" :size="18" />
          </button>
          <AgentControls
            ref="agentControls"
            :pending-provider-switch="pendingProviderSwitch"
            :config-revision="configRevision"
            @switch="setProviderSwitch"
            :agent="agent"
            :path="path(agent)"
            :api="api"
            :disabled="busy || !hostConnected"
            :context-compacted="contextCompacted"
            @notice="showNotice"
          />
          <div class="composer-actions">
            <label v-if="running" class="chip-behavior" :class="'is-' + behavior"
              :title="behavior === 'queue' ? 'Queue: send when the current turn ends' : behavior === 'steer' ? 'Steer: send instructions into the current turn; Paseo may interrupt if steering is unavailable' : 'Interrupt: stop the current turn and start a new one'">
              <span>{{ behavior === 'queue' ? 'Queue' : behavior === 'steer' ? 'Steer' : 'Interrupt' }}</span>
              <Icon name="chevron" :size="11" class="behavior-caret" />
              <select v-model="behavior" aria-label="Message delivery mode">
                <option value="queue">Queue</option>
                <option v-if="deliveryModes.includes('steer')" value="steer">Steer</option>
                <option value="interrupt">Interrupt</option>
              </select>
            </label>
            <DictationButton
              v-if="dictationReady"
              ref="dictation"
              :key="agent.key"
              :disabled="busy"
              @text="insertDictation"
              @preview="dictationPreview = $event"
              @notice="showNotice"
            />
            <button
              v-if="running"
              type="button"
              class="disc disc-stop"
              :class="{ 'is-primary': !composerHasContent }"
              aria-label="Stop turn"
              title="Stop turn"
              :disabled="busy"
              @click="stop"
            >
              <Icon name="stop" :size="18" />
            </button>
            <button
              v-if="!running || hasSubmittable"
              class="disc disc-send"
              :aria-label="isBtwPrompt ? 'Ask /btw' : 'Send'"
              :title="isBtwPrompt ? 'Ask ephemeral /btw side question (Enter)' : 'Send (Enter) · Shift+Enter for a new line'"
              :disabled="isBtwPrompt ? !hasSubmittable : (busy || !!uncertain || !attachmentsReady || !hasSubmittable)"
            >
              <Icon name="send" :size="17" />
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
