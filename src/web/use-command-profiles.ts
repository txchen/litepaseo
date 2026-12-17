import { computed, ref, watch, type Ref } from "vue";
import type { AgentSummary, HostState } from "../shared/wire.ts";
import type { CommandAction } from "./CommandCenter.vue";
import { agentPath, type Api } from "./use-api.ts";

interface AgentProfileItem {
  id: string;
  hostId: string;
  name: string;
  provider: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
}

export function useCommandProfiles({
  commandCenterOpen, newSession, newSessionRef, active, hostFilter, hosts, api, action, showNotice, openProfileDraft,
}: {
  commandCenterOpen: Readonly<Ref<boolean>>;
  newSession: Readonly<Ref<{ hostId: string | null } | null>>;
  newSessionRef: Readonly<Ref<{ applyProfile(id: string): Promise<void> } | null>>;
  active: Readonly<Ref<AgentSummary | null>>;
  hostFilter: Readonly<Ref<string | null>>;
  hosts: Readonly<Ref<HostState[]>>;
  api: Api;
  action: (fn: () => Promise<void>) => Promise<void>;
  showNotice: (text: string) => void;
  openProfileDraft: (hostId: string, profileId: string) => void;
}) {
  const hostProfilesCache = new Map<string, { at: number; items: AgentProfileItem[] }>();
  const commandProfiles = ref<AgentProfileItem[]>([]);
  const draftHostId = ref<string | null>(null);
  const activeProfileHostId = computed(
    () => (newSession.value ? (draftHostId.value ?? newSession.value.hostId) : null) ?? active.value?.hostId ?? hostFilter.value ?? hosts.value.find((h) => h.state === "connected")?.id ?? null,
  );
  let profilesLoadSeq = 0;
  watch(
    () => (commandCenterOpen.value ? activeProfileHostId.value : null),
    (hid) => {
      if (!commandCenterOpen.value) return;
      const seq = ++profilesLoadSeq;
      if (!hid) {
        commandProfiles.value = [];
        return;
      }
      const hit = hostProfilesCache.get(hid);
      if (hit && Date.now() - hit.at < 120_000) {
        commandProfiles.value = hit.items;
        return;
      }
      // Clear previous host's profiles immediately so they cannot be applied to another host.
      commandProfiles.value = [];
      void api(`/hosts/${encodeURIComponent(hid)}/settings`)
        .then((r) => {
          const raw: Omit<AgentProfileItem, "hostId">[] = r?.features?.agentProfiles ? (r?.config?.agentProfiles ?? []) : [];
          const items: AgentProfileItem[] = raw.map((item) => ({ ...item, hostId: hid }));
          hostProfilesCache.set(hid, { at: Date.now(), items });
          if (seq === profilesLoadSeq && activeProfileHostId.value === hid) commandProfiles.value = items;
        })
        .catch(() => {
          if (seq === profilesLoadSeq) commandProfiles.value = [];
        });
    },
  );

  async function applyCommandProfile(p: AgentProfileItem) {
    if (newSession.value && newSessionRef.value && (draftHostId.value ?? newSession.value.hostId) === p.hostId) {
      await newSessionRef.value.applyProfile(p.id);
      return;
    }
    const a = active.value;
    if (a && a.hostId === p.hostId && a.provider === p.provider) {
      await action(async () => {
        // systemPrompt is creation-only: never send it to an existing agent.
        if (p.model) await api(agentPath(a) + "/config", "POST", { model: p.model });
        if (p.thinkingOptionId) await api(agentPath(a) + "/config", "POST", { thinkingOptionId: p.thinkingOptionId });
        if (p.modeId) await api(agentPath(a) + "/config", "POST", { modeId: p.modeId });
        showNotice(`Applied profile “${p.name}”.`);
      });
      return;
    }
    openProfileDraft(p.hostId, p.id);
  }

  const profileActions = computed(() => {
    const profiles: CommandAction[] = [];
    for (const p of commandProfiles.value) {
      const summary = [p.provider, p.model, p.modeId].filter(Boolean).join(" · ");
      profiles.push({
        id: "profile:" + p.id,
        label: `Profile › ${p.name}`,
        sub: summary || p.provider,
        icon: "sliders",
        run: () => void applyCommandProfile(p),
      });
    }
    return profiles;
  });
  return { draftHostId, profileActions };
}
