import { migrate } from "./schema.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BOT_SCHEDULE_MESSAGE_PREFIX, type Board, type BoardCard as Card, type CardComment, type BotConfig, type BotFolder, type BotThread, type BotSchedule, type BotScheduleRun, type BotThreadScheduleRun, type BotCompactionRecord, type BotDispatchEvent, type DispatchAttempt } from "../shared/wire.ts";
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
const toBotFolder = (row: Record<string, unknown>): BotFolder => ({
  id: String(row.id),
  hostId: String(row.host_id),
  name: String(row.name),
  sortOrder: Number(row.sort_order),
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
});
const toBotThread = (row: Record<string, unknown>): BotThread => ({
  scheduleId: row.schedule_id === null ? null : String(row.schedule_id),
  folderId: row.folder_id == null ? null : String(row.folder_id),
  workspaceId: String(row.workspace_id), hostId: String(row.host_id), title: String(row.title), pinned: !!row.pinned,
  createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  archivedAt: row.archived_at === null ? null : Number(row.archived_at),
  deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
});

const scheduleSelect = `SELECT id,name,cron,timezone,prompt,target_mode AS targetMode,target_workspace_id AS targetWorkspaceId,
  provider,model,thinking_option_id AS thinkingOptionId,mode_id AS modeId,max_runs AS maxRuns,run_count AS runCount,
  expires_at AS expiresAt,status,pause_reason AS pauseReason,last_run_at AS lastRunAt,next_run_at AS nextRunAt,
  created_at AS createdAt,updated_at AS updatedAt FROM bot_schedules`;
const scheduleRunSelect = `SELECT id,schedule_id AS scheduleId,scheduled_for AS scheduledFor,bot_workspace_id AS botWorkspaceId,
  bot_agent_id AS botAgentId,message_id AS messageId,outcome,error,started_at AS startedAt,ended_at AS endedAt FROM bot_schedule_runs`;

export interface DispatchRow extends DispatchAttempt {
  callbackMessageId: string | null;
  callbackPayload: string | null;
}
const dispatchSelect = `SELECT id,bot_host_id AS botHostId,bot_workspace_id AS botWorkspaceId,bot_agent_id AS botAgentId,
  target_host_id AS targetHostId,target_project AS targetProject,target_workspace_id AS targetWorkspaceId,target_agent_id AS targetAgentId,
  title,trigger_message_id AS triggerMessageId,baseline_activity_at AS baselineActivityAt,notify_on_finish AS notifyOnFinish,
  outcome,callback_status AS callbackStatus,callback_message_id AS callbackMessageId,callback_payload AS callbackPayload,
  created_at AS createdAt,settled_at AS settledAt,last_error AS lastError FROM bot_dispatches`;
export interface DispatchOrigin {
  hostId: string;
  agentId: string;
  workspaceId: string;
}
const notifyingDispatchSelect = `SELECT d.bot_host_id AS hostId,d.bot_agent_id AS agentId,d.bot_workspace_id AS workspaceId
  FROM bot_dispatches d JOIN bot_threads t ON t.workspace_id=d.bot_workspace_id AND t.host_id=d.bot_host_id
  WHERE d.target_host_id=? AND d.target_agent_id=? AND d.notify_on_finish=1 AND d.callback_status!='detached'
  AND t.archived_at IS NULL AND t.deleted_at IS NULL`;
