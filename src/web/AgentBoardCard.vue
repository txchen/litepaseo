<script setup lang="ts">
import { computed, type Ref } from "vue";
import { midSentence, type Permission } from "../shared/wire.ts";
import BoardHighlight from "./BoardHighlight.vue";
import { contextUsage, type BoardCard } from "./agent-board.ts";
import { formatElapsed } from "./elapsed.ts";
import Icon from "./Icon.vue";
import ProjectIcon from "./ProjectIcon.vue";
import ProviderIcon from "./ProviderIcon.vue";

const props = defineProps<{
  card: BoardCard;
  density: string;
  query: string;
  hostLabel?: string;
  children?: BoardCard[];
  menuOpen: boolean;
  selected: boolean;
  busy: boolean;
  clock: Ref<number>;
}>();
const emit = defineEmits<{
  menu: [event: MouseEvent]; copy: [text: string]; reopen: [];
  select: [key: string]; open: []; stop: []; read: []; archive: [];
  respond: [permission: Permission, behavior: "allow" | "deny"];
}>();
const agent = computed(() => props.card.agent);
const workspace = computed(() => props.card.workspace);
const directory = computed(() => workspace.value?.directory || agent.value.cwd);
const title = computed(() => agent.value.title || "Untitled session");
const permission = computed(() => agent.value.state === "needs_input" ? agent.value.pendingPermissions[0] : undefined);
const usage = computed(() => contextUsage(agent.value));
const timed = computed(() => agent.value.state === "running" && !!agent.value.turnStartedAt);
const elapsed = computed(() => timed.value ? formatElapsed(props.clock.value - agent.value.turnStartedAt!) : "");
const detail = computed(() => {
  const a = agent.value, p = permission.value;
  if (p) return `${p.kind === "question" ? "Asks:" : "Wants to"} ${midSentence(p.title || p.name)}`;
  if (a.state === "needs_input") return "Waiting for you";
  if (a.state === "failed") return a.lastError || "Turn failed";
  if (a.state === "waiting") return a.waitingOn ? `Waiting · ${a.waitingOn}` : "Waiting";
  if (a.state === "running") return elapsed.value ? "" : "Working…";
  if (!a.activityAt || a.activityAt < 1_577_836_800_000) return a.state === "unread" ? "Finished" : "";
  const s = Math.max(0, (Date.now() - a.activityAt) / 1000);
  const ago = s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
  return a.state === "unread" ? `Finished ${ago}` : ago;
});
</script>

