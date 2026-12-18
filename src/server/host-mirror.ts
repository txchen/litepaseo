import type { VersionedCollection } from "./versioned-collection.ts";

type SyncCursor = { generation: string; afterSeq: number };

export interface DirectoryPayload {
  entries: unknown[];
  emptyProjects?: unknown[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
  sync?: {
    generation: string;
    headSeq: number;
    mode: "snapshot" | "changes";
    removals: { id: string; seq: number }[];
  };
}

export interface DirectorySubscription {
  subscribe(observer: {
    snapshot(payload: DirectoryPayload): void;
    update(message: { type: string; payload?: unknown }): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

/** Narrow DaemonClient surface needed by mirrored directories. */
export interface DirectoryDriver {
  getConnectionState(): { status: string };
  subscribeConnectionStatus(listener: (state: { status: string }) => void): () => void;
  getLastServerInfoMessage(): { features?: { directorySync?: boolean; projectCustomIcon?: boolean } } | null;
  observeAgents(options: Record<string, unknown>): DirectorySubscription;
  fetchAgents(options: Record<string, unknown>): Promise<DirectoryPayload>;
  observeWorkspaces?(options: Record<string, unknown>): DirectorySubscription;
  fetchWorkspaces?(options: Record<string, unknown>): Promise<DirectoryPayload>;
}

const PAGE = 200;
const RETRY_MS = 2000;

export type Transition<S> = (previous: S | null, next: S | null) => void;
export type MirrorUpsert<Raw, Extra> = { kind: "upsert"; raw: Raw; extra?: Extra; generation?: string; seq?: number };
export type MirrorRemove = { kind: "remove"; id: string; generation?: string; seq?: number };

export interface MirrorAdapter<Raw, Extra, Memo, S extends { key: string }> {
  updateType: string;
  base: Record<string, unknown>;
  observe(driver: DirectoryDriver, options: Record<string, unknown>): DirectorySubscription;
  fetch(driver: DirectoryDriver, options: Record<string, unknown>): Promise<DirectoryPayload>;
  entry(entry: unknown): { raw: Raw; seq?: number; extra?: Extra };
  update(payload: unknown): MirrorUpsert<Raw, Extra> | MirrorRemove;
  id(raw: Raw): string;
  excluded(raw: Raw, backgroundAllowed: boolean): boolean;
  summarize(hostId: string, raw: Raw, extra: Extra | undefined, previous?: Memo): { summary: S; memo: Memo };
  retain?(raw: Raw): unknown;
}

interface Member<Raw, Extra, Memo, S> {
  destination: VersionedCollection<S> | null;
  raw: Raw;
  fingerprint: string;
  version?: number;
  extra?: Extra;
  memo: Memo;
  summary: S;
  retained?: unknown;
}

/**
 * Mirrors one daemon directory into a shared collection via directory-sync cursors and deltas,
 * suppressing unchanged summaries.
 */
export class HostMirror<Raw, Extra, Memo, S extends { key: string }> {
  private cursor: SyncCursor | undefined;
  private readonly members = new Map<string, Member<Raw, Extra, Memo, S>>();
  private subscription: DirectorySubscription | null = null;
  private token = 0;
  private stopStatus: (() => void) | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** Items touched by live updates while a paged (non-sync) snapshot is being read. */
  private liveTouched: Set<string> | null = null;
  private readonly adapter: MirrorAdapter<Raw, Extra, Memo, S>;
  protected readonly hostId: string;
  private readonly driver: DirectoryDriver;
  protected readonly collection: VersionedCollection<S>;
  protected readonly changed: () => void;
  private readonly transition: Transition<S>;
  private readonly onSyncChanged: () => void;
  private _synced = false;

  constructor(
    adapter: MirrorAdapter<Raw, Extra, Memo, S>,
    hostId: string,
    driver: DirectoryDriver,
    collection: VersionedCollection<S>,
    changed: () => void,
    transition: Transition<S> = () => {},
    onSyncChanged: () => void = () => {},
  ) {
    this.adapter = adapter;
    this.hostId = hostId;
    this.driver = driver;
    this.collection = collection;
    this.changed = changed;
    this.transition = transition;
    this.onSyncChanged = onSyncChanged;
  }

  get synced() {
    return this._synced;
  }

  protected retained(id: string): unknown {
    const member = this.members.get(id);
    return member?.destination ? member.retained : undefined;
  }

  start() {
    this.stopStatus = this.driver.subscribeConnectionStatus((state) => this.onStatus(state.status));
    this.onStatus(this.driver.getConnectionState().status);
  }

  dispose() {
    const released = this.close();
    this.cursor = undefined;
    this.stopStatus?.();
    for (const [id, member] of this.members) {
      if (member.destination?.delete(this.key(id))) this.transition(member.summary, null);
    }
    if (this.members.size) this.changed();
    this.members.clear();
    this.onDisposed();
    return released;
  }

  protected includeBackground() { return false; }
  protected destination(_raw: Raw): VersionedCollection<S> | null { return this.collection; }
  protected memberChanged(_previous?: Raw, _next?: Raw) {}
  protected onSnapshotProcessed(_payload: DirectoryPayload, _full: boolean) {}
  protected onRawUpdate(_payload: unknown) {}
  protected onDisposed() {}
  protected postSummarize(_raw: Raw, summary: S): S {
    return summary;
  }

  protected refresh(id: string) {
    const member = this.members.get(id);
    if (!member) return;
    this.upsert(member.raw, member.version, true, member.extra);
  }

  private key(id: string) {
    return `${this.hostId}:${id}`;
  }

  private onStatus(status: string) {
    if (status === "connected") {
      if (!this.subscription) this.open();
    } else this.close();
  }

  private query() {
    return this.includeBackground() ? { ...this.adapter.base, includeBackground: true } : this.adapter.base;
  }

  private open() {
    clearTimeout(this.retry);
    const token = ++this.token;
    const sync = this.driver.getLastServerInfoMessage()?.features?.directorySync === true;
    const base = this.query();
    const subscription = this.adapter.observe(
      this.driver,
      sync ? { ...base, sync: this.cursor ?? {} } : { ...base, page: { limit: PAGE } },
    );
    this.subscription = subscription;
    subscription.subscribe({
      snapshot: (payload) => {
        if (token === this.token) void this.onSnapshot(payload, token, sync).catch(() => this.fail(token));
      },
      update: (message) => {
        if (token === this.token && message.type === this.adapter.updateType) {
          if (this.onUpdate(this.adapter.update(message.payload))) this.onRawUpdate(message.payload);
        }
      },
      error: () => this.fail(token),
    });
  }

  private close() {
    this.token++;
    this._synced = false;
    clearTimeout(this.retry);
    this.liveTouched = null;
    const subscription = this.subscription;
    this.subscription = null;
    return subscription?.release().catch(() => {}) ?? Promise.resolve();
  }

  private fail(token: number) {
    if (token !== this.token) return;
    this.close();
    this.onSyncChanged();
    this.cursor = undefined;
    this.retry = setTimeout(() => {
      if (!this.subscription && this.driver.getConnectionState().status === "connected") this.open();
    }, RETRY_MS);
    this.retry.unref?.();
  }

  private async onSnapshot(payload: DirectoryPayload, token: number, sync: boolean) {
    if (payload.sync?.mode === "changes") {
      if (this.cursor?.generation !== payload.sync.generation) {
        // Changes relative to a cursor we no longer hold cannot be applied safely.
        this.cursor = undefined;
        this.close();
        this.open();
        return;
      }
      for (const e of payload.entries) {
        const { raw, seq, extra } = this.adapter.entry(e);
        this.upsert(raw, seq, false, extra);
      }
      for (const removal of payload.sync.removals) this.remove(removal.id, removal.seq);
      // A live update may already have moved the cursor past the snapshot's head.
      this.cursor = { generation: payload.sync.generation, afterSeq: Math.max(this.cursor.afterSeq, payload.sync.headSeq) };
      this.onSnapshotProcessed(payload, false);
      this._synced = true;
      this.onSyncChanged();
      return;
    }
    let entries = payload.entries;
    if (!sync && payload.pageInfo.hasMore) {
      // Daemons without directory sync: page once per connection, never again while connected.
      this.liveTouched = new Set();
      entries = [...entries];
      let next = payload.pageInfo.nextCursor;
      while (next) {
        const page = await this.adapter.fetch(this.driver, { ...this.query(), page: { limit: PAGE, cursor: next } });
        if (token !== this.token) return;
        entries.push(...page.entries);
        next = page.pageInfo.hasMore ? page.pageInfo.nextCursor : null;
      }
    }
    const seen = new Set<string>();
    for (const e of entries) {
      const { raw, seq, extra } = this.adapter.entry(e);
      const id = this.adapter.id(raw);
      seen.add(id);
      // Paged rows predate the live updates seen while paging: those win, deletions included.
      if (this.liveTouched?.has(id)) continue;
      this.upsert(raw, sync ? seq : undefined, sync, extra);
    }
    for (const id of [...this.members.keys()])
      if (!seen.has(id) && !this.liveTouched?.has(id)) this.remove(id);
    this.liveTouched = null;
    this.onSnapshotProcessed(payload, true);
    this.cursor = payload.sync
      ? {
          generation: payload.sync.generation,
          afterSeq: this.cursor?.generation === payload.sync.generation
            ? Math.max(this.cursor.afterSeq, payload.sync.headSeq)
            : payload.sync.headSeq,
        }
      : undefined;
    this._synced = true;
    this.onSyncChanged();
  }

  private onUpdate(update: MirrorUpsert<Raw, Extra> | MirrorRemove): boolean {
    if (update.generation && this.cursor && update.generation !== this.cursor.generation) {
      // The daemon restarted its directory sequence underneath us: resubscribe from scratch.
      this.cursor = undefined;
      this.close();
      this.onSyncChanged();
      this.open();
      return false;
    }
    const id = update.kind === "upsert" ? this.adapter.id(update.raw) : update.id;
    this.liveTouched?.add(id);
    const accepted = update.kind === "upsert"
      ? this.upsert(update.raw, update.seq, false, update.extra)
      : this.remove(update.id, update.seq);
    if (update.seq !== undefined && this.cursor)
      this.cursor.afterSeq = Math.max(this.cursor.afterSeq, update.seq);
    return accepted;
  }

  private upsert(raw: Raw, version?: number, force = false, extra?: Extra): boolean {
    const id = this.adapter.id(raw);
    const destination = this.destination(raw);
    if (this.adapter.excluded(raw, !!destination && destination !== this.collection)) return this.remove(id, version, force);
    const member = this.members.get(id);
    if (!force && member?.version !== undefined && version !== undefined && version < member.version)
      return false;
    // An update without extra context (e.g. project placement) keeps the last one seen.
    const kept = extra === undefined ? member?.extra : extra;
    const { summary: base, memo } = this.adapter.summarize(this.hostId, raw, kept, member?.memo);
    const summary = this.postSummarize(raw, base);
    const fingerprint = JSON.stringify(summary);
    // A versionless update keeps the version guard of the last versioned one.
    const next: Member<Raw, Extra, Memo, S> = { raw, destination, fingerprint, version: version ?? member?.version, extra: kept, memo, summary, retained: this.adapter.retain?.(raw) };
    this.members.set(id, next);
    this.memberChanged(member?.raw, raw);
    if (member?.destination === destination && member.fingerprint === fingerprint) {
      next.summary = member.summary;
      return true;
    }
    if (member?.destination !== destination) member?.destination?.delete(summary.key);
    destination?.set(summary.key, summary);
    if (destination || member?.destination) {
      this.changed();
      if (member?.destination && member.destination !== destination) this.transition(member.summary, null);
      if (destination) this.transition(member?.destination === destination ? member.summary : null, summary);
    }
    return true;
  }

  private remove(id: string, version?: number, force = false): boolean {
    const member = this.members.get(id);
    if (!member) return true;
    if (!force && member.version !== undefined && version !== undefined && version < member.version)
      return false;
    this.members.delete(id);
    this.memberChanged(member.raw);
    if (!member.destination) return true;
    member.destination.delete(this.key(id));
    this.changed();
    this.transition(member.summary, null);
    return true;
  }
}
