<script setup lang="ts">
import { AUTO_TITLE } from "./auto-title.ts";
import { inject, computed, ref, watch } from "vue";
import type { AgentState, Permission } from "../shared/wire.ts";
import { tokenBreakdown, contextUsage, type BoardCard, type ConversationSnippet, type PermissionResponse } from "./agent-board.ts";
import { relativeAge, formatFullTimestamp, rewriteFileLinks, rewriteIssueLinks, parseFileLink, type FileLink } from "./timeline-display.ts";
import Icon from "./Icon.vue";
import { renderMarkdown } from "./markdown.ts";
import PermissionForm from "./PermissionForm.vue";
import ProviderIcon from "./ProviderIcon.vue";

const autoTitle = inject(AUTO_TITLE, computed(() => null));
const props = defineProps<{
  card: BoardCard;
  children?: BoardCard[];
  position: number; total: number; loading: boolean;
  busy: boolean;
  preview: ConversationSnippet | null;
  previewError: string;
}>();
const emit = defineEmits<{
  copy: [text: string]; move: [delta: number]; older: []; rename: []; file: [file: Exclude<FileLink, { kind: "copy" }>];
  close: []; open: []; stop: []; read: [agent: BoardCard["agent"]]; archive: [];
  select: [key: string]; respond: [permission: Permission, response: PermissionResponse];
}>();
const stateLabels: Record<AgentState, string> = { needs_input: "Needs you", running: "Running", waiting: "Waiting", failed: "Failed", unread: "To review", done: "Done" };
const a = computed(() => props.card.agent);
const tokens = computed(() => tokenBreakdown(a.value.sessionMetrics));
const directory = computed(() => props.card.workspace?.directory || a.value.cwd);
const usage = computed(() => contextUsage(a.value));
const expanded = ref({ prompt: false, last: false, reply: false });
watch(() => a.value.key, () => {
  expanded.value = { prompt: false, last: false, reply: false };
});
const messages = ref(false);
function switchTab(event: KeyboardEvent) {
  messages.value = !messages.value;
  (event.currentTarget as HTMLElement).parentElement?.querySelectorAll("button")[Number(messages.value)].focus();
}
const dates = computed(() => [
  { label: "Last activity", at: a.value.activityAt },
  { label: "Turn started", at: a.value.turnStartedAt },
]);
function markdown(text: string) {
  const ctx = { session: a.value.key, cwd: a.value.cwd, workspace: directory.value };
  return renderMarkdown(rewriteIssueLinks(rewriteFileLinks(text, ctx))).replace(/<img\b[^>]*>/gi, "[Image — open session to view]");
}
const rendered = computed(() => props.preview?.messages.map(m => ({ ...m, html: markdown(m.text) })));
function follow(event: MouseEvent) {
  const file = parseFileLink((event.target as Element).closest("a")?.getAttribute("href"));
  if (!file || (file.kind !== "copy" && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey))) return;
  event.preventDefault();
  event.stopPropagation();
  if (file.kind === "copy") emit("copy", file.path);
  else emit("file", { ...file, session: a.value.key });
}
const LIMIT = 500;
const snippets = computed(() => {
  const { prompt, last, reply, hasOlder } = props.preview ?? {};
  return ([{ id: "prompt", label: hasOlder ? "First prompt in preview" : "First prompt", text: prompt },
    { id: "last", label: "Last sent message", text: last },
    { id: "reply", label: "Latest assistant reply", text: reply }] as const).flatMap(({ id, label, text }) => {
    if (!text) return [];
    const long = text.length > LIMIT;
    const body = long && !expanded.value[id] ? text.slice(0, LIMIT) + "…" : text;
    // A preview should not request attachments; the full conversation can load them.
    const html = markdown(body);
    return [{ id, label, text, long, html }];
  });
});
</script>

