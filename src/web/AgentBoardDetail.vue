<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { AgentState, Permission } from "../shared/wire.ts";
import { contextUsage, type BoardCard, type ConversationSnippet, type PermissionResponse } from "./agent-board.ts";
import Icon from "./Icon.vue";
import { renderMarkdown } from "./markdown.ts";
import PermissionForm from "./PermissionForm.vue";
import ProviderIcon from "./ProviderIcon.vue";

const props = defineProps<{
  card: BoardCard;
  children?: BoardCard[];
  busy: boolean;
  preview: ConversationSnippet | null;
  previewError: string;
}>();
const emit = defineEmits<{
  close: []; open: []; stop: []; read: []; archive: [];
  select: [key: string]; respond: [permission: Permission, response: PermissionResponse];
}>();
const stateLabels: Record<AgentState, string> = { needs_input: "Needs you", running: "Running", waiting: "Waiting", failed: "Failed", unread: "To review", done: "Done" };
const a = computed(() => props.card.agent);
const directory = computed(() => props.card.workspace?.directory || a.value.cwd);
const usage = computed(() => contextUsage(a.value));
const expanded = ref({ prompt: false, reply: false });
const copyStatus = ref("");
watch(() => a.value.key, () => {
  expanded.value = { prompt: false, reply: false };
  copyStatus.value = "";
});
const LIMIT = 500;
const snippets = computed(() => {
  const { prompt, reply, hasOlder } = props.preview ?? {};
  return ([{ id: "prompt", label: hasOlder ? "First prompt in preview" : "First prompt", text: prompt },
    { id: "reply", label: "Latest assistant reply", text: reply }] as const).flatMap(({ id, label, text }) => {
    if (!text) return [];
    const long = text.length > LIMIT;
    const body = long && !expanded.value[id] ? text.slice(0, LIMIT) + "…" : text;
    // A preview should not request attachments; the full conversation can load them.
    const html = renderMarkdown(body).replace(/<img\b[^>]*>/g, "[Image — open session to view]");
    return [{ id, label, text, long, html }];
  });
});
async function copy(text: string, label: string) {
  const key = a.value.key;
  let status: string;
  try { await navigator.clipboard.writeText(text); status = `${label} copied.`; }
  catch { status = "Could not copy to the clipboard."; }
  if (a.value.key === key) copyStatus.value = status;
}
</script>

<template>
  <header class="board-detail-head">
    <span class="board-detail-state" :class="'is-' + a.state">{{ stateLabels[a.state] }}</span>
    <button type="button" class="icon-btn" aria-label="Close agent details" @click="emit('close')"><Icon name="close" :size="17" /></button>
    <h2 id="board-detail-title">{{ a.title || 'Untitled session' }}</h2>
    <div class="board-detail-provider"><ProviderIcon :provider="a.provider" />{{ [a.provider, a.model, a.thinking, a.modeId].filter(Boolean).join(' · ') }}</div>
    <div class="board-detail-actions">
      <button class="btn btn-primary btn-sm" @click="emit('open')">Open session</button>
      <button v-if="a.state === 'running'" class="btn btn-outline btn-sm" :disabled="busy" @click="emit('stop')">Stop</button>
      <button v-if="a.unread" class="btn btn-outline btn-sm" :disabled="busy" @click="emit('read')">Mark read</button>
      <button v-if="a.state !== 'running' && a.state !== 'needs_input'" class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('archive')">Archive</button>
    </div>
  </header>
  <section v-if="a.state === 'needs_input' && a.pendingPermissions.length" class="board-detail-section" aria-label="Pending requests">
    <PermissionForm v-for="p in a.pendingPermissions" :key="a.key + ':' + p.id" :permission="p" :busy="busy" @respond="emit('respond', p, $event)" />
  </section>
  <p v-if="a.state === 'failed'" class="board-detail-error">{{ a.lastError || 'Turn failed' }}</p>
  <section class="board-detail-section" aria-label="Conversation preview">
    <h3>Conversation preview</h3>
    <p v-if="previewError" class="subtle">{{ previewError }}</p>
    <p v-else-if="!preview" class="subtle" role="status">Loading preview…</p>
    <p v-else-if="!snippets.length" class="subtle">No messages in the latest snapshot.</p>
    <div v-for="snippet in snippets" :key="snippet.id" class="board-snippet">
      <div class="board-snippet-head">
        <h4>{{ snippet.label }}</h4>
        <button class="btn btn-ghost btn-sm" :aria-label="'Copy ' + snippet.label.toLowerCase()" @click="copy(snippet.text, snippet.label)">Copy</button>
      </div>
      <div class="markdown" v-html="snippet.html"></div>
      <button v-if="snippet.long" class="btn btn-ghost btn-sm" :aria-expanded="expanded[snippet.id]" @click="expanded[snippet.id] = !expanded[snippet.id]">{{ expanded[snippet.id] ? 'Show less' : 'Show full text' }}</button>
    </div>
  </section>
  <section class="board-detail-section" aria-label="Properties and usage">
    <h3>Properties &amp; usage</h3>
    <dl class="board-properties">
      <dt>Project</dt><dd>{{ card.project || '—' }}</dd>
      <template v-if="card.workspace">
        <dt>Workspace</dt><dd>{{ card.workspace.name }}</dd>
        <template v-if="card.workspace.branch"><dt>Branch</dt><dd>{{ card.workspace.branch }}</dd></template>
      </template>
      <template v-if="directory">
        <dt>Directory</dt><dd><code>{{ directory }}</code> <button class="btn btn-ghost btn-sm" aria-label="Copy directory" @click="copy(directory, 'Directory')">Copy</button></dd>
      </template>
    </dl>
    <div v-if="usage" class="board-usage" :class="'is-' + usage.tone">
      <span>Context: {{ usage.used.toLocaleString() }} / {{ usage.max.toLocaleString() }} ({{ usage.percent }}%)</span>
      <progress :value="Math.min(1, usage.ratio)" max="1" aria-label="Context usage"></progress>
    </div>
    <div v-if="a.sessionMetrics?.length" class="board-pills">
      <span v-for="(m, i) in a.sessionMetrics" :key="i" class="board-pill" :class="m.tone && 'is-' + m.tone">{{ m.label }}: {{ m.value }}</span>
    </div>
  </section>
  <section v-if="children?.length" class="board-detail-section board-children" aria-label="Subagents">
    <h3>Subagents ({{ children.length }})</h3>
    <ul><li v-for="child in children" :key="child.agent.key">
      <button class="btn btn-ghost btn-sm" @click="emit('select', child.agent.key)">{{ child.agent.title || 'Untitled session' }} · {{ stateLabels[child.agent.state] }}</button>
    </li></ul>
  </section>
  <p class="subtle board-copy-status" role="status">{{ copyStatus }}</p>
</template>
