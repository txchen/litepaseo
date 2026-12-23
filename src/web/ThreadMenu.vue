<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from "vue";
import type { AgentSummary, WorkspaceLabelDef, WorkspaceSummary } from "../shared/wire.ts";
import { AUTO_TITLE } from "./auto-title.ts";
import Icon from "./Icon.vue";
import ResultPreview from "./ResultPreview.vue";
import { buildMarkerChoices, type MarkerChoice } from "./thread-markers.ts";
import { useMenu } from "./use-menu.ts";

// The thread actions Paseo's sidebar offers: rename, pin, unread/read, mark, archive.
const autoTitle = inject(AUTO_TITLE, computed(() => null));
const props = defineProps<{
  thread: WorkspaceSummary;
  hostLabels?: WorkspaceLabelDef[];
  canReopen?: boolean;
  previewAgent?: AgentSummary;
  agent?: AgentSummary | null;
  x: number;
  y: number;
}>();
const emit = defineEmits<{
  close: [];
  archivedAgents: [thread: WorkspaceSummary];
  rename: [thread: WorkspaceSummary];
  renameAgent: [agent: AgentSummary];
  pin: [thread: WorkspaceSummary, pinned: boolean];
  unread: [thread: WorkspaceSummary];
  read: [thread: WorkspaceSummary];
  mark: [thread: WorkspaceSummary, marker: MarkerChoice | null];
  fork: [thread: WorkspaceSummary];
  selectMultiple: [thread: WorkspaceSummary];
  archive: [thread: WorkspaceSummary];
}>();

const element = ref<HTMLElement | null>(null);
const pickingMark = ref(false);
const currentMarker = computed(() => props.thread.labels?.[0] ?? null);
const markerChoices = computed<MarkerChoice[]>(() => buildMarkerChoices(props.hostLabels ?? []));

function pick(fn: () => void) {
  fn();
  emit("close");
}
const { position } = useMenu(element, { x: props.x, y: props.y }, () => emit("close"));

watch(pickingMark, () => {
  void nextTick(() => {
    const el = element.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    position.value = {
      left: Math.max(8, Math.min(position.value.left, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(position.value.top, window.innerHeight - rect.height - 8)),
    };
    el.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
  });
});
</script>

<template>
  <div
    ref="element"
    class="menu"
    role="menu"
    :aria-label="'Actions for ' + thread.name"
    :style="{ left: position.left + 'px', top: position.top + 'px' }"
  >
    <template v-if="pickingMark">
      <button role="menuitem" class="menu-back" @click="pickingMark = false">
        <Icon name="back" :size="14" />Mark as
      </button>
      <div class="menu-sep"></div>
      <button role="menuitem" @click="pick(() => emit('mark', thread, null))">
        <Icon :name="!currentMarker ? 'check' : 'close'" :size="14" />None
      </button>
      <button v-for="m in markerChoices" :key="m.name" role="menuitem" @click="pick(() => emit('mark', thread, m))">
        <span class="label-dot" :class="'lc-' + m.color"></span>
        <span class="truncate">{{ m.name }}</span>
        <Icon v-if="currentMarker?.toLowerCase() === m.name.toLowerCase()" name="check" :size="14" />
      </button>
    </template>
    <template v-else>
      <div class="menu-title">{{ thread.name }}</div>
      <ResultPreview v-if="previewAgent" :agent="previewAgent" :thread="thread" />
      <button role="menuitem" @click="pick(() => emit('rename', thread))"><Icon name="edit" :size="14" />{{ agent ? "Rename workspace…" : "Rename…" }}</button>
      <button v-if="canReopen" role="menuitem" @click="pick(() => emit('archivedAgents', thread))"><Icon name="archive" :size="14" />Archived agents…</button>
      <button v-if="agent" role="menuitem" @click="pick(() => emit('renameAgent', agent!))"><Icon name="edit" :size="14" />Rename session…</button>
      <button v-if="agent && autoTitle" type="button" role="menuitem" @click="pick(() => autoTitle?.(agent!))"><Icon name="edit" :size="14" />Auto title session</button>
      <button role="menuitem" @click="pick(() => emit('pin', thread, !thread.pinnedAt))">
        <Icon name="pin" :size="14" />{{ thread.pinnedAt ? "Unpin" : "Pin to top" }}
      </button>
      <button role="menuitem" @click="pickingMark = true">
        <Icon name="layers" :size="14" />
        <span class="grow">Mark as</span>
        <span v-if="currentMarker" class="menu-current truncate">{{ currentMarker }}</span>
        <Icon name="chevron" :size="13" />
      </button>
      <button v-if="thread.unread" role="menuitem" @click="pick(() => emit('read', thread))">
        <Icon name="check" :size="14" />Mark as read
      </button>
      <button v-else role="menuitem" @click="pick(() => emit('unread', thread))">
        <Icon name="dot" :size="14" />Mark as unread
      </button>
      <button role="menuitem" @click="pick(() => emit('fork', thread))"><Icon name="branch" :size="14" />Fork conversation…</button>
      <button role="menuitem" @click="pick(() => emit('selectMultiple', thread))"><Icon name="list" :size="14" />Select…</button>
      <div class="menu-sep"></div>
      <button role="menuitem" class="menu-danger" @click="pick(() => emit('archive', thread))">
        <Icon name="archive" :size="14" />Archive…
      </button>
    </template>
  </div>
</template>

<style scoped>
.menu { max-width: calc(100vw - 16px); max-height: calc(100dvh - 16px); overflow: auto; }
.menu-back { font-weight: 600; color: var(--fg-muted); }
.grow { flex: 1; text-align: left; }
.truncate { flex: 1; min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; text-align: left; }
.menu-current { max-width: 72px; font-size: 11px; color: var(--fg-muted); text-align: right; flex: none; }
.label-dot { flex: none; width: 8px; height: 8px; border-radius: 999px; background: var(--label-color, var(--accent)); }
</style>
