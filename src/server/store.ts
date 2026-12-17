import { migrate } from "./schema.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { BoardCard as Card, CardComment, BotConfig, BotThread } from "../shared/wire.ts";
export type { Card, CardComment };
export interface Host {
  id: string;
  label: string;
  connection: string;
}
export interface LoginSession {
  id: string;
  secretHash: string;
  label: string;
  created: number;
  lastSeen: number;
  expires: number;
}
export interface PushPrefs {
  attention: boolean;
  failures?: boolean;
  turns: boolean;
}
export interface PushSubscriptionRecord {
  endpoint: string;
  sessionId: string;
  p256dh: string;
  auth: string;
  prefs: PushPrefs;
  created: number;
}
export const normalizePushPrefs = (prefs: PushPrefs) => ({ ...prefs, failures: prefs.failures ?? prefs.turns });
const toSession = (r: Record<string, unknown>): LoginSession => ({
  id: String(r.id),
  secretHash: String(r.secret_hash),
  label: String(r.label),
  created: Number(r.created),
  lastSeen: Number(r.last_seen),
  expires: Number(r.expires),
});
export interface BotAgentToken {
  agentId: string;
  workspaceId: string;
  hostId: string;
  authMode: "cookie" | "paseo_id_only";
  cookieSecret: string | null;
  createdAt: number;
  revokedAt: number | null;
}
const toBotThread = (row: Record<string, unknown>): BotThread => ({
  workspaceId: String(row.workspace_id), hostId: String(row.host_id), title: String(row.title), pinned: !!row.pinned,
  createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  archivedAt: row.archived_at === null ? null : Number(row.archived_at),
  deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
});

