<script lang="ts">
export type BotThreadAction = "pin" | "rename" | "auto-title" | "fork" | "read" | "unread" | "archive" | "delete" | "new-folder";
</script>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { BotFolder, BotThread, WorkspaceLabelDef } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import { buildMarkerChoices, type MarkerChoice } from "./thread-markers.ts";
import { useMenu } from "./use-menu.ts";

const props = defineProps<{
  thread: BotThread;
  folders: BotFolder[];
  hostLabels: WorkspaceLabelDef[];
  autoTitleReady: boolean;
  hasAgent: boolean;
  unread: boolean;
  at: { x: number; y: number };
}>();
const emit = defineEmits<{
  close: [];
  pick: [action: BotThreadAction, thread: BotThread];
  move: [thread: BotThread, folderId: string | null];
  mark: [thread: BotThread, marker: MarkerChoice | null];
}>();

const element = ref<HTMLElement | null>(null);
const subview = ref<"main" | "folder" | "mark">("main");
const { position } = useMenu(element, props.at, () => emit("close"));

const currentMarker = computed(() => props.thread.labels?.[0] ?? null);

/** Preset markers (reusing existing host label casing/color if already defined) plus any extra host labels. */
const markerChoices = computed<MarkerChoice[]>(() => buildMarkerChoices(props.hostLabels));

watch(subview, () => {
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

function pick(action: BotThreadAction) {
  emit("close");
  emit("pick", action, props.thread);
}
function moveTo(folderId: string | null) {
  emit("close");
  emit("move", props.thread, folderId);
}
function chooseMarker(marker: MarkerChoice | null) {
  emit("close");
  emit("mark", props.thread, marker);
}
</script>

<template>
  <div ref="element" class="menu" role="menu" :aria-label="'Actions for ' + thread.title"
    :style="{ left: position.left + 'px', top: position.top + 'px' }">
    <template v-if="subview === 'folder'">
      <button role="menuitem" class="menu-back" @click="subview = 'main'">
        <Icon name="back" :size="14" />Move to folder
      </button>
      <div class="menu-sep"></div>
      <button role="menuitem" @click="moveTo(null)">
        <Icon :name="!thread.folderId ? 'check' : 'close'" :size="14" />Unfiled
      </button>
      <button v-for="folder in folders" :key="folder.id" role="menuitem" @click="moveTo(folder.id)">
        <Icon :name="thread.folderId === folder.id ? 'check' : 'folder'" :size="14" />
        <span class="truncate">{{ folder.name }}</span>
      </button>
      <div class="menu-sep"></div>
      <button role="menuitem" @click="pick('new-folder')">
        <Icon name="plus" :size="14" />New folder…
      </button>
    </template>
    <template v-else-if="subview === 'mark'">
      <button role="menuitem" class="menu-back" @click="subview = 'main'">
        <Icon name="back" :size="14" />Mark as
      </button>
      <div class="menu-sep"></div>
      <button role="menuitem" @click="chooseMarker(null)">
        <Icon :name="!currentMarker ? 'check' : 'close'" :size="14" />None
      </button>
      <button v-for="m in markerChoices" :key="m.name" role="menuitem" @click="chooseMarker(m)">
        <span class="label-dot" :class="'lc-' + m.color"></span>
        <span class="truncate">{{ m.name }}</span>
        <Icon v-if="currentMarker?.toLowerCase() === m.name.toLowerCase()" name="check" :size="14" />
      </button>
    </template>
    <template v-else>
      <div class="menu-title">{{ thread.title }}</div>
      <button role="menuitem" @click="pick('pin')"><Icon name="pin" :size="14" />{{ thread.pinned ? 'Unpin' : 'Pin' }}</button>
      <button role="menuitem" @click="subview = 'folder'">
        <Icon name="folder" :size="14" />
        <span class="grow">Move to folder</span>
        <Icon name="chevron" :size="13" />
      </button>
      <button role="menuitem" @click="subview = 'mark'">
        <Icon name="layers" :size="14" />
        <span class="grow">Mark as</span>
        <span v-if="currentMarker" class="menu-current truncate">{{ currentMarker }}</span>
        <Icon name="chevron" :size="13" />
      </button>
      <button role="menuitem" @click="pick('rename')"><Icon name="edit" :size="14" />Rename…</button>
      <button v-if="autoTitleReady" role="menuitem" :disabled="!hasAgent" @click="pick('auto-title')"><Icon name="sparkle" :size="14" />Auto-title</button>
      <button role="menuitem" :disabled="!hasAgent" @click="pick('fork')"><Icon name="branch" :size="14" />Fork…</button>
      <button v-if="unread" role="menuitem" @click="pick('read')"><Icon name="check" :size="14" />Mark read</button>
      <button v-else role="menuitem" @click="pick('unread')"><Icon name="dot" :size="14" />Mark unread</button>
      <div class="menu-sep"></div>
      <button role="menuitem" @click="pick('archive')"><Icon name="archive" :size="14" />Archive</button>
      <button role="menuitem" class="menu-danger" @click="pick('delete')"><Icon name="trash" :size="14" />Delete</button>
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
