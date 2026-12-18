<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from "vue";
import {
  cleanDispatchDisplayBody,
  dispatchReportPreview,
  formatOutcomeLabel,
  resolveLiveDispatch,
  shortDispatchId,
  singleOutcomeTone,
  type DispatchMessage,
  type DispatchOutcomeTone,
} from "./dispatch-updates.ts";
import { TIMELINE_CONTEXT } from "./timeline-display.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
  card: DispatchMessage;
  images?: string[];
  expanded: boolean;
  renderBody: (text: string) => string;
}>();
const emit = defineEmits<{ toggle: [expanded: boolean] }>();

const context = inject(TIMELINE_CONTEXT, null);

const liveDispatch = computed(() => resolveLiveDispatch(props.card, context?.value.dispatches?.value));

const openableKey = computed(() => {
  const d = liveDispatch.value;
  if (!d || !d.state || !d.workspaceTitle || !context?.value.openDispatch) return "";
  return `${d.targetHostId}:${d.targetAgentId}`;
});

const workspaceTitle = computed(() => {
  const title = liveDispatch.value?.workspaceTitle?.trim();
  return title && title !== props.card.project ? title : "";
});

function openTarget() {
  if (openableKey.value) context?.value.openDispatch?.(openableKey.value);
}

const iconName = computed(() => {
  if (props.card.kind === "check-in") return "clock";
  if (props.card.tone === "success") return "check";
  if (props.card.tone === "danger" || props.card.tone === "warn") return "alert";
  return "bot";
});

const statusBadges = computed<{ label: string; tone: DispatchOutcomeTone }[]>(() => {
  if (props.card.kind === "check-in") return [{ label: "Check-in", tone: "info" }];
  return props.card.outcomes.map((outcome) => ({
    label: formatOutcomeLabel(outcome),
    tone: singleOutcomeTone(outcome),
  }));
});

const cleanedBody = computed(() =>
  props.card.kind === "update"
    ? cleanDispatchDisplayBody(props.card.body)
    : { text: props.card.body, omittedImages: 0 },
);

const displayBody = computed(() => cleanedBody.value.text);
const omittedImages = computed(() => cleanedBody.value.omittedImages);

const emptyReport = computed(() =>
  props.card.kind === "update" && (!displayBody.value || displayBody.value === "No assistant text."),
);

const lineCount = computed(() => (displayBody.value ? displayBody.value.split("\n").length : 0));

const foldable = computed(() =>
  props.card.kind === "update"
  && !emptyReport.value
  && (displayBody.value.length > 360 || lineCount.value >= 7),
);

const folded = computed(() => foldable.value && !props.expanded);

const reportHint = computed(() => {
  if (!foldable.value || props.expanded) return "";
  return lineCount.value > 1 ? `${lineCount.value} lines` : `${displayBody.value.length} chars`;
});

const renderedBody = computed(() => {
  if (!displayBody.value || emptyReport.value) return "";
  return props.renderBody(folded.value ? dispatchReportPreview(displayBody.value) : displayBody.value);
});

const accessibleSummary = computed(() => {
  if (!folded.value) return "";
  const compact = displayBody.value.replace(/\s+/g, " ").trim();
  return compact.length > 180 ? compact.slice(0, 180).trimEnd() + "…" : compact;
});

const idCopied = ref(false);
let idTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(idTimer));
async function copyAgentId() {
  try {
    await navigator.clipboard.writeText(props.card.agentId);
    idCopied.value = true;
    clearTimeout(idTimer);
    idTimer = setTimeout(() => { idCopied.value = false; }, 1500);
  } catch {
    /* clipboard denied */
  }
}
</script>

