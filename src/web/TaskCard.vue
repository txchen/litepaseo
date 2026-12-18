<script setup lang="ts">
import { computed } from "vue";
import type { AgentSummary, BoardCard } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { cardExcerpt, formatLiveStatus, type TaskLiveStatus } from "./tasks.ts";
import { relativeAge } from "./timeline-display.ts";

const props = defineProps<{
  card: BoardCard;
  activeTag: string;
  agent: AgentSummary | null;
  agentStatus: TaskLiveStatus | null;
  botTitle: string | null;
  botAvailable: boolean;
  botStatus: TaskLiveStatus | null;
  botEnabled: boolean;
  busy: boolean;
  dragging: boolean;
  dropBefore: boolean;
  now: number;
}>();

const emit = defineEmits<{
  openTask: [];
  filterTag: [tag: string];
  openAgent: [];
  openBot: [];
  startInBot: [];
  unlinkBot: [];
  unlinkAgent: [];
  dragStart: [event: DragEvent];
  dragEnd: [];
}>();

const excerpt = computed(() => cardExcerpt(props.card));
const age = computed(() => {
  const ts = props.card.updatedAt ?? props.card.createdAt;
  return ts ? relativeAge(ts, props.now) : "";
});
const attention = computed(
  () => props.agentStatus?.tone === "attention" || (props.botAvailable && props.botStatus?.tone === "attention"),
);
const errored = computed(
  () => !attention.value && (props.agentStatus?.tone === "error" || (props.botAvailable && props.botStatus?.tone === "error")),
);
const hasFooter = computed(
  () => !!(props.card.comments?.length || age.value || (!props.card.botWorkspaceId && props.botEnabled && props.card.column !== "Done")),
);
</script>

<template>
  <article
    class="card task-board-card"
    :class="{
      'is-dragging': dragging,
      'is-drop-before': dropBefore,
      'is-attention': attention,
      'is-error': errored,
    }"
    :data-task-id="card.id"
    :draggable="!busy"
    @dragstart="emit('dragStart', $event)"
    @dragend="emit('dragEnd')"
  >
    <button type="button" class="task-card-open" :aria-label="'Open task ' + card.title" @click="emit('openTask')">
      <span class="task-card-title">{{ card.title }}</span>
      <span v-if="excerpt" class="task-card-excerpt">{{ excerpt }}</span>
    </button>

    <div v-if="card.tags?.length" class="plan-tags">
      <button
        v-for="tag in card.tags"
        :key="tag"
        type="button"
        class="plan-tag"
        :aria-pressed="activeTag === tag.toLowerCase()"
        @click="emit('filterTag', tag)"
      >
        {{ tag }}
      </button>
    </div>

    <div v-if="card.botWorkspaceId || card.agentId" class="task-links">
      <div v-if="card.botWorkspaceId" class="task-link-row">
        <button
          type="button"
          class="task-live-link"
          :class="botAvailable && botStatus ? 'tone-' + botStatus.tone : 'tone-muted'"
          :aria-label="'Open in Bot: ' + (botTitle || 'Bot thread')"
          :title="botTitle || 'Bot thread'"
          @click="emit('openBot')"
        >
          <Icon name="bot" :size="14" />
          <span class="card-link-name">{{ botTitle || "Bot thread" }}</span>
          <span v-if="botAvailable && botStatus && botStatus.tone !== 'idle'" class="task-live-badge" :class="'is-' + botStatus.tone">
            <span class="task-live-dot"></span>{{ formatLiveStatus(botStatus, now) }}
          </span>
        </button>
        <button
          v-if="!botAvailable"
          type="button"
          class="icon-btn task-unlink-btn"
          aria-label="Unlink Bot thread"
          title="Unlink Bot thread"
          :disabled="busy"
          @click="emit('unlinkBot')"
        >
          <Icon name="close" :size="13" />
        </button>
      </div>

      <div v-if="card.agentId" class="task-link-row">
        <button
          v-if="agent"
          type="button"
          class="task-live-link"
          :class="agentStatus ? 'tone-' + agentStatus.tone : ''"
          :title="'Open ' + (agent.title || agent.id)"
          @click="emit('openAgent')"
        >
          <Icon name="chat" :size="13" />
          <span class="card-link-name">{{ agent.title || agent.provider }}</span>
          <span v-if="agentStatus && agentStatus.tone !== 'idle'" class="task-live-badge" :class="'is-' + agentStatus.tone">
            <span class="task-live-dot"></span>{{ formatLiveStatus(agentStatus, now) }}
          </span>
          <span
            v-if="agentStatus?.diffStat && (agentStatus.diffStat.additions || agentStatus.diffStat.deletions)"
            class="task-live-diff"
          >
            <span class="add">+{{ agentStatus.diffStat.additions }}</span>
            <span class="remove">−{{ agentStatus.diffStat.deletions }}</span>
          </span>
          <span v-if="agentStatus?.pullRequest?.number" class="task-live-pr">#{{ agentStatus.pullRequest.number }}</span>
        </button>
        <template v-else>
          <span class="subtle small task-unavailable">Conversation unavailable</span>
          <button
            type="button"
            class="icon-btn task-unlink-btn"
            aria-label="Unlink conversation"
            title="Unlink conversation"
            :disabled="busy"
            @click="emit('unlinkAgent')"
          >
            <Icon name="close" :size="13" />
          </button>
        </template>
      </div>
    </div>

    <div v-if="hasFooter" class="task-card-foot">
      <button
        v-if="card.comments?.length"
        type="button"
        class="task-meta-btn"
        :title="card.comments.length + ' comments'"
        @click="emit('openTask')"
      >
        <Icon name="chat" :size="12" />{{ card.comments.length }}
      </button>
      <span v-if="age" class="task-age">{{ age }}</span>
      <button
        v-if="!card.botWorkspaceId && botEnabled && card.column !== 'Done'"
        type="button"
        class="btn btn-sm btn-ghost task-start-btn"
        :disabled="busy"
        @click="emit('startInBot')"
      >
        <Icon name="bot" :size="13" />Start in Bot
      </button>
    </div>
  </article>
</template>