<template>
  <header class="board-detail-head">
    <span class="board-detail-state" :class="'is-' + a.state">{{ stateLabels[a.state] }}</span>
    <button type="button" class="icon-btn" aria-label="Close agent details" @click="emit('close')"><Icon name="close" :size="17" /></button>
    <h2 id="board-detail-title">{{ a.title || 'Untitled session' }}</h2>
    <button class="board-detail-provider board-pill" title="Copy model" @click="emit('copy', a.model || a.provider)"><ProviderIcon :provider="a.provider" />{{ [a.provider, a.model, a.thinking, a.modeId].filter(Boolean).join(' · ') }}</button>
    <div class="board-detail-actions">
      <button class="btn btn-primary btn-sm" @click="emit('open')">Open session</button>
      <button class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('rename')">Rename</button>
      <button v-if="autoTitle && !card.archived" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="autoTitle(a)">Auto title</button>
      <button v-if="a.state === 'running'" class="btn btn-outline btn-sm" :disabled="busy" @click="emit('stop')">Stop</button>
      <button v-if="a.unread" class="btn btn-outline btn-sm" :disabled="busy" @click="emit('read', a)">Mark read</button>
      <button v-if="a.state !== 'running' && a.state !== 'needs_input'" class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('archive')">Archive</button>
    </div>
    <div v-if="position >= 0 && total > 1" class="board-detail-actions">
      <button class="btn btn-ghost btn-sm" :disabled="!position" @click="emit('move', -1)">Prev</button>
      <span>{{ position + 1 }} / {{ total }}</span>
      <button class="btn btn-ghost btn-sm" :disabled="position + 1 === total" @click="emit('move', 1)">Next</button>
    </div>
  </header>
  <div class="segmented" role="tablist" aria-label="Agent details">
    <button v-for="(label, i) in ['Overview', 'Messages']" :key="label" role="tab" :aria-selected="messages === !!i" :tabindex="messages === !!i ? 0 : -1"
      :class="{ chosen: messages === !!i }" @click="messages = !!i"
      @keydown.left.prevent="switchTab" @keydown.right.prevent="switchTab">{{ label }}</button>
  </div>
  <div role="tabpanel" :aria-label="messages ? 'Messages' : 'Overview'" @click="follow">
    <section v-if="messages" class="board-detail-section">
      <p v-if="previewError" class="subtle">{{ previewError }}</p>
      <p v-else-if="!preview" class="subtle">Loading preview…</p>
      <button v-if="preview?.hasOlder" class="btn btn-outline btn-sm" :disabled="loading" @click="emit('older')">{{ loading ? 'Loading…' : 'Load older messages' }}</button>
      <p v-if="preview && !preview.messages.length">No messages in this preview.</p>
      <article v-for="(message, i) in rendered" :key="message.seq ?? i" class="board-snippet">
        <div class="board-snippet-head">
          <b>{{ message.user ? 'You' : 'Assistant' }}</b>
          <time v-if="Number.isFinite(Date.parse(message.timestamp))" :datetime="message.timestamp">{{ formatFullTimestamp(new Date(message.timestamp)) }}</time>
          <button class="btn btn-ghost btn-sm" :aria-label="'Copy ' + (message.user ? 'your' : 'assistant') + ' message'" @click="emit('copy', message.text)">Copy</button>
        </div>
        <div class="markdown" v-html="message.html"></div>
      </article>
    </section>
    <div v-show="!messages">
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
            <button class="btn btn-ghost btn-sm" :aria-label="'Copy ' + snippet.label.toLowerCase()" @click="emit('copy', snippet.text)">Copy</button>
          </div>
          <div class="markdown" v-html="snippet.html"></div>
          <button v-if="snippet.long" class="btn btn-ghost btn-sm" :aria-expanded="expanded[snippet.id]" @click="expanded[snippet.id] = !expanded[snippet.id]">{{ expanded[snippet.id] ? 'Show less' : 'Show full text' }}</button>
        </div>
      </section>
      <section class="board-detail-section" aria-label="Properties and usage">
        <h3>Properties &amp; usage</h3>
        <dl class="board-properties">
          <template v-for="{label, at} in dates" :key="label">
            <template v-if="at && at >= 1_577_836_800_000 && Number.isFinite(at)"><dt>{{ label }}</dt><dd :title="formatFullTimestamp(new Date(at))">{{ relativeAge(at) }}</dd></template>
          </template>
          <dt>Project</dt><dd>{{ card.project || '—' }}</dd>
          <template v-if="card.workspace">
            <dt>Workspace</dt><dd>{{ card.workspace.name }}</dd>
            <template v-if="card.workspace.branch"><dt>Branch</dt><dd><button class="board-pill" title="Copy branch" @click="emit('copy', card.workspace.branch)">{{ card.workspace.branch }}</button></dd></template>
          </template>
          <template v-if="directory">
            <dt>Directory</dt><dd><button class="board-pill" title="Copy directory" aria-description="Copy to clipboard" @click="emit('copy', directory)">{{ directory }}</button></dd>
          </template>
        </dl>
        <div v-if="usage" class="board-usage" :class="'is-' + usage.tone">
          <span>Context: {{ usage.used.toLocaleString() }} / {{ usage.max.toLocaleString() }} ({{ usage.percent }}%)</span>
          <progress :value="Math.min(1, usage.ratio)" max="1" aria-label="Context usage"></progress>
        </div>
        <div v-if="tokens.length" class="token-breakdown" :title="tokens.map(t => t.label + ' ' + t.percent.toFixed(1) + '%').join(' · ')">
          <div aria-hidden="true"><i v-for="t in tokens" :key="t.label" :style="{ width: t.percent + '%' }"></i></div>
          <span v-for="t in tokens" :key="t.label">{{ t.label }} {{ t.value.toLocaleString() }}</span>
        </div>
        <div v-if="a.sessionMetrics?.length" class="board-pills">
          <span v-for="(m, i) in a.sessionMetrics" :key="i" class="board-pill" :class="m.tone && 'is-' + m.tone">{{ m.label }}: {{ m.value }}</span>
        </div>
      </section>
      <section v-if="children?.length" class="board-detail-section board-children" aria-label="Subagents">
        <h3>Subagents ({{ children.length }})</h3>
        <ul><li v-for="child in children" :key="child.agent.key">
          <button class="btn btn-ghost btn-sm" @click="emit('select', child.agent.key)">{{ child.agent.title || 'Untitled session' }} · {{ stateLabels[child.agent.state] }}</button>
          <button v-if="child.agent.unread || ['unread','failed'].includes(child.agent.state)" type="button" class="btn btn-outline btn-sm"
            :disabled="busy" :aria-label="'Mark read: ' + (child.agent.title || 'Untitled session')" @click="emit('read', child.agent)">Mark read</button>
        </li></ul>
      </section>
    </div>
  </div>
</template>
<style scoped>
.token-breakdown { font-size: 12px; }
.token-breakdown div { display: flex; border-radius: 4px; overflow: hidden; height: 6px; }
.token-breakdown span { margin-right: 8px; }
.token-breakdown span::before { content: ""; display: inline-block; margin-right: 3px; width: 7px; height: 7px; }
.token-breakdown i, .token-breakdown span::before { background: var(--accent); }
.token-breakdown i:nth-of-type(2), .token-breakdown span:nth-of-type(2)::before { background: var(--unread); }
.token-breakdown i:last-child, .token-breakdown span:last-child::before { background: var(--warn); }
</style>
