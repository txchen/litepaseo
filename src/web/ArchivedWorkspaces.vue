<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { ArchivedWorkspaceSummary, HostState } from "../shared/wire.ts";
import Icon from "./Icon.vue";
import ProviderIcon from "./ProviderIcon.vue";
import { useDialog } from "./use-dialog.ts";

const props = defineProps<{
  hosts: HostState[];
  scope?: { hostId: string; workspaceId: string };
  api: (path: string, method?: string, body?: unknown, timeout?: number) => Promise<any>;
}>();
const emit = defineEmits<{
  close: [];
  reopened: [key: string];
  restored: [hostId: string, workspaceId: string];
}>();

const sheet = ref<HTMLElement | null>(null);
useDialog(sheet, () => emit("close"));

const title = computed(() => props.scope ? "Archived agents" : "Archived workspaces");
const query = ref("");
const items = ref<ArchivedWorkspaceSummary[]>([]);
const loading = ref(false);
const error = ref("");
const restoring = ref<string | null>(null);

const hostLabels = computed(() => new Map(props.hosts.map((h) => [h.id, h.label])));

async function load() {
  loading.value = true;
  error.value = "";
  const scope = props.scope;
  const connected = props.hosts.filter(h => h.state === "connected" && (!scope || h.id === scope.hostId));
  try {
    const results = await Promise.allSettled(
      connected.map((h) => {
        const qs = query.value.trim() ? `?q=${encodeURIComponent(query.value.trim())}` : "";
        const path = scope ? `workspaces/${encodeURIComponent(scope.workspaceId)}/archived-agents` : "archived-workspaces";
        return props.api(`/hosts/${encodeURIComponent(h.id)}/${path}${qs}`) as Promise<ArchivedWorkspaceSummary[]>;
      }),
    );
    const merged: ArchivedWorkspaceSummary[] = [];
    for (const r of results) {
      if (r.status === "rejected") error.value = "Some archives could not be loaded.";
      if (r.status === "fulfilled" && Array.isArray(r.value)) merged.push(...r.value);
    }
    merged.sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
    items.value = merged;
  } catch (e) {
    error.value = (e as Error).message || "Could not load archived workspaces.";
  } finally {
    loading.value = false;
  }
}

async function restore(item: ArchivedWorkspaceSummary) {
  if (!item.workspaceId || restoring.value) return;
  const key = `${item.hostId}:${item.id}`;
  restoring.value = key;
  error.value = "";
  try {
    const base = `/hosts/${encodeURIComponent(item.hostId)}/workspaces/${encodeURIComponent(item.workspaceId)}`;
    if (props.scope) {
      const { key } = await props.api(`${base}/archived-agents/${encodeURIComponent(item.id)}/restore`, "POST", {}, 120_000);
      emit("reopened", key);
      return;
    }
    await props.api(base + "/restore", "POST", {});
    items.value = items.value.filter((x) => !(x.hostId === item.hostId && x.workspaceId === item.workspaceId));
    emit("restored", item.hostId, item.workspaceId);
  } catch (e) {
    error.value = (e as Error).message || "Could not restore workspace.";
  } finally {
    restoring.value = null;
  }
}

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return Math.round(s / 60) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}

onMounted(() => void load());
</script>

<template>
  <div class="overlay" @mousedown.self="emit('close')">
    <section ref="sheet" class="sheet archived-sheet" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
      <header class="sheet-head">
        <h2>{{ title }}</h2>
        <button type="button" class="icon-btn" aria-label="Close" @click="emit('close')"><Icon name="close" :size="16" /></button>
      </header>
      <div class="archived-search">
        <form @submit.prevent="load">
          <input v-model="query" type="search" :placeholder="'Search ' + title.toLowerCase() + '…'" maxlength="200" :aria-label="'Search ' + title.toLowerCase()" />
          <button type="submit" class="btn btn-sm btn-outline" :disabled="loading">{{ loading ? "Loading…" : "Search" }}</button>
        </form>
      </div>
      <p v-if="error" class="setting-note is-error" role="alert">{{ error }}</p>
      <div class="archived-list">
        <p v-if="loading && !items.length" class="subtle archived-empty"><span class="spinner spinner-sm"></span> Loading {{ title.toLowerCase() }}…</p>
        <p v-else-if="!items.length" class="subtle archived-empty">No {{ title.toLowerCase() }} found.</p>
        <div v-for="item in items" :key="item.hostId + ':' + item.id" class="archived-row">
          <ProviderIcon v-if="item.provider" :provider="item.provider" />
          <div class="grow">
            <div class="row-title">{{ item.name }}</div>
            <div class="row-sub">
              {{ item.project }}<template v-if="item.branch"> · {{ item.branch }}</template>
              <template v-if="hosts.length > 1"> · {{ hostLabels.get(item.hostId) || item.hostId }}</template>
              · archived {{ ago(item.archivedAt) }}
            </div>
          </div>
          <button
            v-if="item.workspaceId"
            type="button"
            class="btn btn-sm btn-outline"
            :disabled="!!restoring || item.resumable === false"
            @click="restore(item)"
          >
            <Icon name="undo" :size="13" />{{ item.resumable === false ? "Unavailable" : restoring === item.hostId + ':' + item.id ? "Restoring…" : scope ? "Reopen" : "Restore" }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
