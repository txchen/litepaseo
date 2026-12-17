<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import type { Api } from "./use-api.ts";
import { confirmAction } from "./confirm.ts";
import { loadMarkstream, markstream } from "./markstream-loader.ts";
import Icon from "./Icon.vue";

interface Entry { name: string; kind: "directory" | "file"; path: string }
interface Document { path: string; content: string; modifiedAt: string; revision?: string }
interface Commit { sha: string; shortSha: string; subject: string; files: { path: string }[] }
interface Hunk { oldStart: number; newStart: number; lines: { type: string; content: string }[] }
const props = defineProps<{ api: Api }>();
const emit = defineEmits<{ close: [] }>();
const files = ref(new Map<string, Entry[]>());
const quick = ["AGENTS.md", "projects.md", "workflows/dispatch.md", "projects/README.md"];
const file = shallowRef<Document | null>(null);
const content = ref(""), editing = ref(false), conflict = ref(false), includeLocal = ref(false);
const busy = ref(false), message = ref(""), error = ref("");
const commits = shallowRef<Commit[] | null>(null), hunks = shallowRef<Hunk[]>([]);
const diffPath = ref("");
const createPath = ref(""), createKind = ref<"file" | "directory">("file");
const dirty = computed(() => !!file.value && file.value.content !== content.value);
const tree = computed(() => {
  const rows: Entry[] = [];
  function visit(path: string) {
    for (const entry of files.value.get(path) ?? []) {
      rows.push(entry);
      if (entry.kind === "directory") visit(entry.path);
    }
  }
  visit(".");
  return rows;
});
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  message.value = error.value = "";
  try { await fn(); } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
function query(path: string) { return `?path=${encodeURIComponent(path)}&includeLocal=${Number(includeLocal.value)}`; }
async function list(path: string) {
  const { entries }: { entries: Entry[] } = await props.api("/bot/files" + query(path));
  files.value.set(path, entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)));
}
function discard() {
  return !dirty.value || confirmAction({ title: "Discard unsaved changes?", confirmLabel: "Discard", danger: true });
}
async function read(path: string) {
  const data: Document = await props.api("/bot/file" + query(path));
  file.value = data;
  content.value = data.content;
  editing.value = conflict.value = false;
  commits.value = null;
}
let initialTree: Promise<void> | undefined, openSeq = 0;
async function open(path: string, directory = false) {
  const seq = ++openSeq;
  await initialTree;
  if (seq !== openSeq || !await discard()) return;
  await run(async () => {
    if (directory) {
      await list(path);
      file.value = commits.value = null;
      let parent = ".";
      for (const part of path.split("/")) {
        if (!files.value.has(parent)) await list(parent);
        parent = parent === "." ? part : `${parent}/${part}`;
      }
    } else await read(path);
  });
}
async function home() {
  if (!await discard()) return;
  file.value = commits.value = null;
  error.value = message.value = "";
}
function save() {
  const current = file.value;
  if (!current) return;
  void run(async () => {
    try {
      const result = await props.api("/bot/file", "PUT", { path: current.path, content: content.value,
        expectedModifiedAt: current.modifiedAt, expectedRevision: current.revision });
      file.value = { ...current, content: content.value, modifiedAt: result.modifiedAt, revision: result.revision };
      editing.value = conflict.value = false;
      message.value = "Saved";
    } catch (e) {
      conflict.value = (e as { status?: number }).status === 409;
      throw e;
    }
  });
}
function create() {
  void run(async () => {
    const path = createPath.value.trim();
    await props.api("/bot/files", "POST", { kind: createKind.value, path });
    createPath.value = "";
    const parts = path.split("/");
    parts.pop();
    await list(parts.join("/") || ".");
    if (createKind.value === "file") { await read(path); editing.value = true; }
  });
}
function history() {
  void run(async () => {
    commits.value = (await props.api("/bot/git/commits")).commits;
    diffPath.value = "";
  });
}
function diff(sha: string, path: string) {
  void run(async () => {
    const result = await props.api(`/bot/git/diff?sha=${encodeURIComponent(sha)}&path=${encodeURIComponent(path)}`);
    diffPath.value = sha + path;
    hunks.value = result.file?.hunks ?? [];
  });
}
function sync() {
  void run(async () => {
    await props.api("/bot/sync-projects", "POST", {}, 120_000);
    message.value = "Synced projects.md";
  });
}
onMounted(() => { void loadMarkstream(); initialTree = run(() => list(".")); });
watch(includeLocal, () => { files.value.clear(); void run(() => list(".")); });
defineExpose({ open, discard });
</script>