export class Store {
  db: DatabaseSync;
  constructor(directory: string) {
    if (existsSync(join(directory, ".restore-incomplete"))) throw new Error("An interrupted restore was found. Restore the backup to a fresh LITEPASEO_HOME.");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.db = new DatabaseSync(join(directory, "litepaseo.sqlite"));
    chmodSync(join(directory, "litepaseo.sqlite"), 0o600);
    try {
      migrate(this.db, directory);
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;");
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  setting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(key);
    return row ? String(row.value) : null;
  }
  setSetting(key: string, value: string | null) {
    if (key === "totp_secret") return this.transaction(() => {
      this.writeSetting("auth_generation", randomUUID());
      this.writeSetting(key, value);
    });
    this.writeSetting(key, value);
  }
  private writeSetting(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key=?").run(key);
    else this.db.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
  /** Settings whose key starts with `prefix`, as [key, value] pairs. */
  settingsWithPrefix(prefix: string): [string, string][] {
    return this.db
      .prepare("SELECT key,value FROM settings WHERE substr(key,1,length(?))=?")
      .all(prefix, prefix)
      .map((row) => [String(row.key), String(row.value)]);
  }
  /**
   * Runs `fn` in one write transaction (BEGIN IMMEDIATE), rolled back if it throws. Inside an
   * open transaction it simply joins it: the outermost caller commits or rolls back.
   */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  /** Compare-and-set, for single-use values such as the last accepted TOTP step. */
  advanceSetting(key: string, value: number) {
    const current = Number(this.setting(key) ?? -1);
    if (value <= current) return false;
    this.setSetting(key, String(value));
    return true;
  }
  addSession(s: LoginSession) {
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?)")
      .run(s.id, s.secretHash, s.label, s.created, s.lastSeen, s.expires);
  }
  sessionBySecret(secretHash: string): LoginSession | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE secret_hash=?").get(secretHash);
    return row ? toSession(row) : null;
  }
  sessionById(id: string): LoginSession | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
    return row ? toSession(row) : null;
  }
  sessions(): LoginSession[] {
    return this.db.prepare("SELECT * FROM sessions ORDER BY last_seen DESC").all().map(toSession);
  }
  touchSession(id: string, lastSeen: number, expires: number) {
    this.db.prepare("UPDATE sessions SET last_seen=?,expires=? WHERE id=?").run(lastSeen, expires, id);
  }
  /** Removes sessions (and the push subscriptions they registered). */
  revokeSessions(id?: string) {
    if (id) {
      this.db.prepare("DELETE FROM push_subscriptions WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    } else {
      this.transaction(() => {
        this.setSetting("auth_generation", randomUUID());
        this.db.exec("DELETE FROM push_subscriptions; DELETE FROM sessions;");
      });
    }
  }
  pruneSessions(now: number) {
    this.db.prepare("DELETE FROM push_subscriptions WHERE session_id IN (SELECT id FROM sessions WHERE expires<?)").run(now);
    this.db.prepare("DELETE FROM sessions WHERE expires<?").run(now);
  }
  savePushSubscription(p: PushSubscriptionRecord) {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET
         session_id=excluded.session_id,p256dh=excluded.p256dh,auth=excluded.auth,prefs=excluded.prefs`,
      )
      .run(p.endpoint, p.sessionId, p.p256dh, p.auth, JSON.stringify(p.prefs), p.created);
  }
  pushSubscriptions(): PushSubscriptionRecord[] {
    return this.db
      .prepare("SELECT * FROM push_subscriptions")
      .all()
      .map((r) => ({
        endpoint: String(r.endpoint),
        sessionId: String(r.session_id),
        p256dh: String(r.p256dh),
        auth: String(r.auth),
        prefs: normalizePushPrefs(JSON.parse(String(r.prefs)) as PushPrefs),
        created: Number(r.created),
      }));
  }
  removePushSubscription(endpoint: string, sessionId?: string) {
    if (sessionId)
      return this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND session_id=?").run(endpoint, sessionId).changes > 0;
    return this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").run(endpoint).changes > 0;
  }
  botConfig(): BotConfig | null {
    return JSON.parse(this.setting("bot_config") ?? "null");
  }
  setBotConfig(config: BotConfig) {
    this.setSetting("bot_config", JSON.stringify(config));
  }
  botThread(workspaceId: string) {
    const row = this.db.prepare("SELECT * FROM bot_threads WHERE workspace_id=?").get(workspaceId);
    return row ? toBotThread(row) : null;
  }
  botThreads(hostId: string) {
    return this.db.prepare("SELECT * FROM bot_threads WHERE host_id=?").all(hostId).map(toBotThread);
  }
  archivedBotThreads(hostId: string, limit: number, offset: number) {
    const rows = this.db.prepare(`SELECT * FROM bot_threads WHERE host_id=? AND archived_at IS NOT NULL AND deleted_at IS NULL
      ORDER BY archived_at DESC,workspace_id LIMIT ? OFFSET ?`).all(hostId, limit + 1, offset);
    return { items: rows.slice(0, limit).map(toBotThread), nextOffset: rows.length > limit ? offset + limit : null };
  }
  saveBotThread(t: BotThread) {
    this.db.prepare(`INSERT INTO bot_threads(workspace_id,host_id,title,pinned,created_at,updated_at,archived_at,deleted_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET title=excluded.title,pinned=excluded.pinned,
      updated_at=excluded.updated_at,archived_at=excluded.archived_at,deleted_at=excluded.deleted_at`)
      .run(t.workspaceId, t.hostId, t.title, Number(t.pinned), t.createdAt, t.updatedAt, t.archivedAt, t.deletedAt);
  }
  botAgentToken(agentId: string): BotAgentToken | null {
    const row = this.db.prepare(`SELECT agent_id AS agentId,workspace_id AS workspaceId,host_id AS hostId,auth_mode AS authMode,
      cookie_secret AS cookieSecret,created_at AS createdAt,revoked_at AS revokedAt FROM bot_agent_tokens WHERE agent_id=?`).get(agentId);
    return row ? row as unknown as BotAgentToken : null;
  }
  enrollBotAgent(hostId: string, workspaceId: string, agentId: string, cookie: string) {
    this.db.prepare("INSERT INTO bot_agent_tokens VALUES(?,?,?,'cookie',?,?,NULL)").run(agentId, workspaceId, hostId, cookie, Date.now());
  }
  revokeBotAgent(hostId: string, agentId: string) {
    this.db.prepare("UPDATE bot_agent_tokens SET revoked_at=? WHERE host_id=? AND agent_id=? AND revoked_at IS NULL")
      .run(Date.now(), hostId, agentId);
  }
  botArchiveTime(hostId: string, workspaceId: string) {
    // An archive must not share its restore marker with a tab closed in the same millisecond.
    const row = this.db.prepare("SELECT MAX(revoked_at) AS latest FROM bot_agent_tokens WHERE host_id=? AND workspace_id=?").get(hostId, workspaceId);
    return Math.max(Date.now(), Number(row?.latest ?? 0) + 1);
  }
  revokeBotAgents(hostId: string, workspaceId?: string, revokedAt = Date.now()) {
    if (workspaceId === undefined) {
      this.db.prepare("UPDATE bot_agent_tokens SET revoked_at=COALESCE(revoked_at,?), cookie_secret=NULL WHERE host_id=?")
        .run(revokedAt, hostId);
      return;
    }
    this.db.prepare("UPDATE bot_agent_tokens SET revoked_at=? WHERE host_id=? AND workspace_id=? AND revoked_at IS NULL")
      .run(revokedAt, hostId, workspaceId);
  }
  restoreBotAgents(hostId: string, workspaceId: string, archivedAt: number) {
    this.db.prepare("UPDATE bot_agent_tokens SET revoked_at=NULL WHERE host_id=? AND workspace_id=? AND revoked_at=? AND auth_mode='cookie' AND cookie_secret IS NOT NULL")
      .run(hostId, workspaceId, archivedAt);
  }
  hosts(): Host[] {
    return this.db.prepare("SELECT * FROM hosts").all() as unknown as Host[];
  }
  addHost(label: string, connection: string): Host {
    const h = { id: randomUUID(), label, connection };
    this.db.prepare("INSERT INTO hosts VALUES(?,?,?)").run(h.id, label, connection);
    return h;
  }
  updateHostConnection(id: string, connection: string) {
    this.db.prepare("UPDATE hosts SET connection=? WHERE id=?").run(connection, id);
  }
  removeHost(id: string) {
    this.db.prepare("DELETE FROM hosts WHERE id=?").run(id);
  }
  board(): { revision: number; cards: Card[] } {
    const row = this.db.prepare("SELECT revision,cards FROM board WHERE id=1").get()!;
    return { revision: Number(row.revision), cards: JSON.parse(String(row.cards)) };
  }
  /**
   * Read-modify-write of one card, at the current revision (synchronous, so nothing interleaves).
   * `change` returns the new card, or null to leave the board untouched. False: no such card.
   */
  updateCard(id: string, change: (card: Card) => Card | null) {
    const { revision, cards } = this.board();
    const index = cards.findIndex((c) => c.id === id);
    if (index < 0) return false;
    const next = change(cards[index]);
    if (!next) return true;
    cards[index] = next;
    return this.saveBoard(revision, cards);
  }
  saveBoard(revision: number, cards: Card[]) {
    return (
      this.db
        .prepare("UPDATE board SET revision=revision+1,cards=? WHERE id=1 AND revision=?")
        .run(JSON.stringify(cards), revision).changes === 1
    );
  }
  close() {
    this.db.close();
  }
}
