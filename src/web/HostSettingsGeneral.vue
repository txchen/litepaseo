<script setup lang="ts">
import { DEFAULT_DAEMON_TOOL_GROUPS } from "@getpaseo/protocol/messages";
import { computed } from "vue";
import type { Draft } from "./host-settings-form.ts";

/** Host settings · General: behaviour toggles and the prompts added to every agent. Edits the draft in place. */
const props = defineProps<{ draft: Draft; features: Record<string, boolean> }>();

/** [key, title, description, feature gate]: gated settings show only on hosts that support them. */
const flags: [string, string, string, string][] = [
  ["idleRuntimeCleanup", "Release idle agents", "Free memory held by idle agents that can be resumed later.", "idleRuntimeCleanupSetting"],
  ["resumeOnStartup", "Resume agents after restart", "Continue interrupted agents when the daemon starts.", "resumeOnStartupSetting"],
  ["autoArchiveAfterMerge", "Archive merged workspaces", "Archive a workspace once its changes are merged.", ""],
  ["enableTerminalAgentHooks", "Terminal agent hooks", "Track supported agents launched from terminals.", ""],
  ["pluginsEnabled", "Host plugins", "Run the plugins configured on this host.", "plugins"],
];
const shownFlags = computed(() => {
  const v = props.draft.values ?? {};
  return flags.filter(([key, , , gate]) => (gate ? props.features[gate] : key in v));
});
function setTool(key: string, enabled: boolean) {
  const tools = props.draft.values.tools ??= { enabled: true };
  if (key === "enabled") tools.enabled = enabled;
  else (tools.groups ??= {})[key] = enabled;
}
</script>

<template>
  <h2 id="hs-general" class="section-label">General</h2>
  <div class="card">
    <label v-for="[key, title, hint] in shownFlags" :key="key" class="card-row switch-row">
      <div class="grow">
        <div class="row-title">{{ title }}</div>
        <div class="row-sub">{{ hint }}</div>
      </div>
      <input v-model="draft.values[key]" type="checkbox" class="switch" :aria-label="title" />
    </label>
    <template v-if="features.daemonToolsConfig">
      <label class="card-row switch-row">
        <div class="grow"><div class="row-title">Agent tools</div><div class="row-sub">Offer enabled Paseo tools to agents on this host.</div></div>
        <input type="checkbox" class="switch" aria-label="Agent tools" :checked="draft.values.tools?.enabled ?? true" @change="setTool('enabled', ($event.target as HTMLInputElement).checked)" />
      </label>
      <label v-for="(fallback, group) in DEFAULT_DAEMON_TOOL_GROUPS" :key="group" class="card-row switch-row tool-group-row">
        <div class="grow"><div class="row-title">{{ { orchestration: 'Orchestration', schedules: 'Schedules', changeRequests: 'Change requests', browser: 'Browser' }[group] }}</div><div class="row-sub">{{ { orchestration: 'Start and manage other agents.', schedules: 'Create and manage scheduled agent runs.', changeRequests: 'Create and manage workspace change requests.', browser: 'Automate a browser on this host.' }[group] }}</div></div>
        <input type="checkbox" class="switch" :aria-label="group" :disabled="draft.values.tools?.enabled === false" :checked="draft.values.tools?.groups?.[group] ?? fallback" @change="setTool(group, ($event.target as HTMLInputElement).checked)" />
      </label>
    </template>
    <label v-if="!features.daemonToolsConfig && draft.values.mcp" class="card-row switch-row">
      <div class="grow">
        <div class="row-title">Paseo orchestration tools</div>
        <div class="row-sub">Give agents Paseo's tools for starting and managing other agents.</div>
      </div>
      <input v-model="draft.values.mcp.injectIntoAgents" type="checkbox" class="switch" aria-label="Paseo orchestration tools" />
    </label>
    <label v-if="!features.daemonToolsConfig && draft.values.browserTools" class="card-row switch-row">
      <div class="grow">
        <div class="row-title">Browser tools</div>
        <div class="row-sub">Let agents automate a browser on this host.</div>
      </div>
      <input v-model="draft.values.browserTools.enabled" type="checkbox" class="switch" aria-label="Browser tools" />
    </label>
    <label v-if="draft.values.usage" class="card-row switch-row">
      <div class="grow">
        <div class="row-title">Provider usage</div>
        <div class="row-sub">Collect usage limits from providers for the usage panel.</div>
      </div>
      <input v-model="draft.values.usage.enabled" type="checkbox" class="switch" aria-label="Provider usage" />
    </label>
  </div>
  <div class="card form-card">
    <label class="field">
      <span>Additional system instructions</span>
      <textarea v-model="draft.values.appendSystemPrompt" rows="4" placeholder="Appended to every agent's instructions on this host"></textarea>
    </label>
    <label v-if="features.resumeOnStartupSetting" class="field">
      <span>Restart recovery prompt</span>
      <textarea v-model="draft.values.resumePrompt" rows="2" placeholder="Sent to agents resumed after a restart"></textarea>
    </label>
  </div>
</template>

<style scoped>
.tool-group-row { padding-left: 2rem; }
</style>