<template>
  <article
    class="task-card"
    :class="['is-' + agent.state, { 'is-selected': selected }]"
    :data-board-key="agent.key"
    :data-board-timed="timed ? '' : undefined"
    :aria-label="title"
    :aria-current="selected ? 'true' : undefined"
    tabindex="0"
    @contextmenu.prevent="emit('menu', $event)"
    @click="emit('select', agent.key)"
    @keydown.space.self.prevent="emit('select', agent.key)"
  >
    <div class="board-project" :title="[card.project, workspace?.name, hostLabel].filter(Boolean).join(' · ')">
      <template v-if="density !== 'Compact'">
        <ProjectIcon v-if="workspace" :name="card.project" :source="workspace" :size="18" />
        <span class="board-ellipsize"><BoardHighlight :text="card.project" :query="query" /><template v-if="workspace?.name && workspace.name !== card.project"> / <BoardHighlight :text="workspace.name" :query="query" /></template></span>
        <span v-if="hostLabel" class="board-host board-ellipsize">{{ hostLabel }}</span>
      </template>
      <small v-else>{{ agent.state.replace('_', ' ') }}</small>
      <button class="icon-btn" style="margin-left:auto" :aria-label="'Actions for ' + title" aria-haspopup="menu"
        :aria-expanded="menuOpen" @pointerdown="menuOpen && $event.stopPropagation()" @click.stop="emit('menu', $event)">⋯</button>
    </div>
    <div class="task-top">
      <span class="status-dot" :class="'is-' + (agent.state === 'needs_input' ? 'attention' : agent.state === 'failed' ? 'error' : agent.state)" :title="agent.state.replace('_', ' ')"></span>
      <span class="task-title" :title="title"><BoardHighlight :text="title" :query="query" /></span>
    </div>
    <div class="board-pills" :class="{ full: density === 'Full' }">
      <button @click.stop="emit('copy', agent.model || agent.provider)" class="board-pill board-model" :title="'Copy model · ' + [agent.provider, agent.model, agent.thinking].filter(Boolean).join(' · ')">
        <ProviderIcon :provider="agent.provider" />
        <span class="board-ellipsize">{{ agent.model || agent.provider }}<template v-if="agent.thinking"> · {{ agent.thinking }}</template></span>
      </button>
      <template v-if="density !== 'Compact'">
        <button v-if="workspace?.branch" @click.stop="emit('copy', workspace.branch)" class="board-pill" :title="'Copy branch · ' + workspace.branch"><Icon name="branch" :size="12" /><span class="board-ellipsize"><BoardHighlight :text="workspace.branch" :query="query" /></span></button>
        <button v-if="directory" class="board-pill" :title="'Copy directory · ' + directory" @click.stop="emit('copy', directory)"><span class="board-ellipsize">{{ directory }}</span></button>
        <span v-if="workspace?.diffStat" class="board-pill board-diff" title="Changed lines">
          <span>+{{ workspace.diffStat.additions }}</span><span>−{{ workspace.diffStat.deletions }}</span>
        </span>
        <span v-for="label in workspace?.labels" :key="label" class="ws-label-pill" :class="{ 'board-ellipsize': density !== 'Full' }" :title="label">{{ label }}</span>
        <svg v-if="usage" class="board-context-ring" :class="'is-' + usage.tone" width="18" height="18" viewBox="0 0 18 18" role="img" :aria-label="`Context: ${usage.used} / ${usage.max} (${usage.percent}%)`">
          <title>{{ usage.used.toLocaleString() }} / {{ usage.max.toLocaleString() }} ({{ usage.percent }}%)</title>
          <circle cx="9" cy="9" r="7" fill="none" class="board-context-track" stroke-width="2" />
          <circle cx="9" cy="9" r="7" pathLength="100" fill="none" stroke="currentColor" stroke-width="2" :stroke-dasharray="`${Math.min(100, usage.ratio * 100)} 100`" transform="rotate(-90 9 9)" />
        </svg>
        <template v-if="density === 'Full'">
          <span v-if="agent.cwd && agent.cwd !== directory" class="board-pill">{{ agent.cwd }}</span>
          <span v-for="metric in agent.sessionMetrics" :key="metric.label" class="board-pill">{{ metric.label }} · {{ metric.value }}</span>
          <span v-if="usage" class="board-pill">Context {{ usage.percent }}%</span>
        </template>
      </template>
      <span v-if="elapsed" class="board-pill board-elapsed" aria-label="Turn elapsed" :title="'Running for ' + elapsed">{{ elapsed }}</span>
    </div>
    <div v-if="density !== 'Compact' && detail" class="task-detail" :class="{ 'is-error': agent.state === 'failed' }" :title="detail">{{ detail }}</div>
    <details v-if="density !== 'Compact' && children?.length" class="board-children" @click.stop>
      <summary class="board-pill">{{ children.length }} {{ children.length === 1 ? 'subagent' : 'subagents' }}</summary>
      <ul><li v-for="child in children" :key="child.agent.key">
        <button class="btn btn-ghost btn-sm board-ellipsize" :title="child.agent.state.replace('_', ' ')" @click="emit('select', child.agent.key)">{{ child.agent.title || 'Untitled session' }}</button>
      </li></ul>
    </details>
    <div class="task-actions" @click.stop>
      <button v-if="card.archived" class="btn btn-primary btn-sm" :disabled="busy || !card.archived.resumable" @click="emit('reopen')">Reopen</button>
      <template v-else>
        <template v-if="permission && permission.kind !== 'question'" :key="permission.id">
          <button class="btn btn-primary btn-sm" :disabled="busy" @click="emit('respond', permission, 'allow')">Allow</button>
          <button class="btn btn-outline btn-sm" :disabled="busy" @click="emit('respond', permission, 'deny')">Deny</button>
        </template>
        <button v-else-if="agent.state === 'needs_input'" class="btn btn-primary btn-sm" @click="emit('select', agent.key)">{{ permission ? 'Answer' : 'Details' }}</button>
        <button class="btn btn-outline btn-sm" @click="emit('open')">Open</button>
        <button v-if="agent.state === 'running'" class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('stop')"><Icon name="stop" :size="11" />Stop</button>
        <button v-if="agent.unread" class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('read')">Mark read</button>
        <button v-if="agent.state !== 'running' && agent.state !== 'needs_input'" class="btn btn-ghost btn-sm" :disabled="busy" @click="emit('archive')">Archive</button>
      </template>
    </div>
  </article>
</template>
<style scoped>
.full > *, .full .board-ellipsize { white-space: normal; overflow-wrap: anywhere; }
</style>