const toDispatchOrigin = (row: Record<string, unknown>): DispatchOrigin => ({
  hostId: String(row.hostId), agentId: String(row.agentId), workspaceId: String(row.workspaceId),
});
const activeDispatch = "outcome IN ('queued','running')";
const toDispatch = (r: Record<string, unknown>) => ({ ...r, notifyOnFinish: !!r.notifyOnFinish }) as DispatchRow;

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
  archivedBotThreads(hostId: string, limit: number, offset: number, query = "") {
    const q = query.trim().toLowerCase();
    const rows = q
      ? this.db.prepare(`SELECT * FROM bot_threads WHERE host_id=? AND archived_at IS NOT NULL AND deleted_at IS NULL
          AND LOWER(title) LIKE ? ESCAPE '\\' ORDER BY archived_at DESC,workspace_id LIMIT ? OFFSET ?`)
          .all(hostId, `%${q.replace(/[\\%_]/g, "\\$&")}%`, limit + 1, offset)
      : this.db.prepare(`SELECT * FROM bot_threads WHERE host_id=? AND archived_at IS NOT NULL AND deleted_at IS NULL
          ORDER BY archived_at DESC,workspace_id LIMIT ? OFFSET ?`).all(hostId, limit + 1, offset);
    return { items: rows.slice(0, limit).map(toBotThread), nextOffset: rows.length > limit ? offset + limit : null };
  }
  saveBotThread(t: BotThread) {
    this.db.prepare(`INSERT INTO bot_threads(workspace_id,host_id,title,pinned,created_at,updated_at,archived_at,deleted_at,schedule_id,folder_id)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET title=excluded.title,pinned=excluded.pinned,schedule_id=excluded.schedule_id,
      folder_id=excluded.folder_id,updated_at=excluded.updated_at,archived_at=excluded.archived_at,deleted_at=excluded.deleted_at`)
      .run(t.workspaceId, t.hostId, t.title, Number(t.pinned), t.createdAt, t.updatedAt, t.archivedAt, t.deletedAt, t.scheduleId ?? null, t.folderId ?? null);
  }
  botFolders(hostId: string): BotFolder[] {
    return this.db.prepare("SELECT * FROM bot_folders WHERE host_id=? ORDER BY sort_order ASC, created_at ASC, id ASC").all(hostId).map(toBotFolder);
  }
  botFolder(id: string): BotFolder | null {
    const row = this.db.prepare("SELECT * FROM bot_folders WHERE id=?").get(id);
    return row ? toBotFolder(row) : null;
  }
  saveBotFolder(f: BotFolder) {
    this.db.prepare(`INSERT INTO bot_folders(id,host_id,name,sort_order,created_at,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,sort_order=excluded.sort_order,updated_at=excluded.updated_at`)
      .run(f.id, f.hostId, f.name, f.sortOrder, f.createdAt, f.updatedAt);
  }
  deleteBotFolder(hostId: string, id: string): BotThread[] {
    return this.transaction(() => {
      const threads = this.db.prepare("UPDATE bot_threads SET folder_id=NULL WHERE host_id=? AND folder_id=? RETURNING *").all(hostId, id);
      this.db.prepare("DELETE FROM bot_folders WHERE host_id=? AND id=?").run(hostId, id);
      return threads.map(toBotThread);
    });
  }
  reorderBotFolders(hostId: string, orderedIds: readonly string[], now: number): BotFolder[] {
    return this.transaction(() => {
      const current = this.botFolders(hostId);
      const byId = new Map(current.map(f => [f.id, f]));
      const seen = new Set<string>();
      const nextOrder: BotFolder[] = [];
      for (const id of orderedIds) {
        const folder = byId.get(id);
        if (folder && !seen.has(id)) {
          seen.add(id);
          nextOrder.push(folder);
        }
      }
      for (const folder of current) {
        if (!seen.has(folder.id)) nextOrder.push(folder);
      }
      const stmt = this.db.prepare("UPDATE bot_folders SET sort_order=?, updated_at=? WHERE host_id=? AND id=?");
      return nextOrder.map((folder, index) => {
        if (folder.sortOrder === index) return folder;
        stmt.run(index, now, hostId, folder.id);
        return { ...folder, sortOrder: index, updatedAt: now };
      });
    });
  }
  botSchedules() {
    return this.db.prepare(`${scheduleSelect} ORDER BY created_at,rowid`).all() as unknown as BotSchedule[];
  }
  botSchedule(id: string) {
    return this.db.prepare(`${scheduleSelect} WHERE id=?`).get(id) as unknown as BotSchedule | undefined;
  }
  boundBotSchedules(workspaceId: string) {
    return this.db.prepare(`${scheduleSelect} WHERE status='active' AND target_mode='thread' AND target_workspace_id=?`)
      .all(workspaceId) as unknown as BotSchedule[];
  }
  saveBotSchedule({ running: _running, ...s }: BotSchedule) {
    this.db.prepare(`INSERT INTO bot_schedules(id,name,cron,timezone,prompt,target_mode,target_workspace_id,provider,model,
      thinking_option_id,mode_id,max_runs,run_count,expires_at,status,pause_reason,last_run_at,next_run_at,created_at,updated_at)
      VALUES($id,$name,$cron,$timezone,$prompt,$targetMode,$targetWorkspaceId,$provider,$model,$thinkingOptionId,$modeId,
        $maxRuns,$runCount,$expiresAt,$status,$pauseReason,$lastRunAt,$nextRunAt,$createdAt,$updatedAt)
      ON CONFLICT(id) DO UPDATE SET name=$name,cron=$cron,timezone=$timezone,prompt=$prompt,target_mode=$targetMode,
        target_workspace_id=$targetWorkspaceId,provider=$provider,model=$model,thinking_option_id=$thinkingOptionId,mode_id=$modeId,
        max_runs=$maxRuns,expires_at=$expiresAt,status=$status,pause_reason=$pauseReason,next_run_at=$nextRunAt,updated_at=$updatedAt`)
      .run(s);
  }
  deleteBotSchedule(id: string) {
    return this.transaction(() => {
      const threads = this.db.prepare("UPDATE bot_threads SET schedule_id=NULL WHERE schedule_id=? RETURNING *").all(id);
      this.db.prepare("DELETE FROM bot_schedule_runs WHERE schedule_id=?").run(id);
      this.db.prepare("DELETE FROM bot_schedules WHERE id=?").run(id);
      return threads.map(toBotThread);
    });
  }
  pauseBotSchedules(reason: string) {
    this.db.prepare("UPDATE bot_schedules SET status='paused',pause_reason=?,next_run_at=NULL,updated_at=? WHERE status='active'")
      .run(reason, Date.now());
  }
  botScheduleLogs(id: string) {
    return this.db.prepare(`${scheduleRunSelect} WHERE schedule_id=? ORDER BY started_at DESC,rowid DESC LIMIT 200`)
      .all(id) as unknown as BotScheduleRun[];
  }
  botThreadScheduleRuns(workspaceId: string): BotThreadScheduleRun[] {
    return this.db.prepare(`SELECT r.id, r.schedule_id AS scheduleId, COALESCE(s.name, '') AS scheduleName, COALESCE(s.cron, '') AS cron,
      r.message_id AS messageId, r.outcome, r.scheduled_for AS scheduledFor, r.started_at AS startedAt, r.ended_at AS endedAt
      FROM bot_schedule_runs r LEFT JOIN bot_schedules s ON s.id = r.schedule_id
      WHERE r.bot_workspace_id=? AND r.message_id IS NOT NULL
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT 200`)
      .all(workspaceId) as unknown as BotThreadScheduleRun[];
  }
  botThreadCompactions(workspaceId: string): BotCompactionRecord[] {
    const raw = this.setting(`bot-compactions:${workspaceId}`);
    if (!raw) return [];
    try {
      const list = JSON.parse(raw);
      return Array.isArray(list) ? list as BotCompactionRecord[] : [];
    } catch {
      return [];
    }
  }
  recordBotCompaction(workspaceId: string, record: BotCompactionRecord) {
    const list = this.botThreadCompactions(workspaceId).filter(r => r.messageId !== record.messageId);
    list.unshift(record);
    this.setSetting(`bot-compactions:${workspaceId}`, JSON.stringify(list.slice(0, 50)));
  }
  updateBotCompaction(workspaceId: string, messageId: string, patch: Partial<Pick<BotCompactionRecord, "contextAfter" | "completedAt">>) {
    const list = this.botThreadCompactions(workspaceId);
    const target = list.find(r => r.messageId === messageId);
    if (!target) return false;
    Object.assign(target, patch);
    this.setSetting(`bot-compactions:${workspaceId}`, JSON.stringify(list));
    return true;
  }
  runningBotSchedules() {
    return this.db.prepare(`${scheduleRunSelect} WHERE outcome='running'`).all() as unknown as BotScheduleRun[];
  }
  botScheduleRun(id: string) {
    return this.db.prepare(`${scheduleRunSelect} WHERE id=?`).get(id) as unknown as BotScheduleRun | undefined;
  }
  claimBotSchedule(id: string, scheduledFor: number | null, next: number | null, now: number) {
    return this.transaction(() => {
      const s = this.botSchedule(id);
      if (!s) return;
      if (scheduledFor !== null) {
        if (s.status !== "active" || s.nextRunAt !== scheduledFor || (s.expiresAt !== null && s.expiresAt <= now)) return;
        if (s.maxRuns !== null) {
          const active = this.db.prepare(`SELECT count(*) AS n FROM bot_schedule_runs WHERE schedule_id=?
            AND scheduled_for IS NOT NULL AND outcome='running'`).get(id)!;
          if (s.runCount + Number(active.n) >= s.maxRuns) return;
        }
      }
      const runId = randomUUID(), messageId = `${BOT_SCHEDULE_MESSAGE_PREFIX}${randomUUID()}`;
      const { changes } = this.db.prepare(`INSERT INTO bot_schedule_runs(id,schedule_id,scheduled_for,message_id,outcome,started_at)
        VALUES(?,?,?,?,'running',?) ON CONFLICT(schedule_id,scheduled_for) DO NOTHING`).run(runId, id, scheduledFor, messageId, now);
      // An automatic slot with no successor is a one-time schedule. Consume it atomically with the claim.
      if (scheduledFor !== null) this.db.prepare("UPDATE bot_schedules SET next_run_at=?,status=?,updated_at=? WHERE id=?")
        .run(next, next === null ? "completed" : "active", now, id);
      if (!changes) return;
      this.db.prepare("UPDATE bot_schedules SET last_run_at=?,updated_at=? WHERE id=?").run(now, now, id);
      this.pruneBotScheduleRuns(id);
      return { id: runId, messageId };
    });
  }
  bindBotScheduleRun(runId: string, workspaceId: string, agentId: string) {
    this.db.prepare("UPDATE bot_schedule_runs SET bot_workspace_id=?,bot_agent_id=? WHERE id=? AND outcome='running'")
      .run(workspaceId, agentId, runId);
  }
  finishBotScheduleRun(id: string, outcome: Exclude<BotScheduleRun["outcome"], "running">, error: string | null, now: number) {
    return this.transaction(() => {
      const run = this.db.prepare(`UPDATE bot_schedule_runs SET outcome=?,error=?,ended_at=? WHERE id=? AND outcome='running'
        RETURNING schedule_id,scheduled_for`).get(outcome, error, now, id);
      if (!run) return;
      const scheduleId = String(run.schedule_id);
      if (outcome === "completed" && run.scheduled_for !== null) {
        this.db.prepare("UPDATE bot_schedules SET run_count=run_count+1,updated_at=? WHERE id=?").run(now, scheduleId);
        this.db.prepare(`UPDATE bot_schedules SET status='completed',pause_reason=NULL,next_run_at=NULL WHERE id=? AND run_count>=max_runs`)
          .run(scheduleId);
      }
      this.pruneBotScheduleRuns(scheduleId);
      return scheduleId;
    });
  }
  private pruneBotScheduleRuns(id: string) {
    // A long-running turn still reserves its slot even if 200 subsequent ticks skipped it.
    this.db.prepare(`DELETE FROM bot_schedule_runs WHERE outcome!='running' AND rowid IN (SELECT rowid FROM bot_schedule_runs
      WHERE schedule_id=? ORDER BY (outcome='running') DESC,started_at DESC,rowid DESC LIMIT -1 OFFSET 200)`).run(id);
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
  recoverBridgeRequests() {
    this.db.prepare("UPDATE bot_bridge_requests SET status='uncertain',updated_at=? WHERE status='in_flight'").run(Date.now());
  }
  claimBridgeRequest(id: string, key: string | null, workspace: string, agent: string, command: string) {
    const now = Date.now();
    const { changes } = this.db.prepare(`INSERT OR IGNORE INTO bot_bridge_requests
      (id,idempotency_key,workspace_id,agent_id,command,status,created_at,updated_at) VALUES(?,?,?,?,?,'in_flight',?,?)`)
      .run(id, key, workspace, agent, command, now, now);
    if (changes) return null;
    const row = this.db.prepare(`SELECT * FROM bot_bridge_requests WHERE id=? OR idempotency_key=? ORDER BY id=? DESC LIMIT 1`).get(id, key, id)!;
    if (row.agent_id !== agent || row.workspace_id !== workspace || row.command !== command)
      throw new Error("Request identity already used");
    // A replay with a fresh UUID owns that UUID too, even if retried later without the key.
    if (row.id !== id && row.status !== "in_flight") this.db.prepare(`INSERT OR IGNORE INTO bot_bridge_requests
      (id,workspace_id,agent_id,command,status,response_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(id, workspace, agent, command, row.status, row.response_json, now, now);
    return { status: String(row.status), response: row.response_json ? String(row.response_json) : null };
  }
  finishBridgeRequest(id: string, status: "done" | "error", response: string) {
    this.db.prepare("UPDATE bot_bridge_requests SET status=?,response_json=?,updated_at=? WHERE id=? AND status='in_flight'")
      .run(status, response, Date.now(), id);
  }
  insertDispatchEvent(event: BotDispatchEvent) {
    this.db.prepare(`INSERT INTO bot_dispatch_events(id,bot_id,bot_host_id,bot_workspace_id,bot_agent_id,kind,message_id,created_at,payload_json)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(event.id, event.botId, event.botHostId, event.botWorkspaceId, event.botAgentId,
        event.kind, event.messageId, event.createdAt, JSON.stringify(event.attempts));
  }
  dispatchEvent(id: string, origin: Pick<DispatchAttempt, "botHostId" | "botWorkspaceId" | "botAgentId">): BotDispatchEvent | undefined {
    const row = this.db.prepare(`SELECT id,bot_id AS botId,bot_host_id AS botHostId,bot_workspace_id AS botWorkspaceId,
      bot_agent_id AS botAgentId,kind,message_id AS messageId,created_at AS createdAt,payload_json AS payloadJson
      FROM bot_dispatch_events WHERE id=? AND bot_host_id=? AND bot_workspace_id=? AND bot_agent_id=?`)
      .get(id, origin.botHostId, origin.botWorkspaceId, origin.botAgentId);
    if (!row) return;
    const { payloadJson, ...event } = row;
    return { ...event, attempts: JSON.parse(String(payloadJson)) } as BotDispatchEvent;
  }
  pruneBotHistory(now: number) {
    this.db.prepare("DELETE FROM bot_bridge_requests WHERE status!='in_flight' AND updated_at<?").run(now - 86_400_000);
    // Pending notices must still resolve after a long offline period.
    this.db.prepare(`DELETE FROM bot_dispatch_events WHERE id IN (SELECT id FROM bot_dispatch_events
      WHERE message_id NOT IN (SELECT callback_message_id FROM bot_dispatches WHERE callback_status='pending' AND callback_message_id IS NOT NULL)
      ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 500)`).run();
    return this.db.prepare(`DELETE FROM bot_dispatches WHERE id IN (SELECT id FROM bot_dispatches WHERE NOT (${activeDispatch})
      AND settled_at IS NOT NULL AND callback_status!='pending' ORDER BY settled_at DESC,rowid DESC LIMIT -1 OFFSET 500) RETURNING id`)
      .all().map(r => String(r.id));
  }
  insertDispatch(d: DispatchAttempt) {
    this.db.prepare(`INSERT INTO bot_dispatches(id,bot_host_id,bot_workspace_id,bot_agent_id,target_host_id,target_project,
      target_workspace_id,target_agent_id,title,trigger_message_id,baseline_activity_at,notify_on_finish,outcome,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(d.id, d.botHostId, d.botWorkspaceId, d.botAgentId, d.targetHostId, d.targetProject,
        d.targetWorkspaceId, d.targetAgentId, d.title, d.triggerMessageId, d.baselineActivityAt, Number(d.notifyOnFinish), d.outcome, d.createdAt, d.createdAt);
  }
  dispatch(id: string) {
    const r = this.db.prepare(`${dispatchSelect} WHERE id=?`).get(id);
    return r && toDispatch(r);
  }
  dispatches(filter: { botHostId?: string; botWorkspaceId?: string; targetHostId?: string; targetAgentId?: string;
    activeOnly?: boolean; unresolvedCallbacks?: boolean; limit?: number; offset?: number } = {}) {
    const clauses: string[] = [], args: string[] = [];
    for (const [field, value] of [["bot_host_id", filter.botHostId], ["bot_workspace_id", filter.botWorkspaceId],
      ["target_host_id", filter.targetHostId], ["target_agent_id", filter.targetAgentId]] as const) {
      if (value !== undefined) { clauses.push(`${field}=?`); args.push(value); }
    }
    if (filter.activeOnly) clauses.push(activeDispatch);
    if (filter.unresolvedCallbacks) clauses.push("callback_status IN ('pending','uncertain')");
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    return this.db.prepare(`${dispatchSelect}${where} ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`)
      .all(...args, filter.limit ?? -1, filter.offset ?? 0).map(toDispatch);
  }
  hasActiveBotDispatches(botHostId: string, botWorkspaceId: string, botAgentId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM bot_dispatches d
      JOIN bot_threads t ON t.workspace_id=d.bot_workspace_id AND t.host_id=d.bot_host_id
      WHERE d.bot_host_id=? AND d.bot_workspace_id=? AND d.bot_agent_id=?
      AND d.notify_on_finish=1 AND d.callback_status!='detached'
      AND (${activeDispatch} OR d.callback_status='pending')
      AND t.archived_at IS NULL AND t.deleted_at IS NULL LIMIT 1`).get(botHostId, botWorkspaceId, botAgentId);
  }
  dispatchOrigin(botHostId: string, host: string, workspace: string) {
    return this.db.prepare(`SELECT t.workspace_id AS workspaceId,t.title FROM bot_dispatches d JOIN bot_threads t
      ON d.bot_workspace_id=t.workspace_id AND t.host_id=d.bot_host_id WHERE d.bot_host_id=? AND d.target_host_id=?
      AND d.target_workspace_id=? AND t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY d.created_at DESC,d.rowid DESC LIMIT 1`)
      .get(botHostId, host, workspace) ?? null;
  }
  /** Match the exact prompt even after the dispatcher has settled it and delivered the callback. */
  notifyingDispatchOrigin(hostId: string, agentId: string, messageId: string) {
    const row = this.db.prepare(`${notifyingDispatchSelect} AND d.trigger_message_id=?
      AND (d.outcome IN ('queued','running') OR d.callback_status!='none' OR EXISTS (
        SELECT 1 FROM bot_dispatches c
        WHERE c.target_host_id=d.target_host_id AND c.target_agent_id=d.target_agent_id
          AND c.bot_host_id=d.bot_host_id AND c.bot_workspace_id=d.bot_workspace_id AND c.bot_agent_id=d.bot_agent_id
          AND c.callback_status NOT IN ('none','detached') AND c.settled_at=d.settled_at
      ))`).get(hostId, agentId, messageId);
    return row && toDispatchOrigin(row);
  }
  /** Without a prompt, a queued dispatch may still be waiting behind a human turn. */
  notifyingDispatchOriginsForTurn(hostId: string, agentId: string, startedAt: number) {
    return this.db.prepare(`${notifyingDispatchSelect} AND (d.outcome='running' OR
      (d.outcome IN ('completed','failed','uncertain') AND d.callback_status!='none' AND d.settled_at>=?))`)
      .all(hostId, agentId, startedAt).map(toDispatchOrigin);
  }
  queueDispatch(id: string) {
    this.db.prepare("UPDATE bot_dispatches SET outcome='queued',updated_at=? WHERE id=? AND outcome='running'").run(Date.now(), id);
  }
  settleDispatch(id: string, outcome: DispatchAttempt["outcome"], error: string | null, payload: string | null, now = Date.now()) {
    const row = this.db.prepare(`UPDATE bot_dispatches SET outcome=?,last_error=?,settled_at=?,updated_at=?,
      callback_status=CASE WHEN callback_status='detached' THEN 'detached' ELSE ? END,
      callback_message_id=CASE WHEN callback_status!='detached' THEN ? END,callback_payload=CASE WHEN callback_status!='detached' THEN ? END
      WHERE id=? AND ${activeDispatch} RETURNING callback_message_id`)
      .get(outcome, error, now, now, payload ? "pending" : "none", payload ? randomUUID() : null, payload, id);
    return row?.callback_message_id as string | null | undefined;
  }
  finishCallback(id: string, status: "delivered" | "uncertain" | "detached", error: string | null = null) {
    this.db.prepare(`UPDATE bot_dispatches SET callback_status=?,updated_at=?,
      last_error=CASE WHEN outcome='failed' THEN last_error ELSE COALESCE(?,last_error) END,
      callback_payload=CASE WHEN ?='uncertain' THEN callback_payload END WHERE id=? AND callback_status='pending'`)
      .run(status, Date.now(), error, status, id);
  }
  confirmCallback(id: string) {
    this.db.prepare(`UPDATE bot_dispatches SET callback_status='delivered',callback_payload=NULL,
      last_error=CASE WHEN outcome='failed' THEN last_error END,updated_at=?
      WHERE id=? AND callback_status='uncertain'`).run(Date.now(), id);
  }
  detachCallbacks(host: string, workspace?: string) {
    this.db.prepare(`UPDATE bot_dispatches SET callback_status='detached',callback_payload=NULL,updated_at=?
      WHERE bot_host_id=? AND (? IS NULL OR bot_workspace_id=?) AND notify_on_finish=1 AND (${activeDispatch} OR callback_status='pending')`)
      .run(Date.now(), host, workspace ?? null, workspace ?? null);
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
  private readonly boardListeners = new Set<(board: Board) => void>();
  onBoardChange(listener: (board: Board) => void) {
    this.boardListeners.add(listener);
    return () => this.boardListeners.delete(listener);
  }
  board(): Board {
    const row = this.db.prepare("SELECT revision,cards FROM board WHERE id=1").get()!;
    return { revision: Number(row.revision), cards: JSON.parse(String(row.cards)) };
  }
  saveBoard(revision: number, cards: Card[]) {
    const saved = this.db.prepare("UPDATE board SET revision=revision+1,cards=? WHERE id=1 AND revision=?")
      .run(JSON.stringify(cards), revision).changes === 1;
    if (saved) for (const listener of this.boardListeners) listener({ revision: revision + 1, cards });
    return saved;
  }
  close() {
    this.db.close();
  }
}