<template>
  <aside class="knowledge">
    <header>
      <button v-if="file || commits" class="icon-btn" aria-label="Back to knowledge files" :disabled="busy" @click="home"><Icon name="back" :size="16" /></button>
      <strong>{{ file?.path ?? (commits ? 'Git history' : 'Knowledge') }}</strong><span class="grow"></span>
      <button class="icon-btn" aria-label="Close knowledge" @click="emit('close')"><Icon name="close" :size="16" /></button>
    </header>
    <p v-if="error" role="alert" class="setting-note is-error">{{ error }}</p>
    <p v-if="message || busy" role="status" class="row-sub">{{ busy ? 'Working…' : message }}</p>
    <template v-if="file">
      <div class="actions">
        <button v-if="!file.path.toLowerCase().split('/').includes('.local')" class="btn btn-sm" @click="editing = !editing">{{ editing ? 'Preview' : 'Edit' }}</button>
        <button v-if="dirty" class="btn btn-sm btn-primary" :disabled="busy || conflict" @click="save">Save</button>
        <button class="btn btn-sm" :disabled="busy" @click="open(file.path)">Reload</button>
      </div>
      <p v-if="conflict" class="row-sub">Your edits are still here. Copy them before reloading the host version.</p>
      <textarea v-if="editing" v-model="content" :disabled="busy" aria-label="Knowledge file contents" spellcheck="false"></textarea>
      <section v-else class="preview">
        <component :is="markstream" v-if="markstream && /\.md$/i.test(file.path)" :content="content" final />
        <pre v-else>{{ content }}</pre>
      </section>
    </template>
    <section v-else-if="commits" class="preview">
      <p v-if="!commits.length" class="row-sub">No Git history. You can ask the Bot to initialize Git in chat.</p>
      <details v-for="c in commits" :key="c.sha">
        <summary>{{ c.shortSha }} · {{ c.subject }}</summary>
        <template v-for="f in c.files" :key="f.path">
          <button class="side-row" @click="diff(c.sha, f.path)">{{ f.path }}</button>
          <pre v-if="diffPath === c.sha + f.path"><template v-for="(h, i) in hunks" :key="i">@@ -{{ h.oldStart }} +{{ h.newStart }} @@
<span v-for="(line, j) in h.lines" :key="j" :class="line.type">{{ line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ' }}{{ line.content }}
</span></template></pre>
        </template>
      </details>
    </section>
    <template v-else>
      <div class="actions"><button class="btn btn-sm" :disabled="busy" @click="sync">Sync projects.md</button><button class="btn btn-sm" :disabled="busy" @click="history">Git history</button></div>
      <section class="preview">
        <p class="side-label">Pinned</p>
        <button v-for="p in quick" :key="p" class="side-row" @click="open(p)"><Icon name="pin" :size="13" />{{ p }}</button>
        <div class="actions"><span class="side-label">Files</span><span class="grow"></span><label><input v-model="includeLocal" type="checkbox" :disabled="busy" /> Show scratch</label>
          <button class="icon-btn" aria-label="Refresh files" @click="run(() => list('.'))"><Icon name="refresh" :size="14" /></button></div>
        <button v-for="entry in tree" :key="entry.path" class="side-row" :style="{ paddingLeft: 12 * entry.path.split('/').length + 'px' }"
          @click="entry.kind === 'file' ? open(entry.path) : files.has(entry.path) ? files.delete(entry.path) : run(() => list(entry.path))">
          <Icon :name="entry.kind === 'file' ? 'file' : 'folder'" :size="14" />{{ entry.name }}
        </button>
      </section>
      <form @submit.prevent="create">
        <select v-model="createKind" aria-label="New entry type"><option value="file">File</option><option value="directory">Folder</option></select>
        <input v-model="createPath" placeholder="Relative path" required aria-label="Relative path" />
        <button class="btn btn-sm" :disabled="busy">Create</button>
      </form>
    </template>
  </aside>
</template>

<style scoped>
.knowledge { display: flex; flex-direction: column; width: min(36%, 540px); min-width: 280px; gap: 10px; padding: 0 12px 12px; font-size: 13px; background: var(--surface-1); border-left: 1px solid var(--border); }
header, .actions, form { display: flex; align-items: center; gap: 6px; }
.actions { flex-wrap: wrap; }
header { min-height: 44px; border-bottom: 1px solid var(--border); }
strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
form input { flex: 1; min-width: 0; }
.preview, textarea { flex: 1; min-height: 0; overflow: auto; }
textarea, pre { font: 13px/1.6 var(--mono, monospace); white-space: pre-wrap; overflow-wrap: anywhere; }
textarea { resize: none; width: 100%; }
summary { padding: 8px 0; cursor: pointer; }
.add { color: var(--hl-add); }
.remove { color: var(--hl-del); }
@media (max-width: 760px) { .knowledge { width: 100%; min-width: 0; } }
</style>