<template>
  <article
    class="dispatch-card"
    :class="['dispatch-tone-' + card.tone, 'kind-' + card.kind]"
    :aria-label="card.kind === 'update' ? `Dispatch update for ${card.project}` : `Dispatch check-in for ${card.project}`"
  >
    <header class="dispatch-header">
      <span class="dispatch-icon" aria-hidden="true">
        <Icon :name="iconName" :size="15" />
      </span>
      <div class="dispatch-heading">
        <div class="dispatch-title-row">
          <span class="dispatch-kicker">{{ card.kind === "update" ? "Dispatch update" : "Dispatch check-in" }}</span>
          <span class="dispatch-sep" aria-hidden="true">·</span>
          <strong class="dispatch-project">{{ card.project }}</strong>
          <template v-if="workspaceTitle">
            <span class="dispatch-sep" aria-hidden="true">—</span>
            <span class="dispatch-workspace-title" :title="workspaceTitle">{{ workspaceTitle }}</span>
          </template>
        </div>
        <div class="dispatch-meta">
          <span class="dispatch-chip" :title="`Host: ${card.host}${card.platform ? ` (${card.platform})` : ''}`">
            <Icon name="server" :size="12" />
            <span>{{ card.host }}</span>
            <span v-if="card.platform" class="dispatch-platform">{{ card.platform }}</span>
          </span>
          <span v-if="card.kind === 'update' && card.branch" class="dispatch-chip is-mono" :title="`Branch: ${card.branch}`">
            <Icon name="branch" :size="12" />
            <span>{{ card.branch }}</span>
          </span>
          <span v-if="card.kind === 'update' && card.diff" class="dispatch-chip dispatch-diff is-mono" title="Diff stats">
            <span class="is-add">+{{ card.diff.additions }}</span>
            <span class="is-del">−{{ card.diff.deletions }}</span>
          </span>
          <span v-if="card.kind === 'update' && card.pr" class="dispatch-chip">
            <Icon name="git-pr" :size="12" />
            <span>#{{ card.pr.number }}</span>
            <span class="dispatch-pr-state">{{ card.pr.state }}</span>
            <span v-if="card.pr.checks" class="dispatch-pr-checks">· {{ card.pr.checks }}</span>
          </span>
          <span v-if="card.kind === 'check-in'" class="dispatch-chip is-mono">
            <Icon name="clock" :size="12" />
            <span>{{ card.elapsed }} elapsed</span>
          </span>
          <span v-if="omittedImages" class="dispatch-chip" :title="`${omittedImages} local image attachment${omittedImages === 1 ? '' : 's'} omitted from preview`">
            <Icon name="image" :size="12" />
            <span>{{ omittedImages }} {{ omittedImages === 1 ? "image" : "images" }}</span>
          </span>
          <button
            type="button"
            class="dispatch-chip dispatch-id is-mono"
            :aria-label="idCopied ? 'Copied agent ID' : `Copy agent ID ${card.agentId}`"
            :title="idCopied ? 'Copied agent ID' : `Agent ${card.agentId} · Workspace ${card.workspaceId} (click to copy agent ID)`"
            @click="copyAgentId"
          >
            <Icon :name="idCopied ? 'check' : 'bot'" :size="11" />
            <span>{{ idCopied ? "Copied" : shortDispatchId(card.agentId) }}</span>
          </button>
        </div>
      </div>
      <div class="dispatch-header-end">
        <span
          v-for="badge in statusBadges"
          :key="badge.label"
          class="dispatch-status"
          :class="'dispatch-tone-' + badge.tone"
        >
          <span class="dispatch-status-dot" aria-hidden="true"></span>
          <span>{{ badge.label }}</span>
        </span>
        <button
          v-if="openableKey"
          type="button"
          class="dispatch-open-btn"
          title="Open dispatched workspace"
          @click="openTarget"
        >
          <span>Open</span>
          <Icon name="external" :size="12" />
        </button>
      </div>
    </header>

    <div v-if="images?.length" class="dispatch-images">
      <div class="user-images">
        <a v-for="(url, index) in images" :key="url" :href="url" target="_blank" rel="noopener noreferrer">
          <img :src="url" :alt="`Attached image ${Number(index) + 1}`" loading="lazy" />
        </a>
      </div>
    </div>

    <div v-if="card.kind === 'update'" class="dispatch-card-body">
      <p v-if="emptyReport" class="dispatch-empty">
        {{ omittedImages ? `No worker report text (${omittedImages} local image ${omittedImages === 1 ? "attachment" : "attachments"} omitted).` : "No worker report text." }}
      </p>
      <template v-else>
        <p v-if="folded && accessibleSummary" class="dispatch-sr-only">{{ accessibleSummary }}</p>
        <div
          class="prose dispatch-prose"
          :class="{ 'is-folded': folded }"
          :inert="folded || undefined"
          v-html="renderedBody"
        ></div>
      </template>
    </div>

    <div v-else-if="card.body" class="dispatch-card-body is-checkin">
      <div class="prose dispatch-prose" v-html="renderedBody"></div>
    </div>

    <button
      v-if="foldable"
      type="button"
      class="dispatch-toggle"
      :aria-expanded="expanded"
      @click="emit('toggle', !expanded)"
    >
      <span class="dispatch-toggle-label">
        <Icon name="chevron" :size="13" class="dispatch-chevron" :class="{ 'is-open': expanded }" />
        <span>{{ expanded ? "Show less" : "Show full report" }}</span>
      </span>
      <span v-if="reportHint" class="dispatch-toggle-hint">{{ reportHint }}</span>
    </button>

    <footer v-if="card.kind === 'update' && card.siblings.length" class="dispatch-siblings">
      <span class="dispatch-siblings-label">Other active dispatches</span>
      <div class="dispatch-siblings-list">
        <span v-for="(sibling, index) in card.siblings" :key="index" class="dispatch-sibling-pill">
          <span class="dispatch-sibling-dot" :class="{ 'is-running': sibling.outcome === 'running' }" aria-hidden="true"></span>
          <template v-if="sibling.project">
            <span>{{ sibling.host }}</span>
            <span v-if="sibling.platform" class="dispatch-platform">{{ sibling.platform }}</span>
            <span class="dispatch-sep" aria-hidden="true">/</span>
            <strong>{{ sibling.project }}</strong>
            <span class="dispatch-sibling-outcome">{{ sibling.outcome }}</span>
          </template>
          <template v-else>{{ sibling.raw }}</template>
        </span>
      </div>
    </footer>
  </article>
</template>
