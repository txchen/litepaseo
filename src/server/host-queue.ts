import type { createLeanHostClient } from "@getpaseo/client/node/lean";
import type { ServerQueuedMessage } from "../shared/wire.ts";
import { notifyListeners } from "./listeners.ts";

type Driver = ReturnType<typeof createLeanHostClient>;
type QueueState = Awaited<ReturnType<Driver["listAgentQueue"]>>;
type QueueSummary = Record<string, { count: number; paused: boolean }>;

export function supportsHostMessageQueue(driver: Driver) {
  const features = driver.getLastServerInfoMessage?.()?.features;
  return features?.agentMessageQueue === true && features?.nonAgentMessageQueue === true &&
    [driver.agentQueue, driver.listAgentQueue, driver.withdrawAgentQueueItem, driver.promoteAgentQueueItem].every(fn => typeof fn === "function");
}

function mapQueue(host: string, agent: string, state: QueueState): ServerQueuedMessage[] {
  return state.items.map(item => {
    // Images normally arrive as uploaded_file attachments in 0.19 queue snapshots.
    const images = (item as typeof item & { images?: { fileName?: string }[] }).images ?? [];
    const providerSwitch = item.providerSwitch;
    return {
      id: item.id, host, agent, text: item.text,
      attachmentNames: [...(item.attachments ?? []).map(a => "fileName" in a ? a.fileName : "title" in a ? a.title || "Attachment" : "Attachment"),
        ...images.map(image => image.fileName || "Image")],
      sending: item.state === "dispatching", paused: false, held: state.held === true, source: "host",
      ...(providerSwitch ? { providerSwitch: { provider: providerSwitch.provider, model: providerSwitch.model,
        modeId: providerSwitch.modeId, thinkingOptionId: providerSwitch.thinkingOptionId } } : {}),
    };
  });
}

/** Only open conversation streams own subscriptions; the SDK owns reconnect/backoff. */
export class HostQueueWatcher {
  private entries = new Map<string, { host: string; agent: string; items: ServerQueuedMessage[]; ready: boolean; listeners: Set<() => void>; stop: () => void }>();
  private listeners = new Set<() => void>();
  private driver: (host: string) => Driver | undefined;
  private workspace: (host: string, agent: string) => string | undefined;
  constructor(driver: (host: string) => Driver | undefined, workspace: (host: string, agent: string) => string | undefined) {
    this.driver = driver; this.workspace = workspace;
  }

  onChange(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit() { notifyListeners(this.listeners); }
  snapshot(host: string, agent: string) { return this.entries.get(`${host}:${agent}`)?.items ?? []; }
  async list(host: string, agent: string) {
    const entry = this.entries.get(`${host}:${agent}`);
    if (entry?.ready) return entry.items;
    const driver = this.driver(host);
    if (!driver || !supportsHostMessageQueue(driver) || driver.getConnectionState().status !== "connected") return [];
    try { return mapQueue(host, agent, await driver.listAgentQueue(agent)); } catch { return []; }
  }
  watch(host: string, agent: string, listener: () => void) {
    const driver = this.driver(host);
    if (!driver || !supportsHostMessageQueue(driver)) return () => {};
    const key = `${host}:${agent}`;
    let entry = this.entries.get(key);
    if (!entry) {
      const store = driver.agentQueue(agent);
      entry = { host, agent, items: [], ready: false, listeners: new Set(), stop: () => {} };
      const current = entry;
      this.entries.set(key, current);
      const update = () => {
        if (this.entries.get(key) !== current) return;
        const snapshot = store.getSnapshot();
        current.ready = snapshot.status === "ready";
        current.items = snapshot.data === null ? [] : mapQueue(host, agent, { items: [...snapshot.data.items], held: snapshot.data.meta.held });
        notifyListeners(current.listeners);
        this.emit();
      };
      try { current.stop = store.subscribe(update); update(); }
      catch { this.entries.delete(key); return () => {}; }
    }
    const current = entry;
    current.listeners.add(listener);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size || this.entries.get(key) !== current) return;
      current.stop();
      this.entries.delete(key);
      this.emit();
    };
  }
  summary(local: QueueSummary = {}): QueueSummary {
    const result = Object.fromEntries(Object.entries(local).map(([key, value]) => [key, { ...value }]));
    for (const entry of this.entries.values()) {
      if (!entry.items.length) continue;
      const key = `${entry.host}:${this.workspace(entry.host, entry.agent) || entry.agent}`;
      const value = result[key] ??= { count: 0, paused: false };
      value.count += entry.items.length;
      value.paused ||= entry.items.some(item => item.held);
    }
    return result;
  }
  removeHost(host: string) {
    for (const [key, entry] of this.entries) if (entry.host === host) {
      entry.stop(); this.entries.delete(key);
      notifyListeners(entry.listeners);
    }
    this.emit();
  }
  dispose() {
    for (const entry of this.entries.values()) entry.stop();
    this.entries.clear(); this.emit(); this.listeners.clear();
  }
}

export function mergeMessageQueues(host: ServerQueuedMessage[], local: ServerQueuedMessage[]) {
  const ids = new Set(host.map(item => item.id));
  return [...host, ...local.filter(item => !ids.has(item.id)).map(item => ({ ...item, source: "local" as const }))];
}
