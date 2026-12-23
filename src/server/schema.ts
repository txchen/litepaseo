import type { DatabaseSync } from "node:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const SCHEMA_VERSION = 4;
export function schemaVersion(db: DatabaseSync) {
  return Number(db.prepare("PRAGMA user_version").get()!.user_version);
}
export function migrate(db: DatabaseSync, directory: string) {
  const version = schemaVersion(db);
  if (version > SCHEMA_VERSION) throw new Error(`Database schema ${version} is newer than supported version ${SCHEMA_VERSION}; upgrade LitePaseo.`);
  db.exec("PRAGMA busy_timeout=3000");
  if (version === SCHEMA_VERSION) return;
  const existing = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  if (existing.length) {
    const path = join(directory, `pre-migration-v${version}-${randomUUID()}.sqlite`);
    db.prepare("VACUUM INTO ?").run(path);
    chmodSync(path, 0o600);
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    if (version < 1) db.exec(`
      CREATE TABLE IF NOT EXISTS hosts(id TEXT PRIMARY KEY,label TEXT NOT NULL,connection TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS board(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,cards TEXT NOT NULL);
      INSERT OR IGNORE INTO board VALUES(1,0,'[]');
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,secret_hash TEXT NOT NULL UNIQUE,label TEXT NOT NULL,
        created INTEGER NOT NULL,last_seen INTEGER NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS push_subscriptions(endpoint TEXT PRIMARY KEY,session_id TEXT NOT NULL,
        p256dh TEXT NOT NULL,auth TEXT NOT NULL,prefs TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS push_by_session ON push_subscriptions(session_id);
      PRAGMA user_version=1;
    `);
    if (version < 2) db.exec(`
      CREATE TABLE IF NOT EXISTS bot_threads (
        workspace_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL DEFAULT 'default',
        host_id TEXT NOT NULL,
        title TEXT NOT NULL,
        schedule_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived_at INTEGER,
        deleted_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_threads_by_host ON bot_threads(host_id, deleted_at, archived_at);

      CREATE TABLE IF NOT EXISTS bot_agent_tokens (
        agent_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        auth_mode TEXT NOT NULL,
        cookie_secret TEXT,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS bot_agent_tokens_by_ws ON bot_agent_tokens(workspace_id);

      CREATE TABLE IF NOT EXISTS bot_bridge_requests (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE,
        workspace_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        command TEXT NOT NULL,
        status TEXT NOT NULL,
        response_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_bridge_requests_created ON bot_bridge_requests(created_at);

      CREATE TABLE IF NOT EXISTS bot_dispatches (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL DEFAULT 'default',
        bot_host_id TEXT NOT NULL,
        bot_workspace_id TEXT NOT NULL,
        bot_agent_id TEXT NOT NULL,
        target_host_id TEXT NOT NULL,
        target_project TEXT NOT NULL,
        target_workspace_id TEXT NOT NULL,
        target_agent_id TEXT NOT NULL,
        title TEXT NOT NULL,
        trigger_message_id TEXT,
        baseline_activity_at INTEGER NOT NULL,
        notify_on_finish INTEGER NOT NULL DEFAULT 1,
        outcome TEXT NOT NULL,
        callback_status TEXT NOT NULL DEFAULT 'none',
        callback_message_id TEXT,
        callback_payload TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        settled_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_dispatches_by_bot_ws ON bot_dispatches(bot_workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS bot_dispatches_by_target ON bot_dispatches(target_host_id, target_agent_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS bot_dispatches_active ON bot_dispatches(outcome, callback_status)
        WHERE outcome IN ('queued', 'running') OR callback_status = 'pending';

      CREATE TABLE IF NOT EXISTS bot_schedules (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        cron TEXT NOT NULL,
        timezone TEXT NOT NULL,
        prompt TEXT NOT NULL,
        target_mode TEXT NOT NULL,
        target_workspace_id TEXT,
        provider TEXT,
        model TEXT,
        thinking_option_id TEXT,
        mode_id TEXT,
        max_runs INTEGER,
        run_count INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        pause_reason TEXT,
        last_run_at INTEGER,
        next_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_schedules_due ON bot_schedules(status, next_run_at) WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS bot_schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL,
        scheduled_for INTEGER,
        bot_workspace_id TEXT,
        bot_agent_id TEXT,
        message_id TEXT,
        outcome TEXT NOT NULL,
        error TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        UNIQUE(schedule_id, scheduled_for)
      );
      CREATE INDEX IF NOT EXISTS bot_schedule_runs_by_sched ON bot_schedule_runs(schedule_id, started_at DESC);
      PRAGMA user_version=2;
    `);
    if (version < 3) db.exec(`
      CREATE TABLE IF NOT EXISTS bot_dispatch_events (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL DEFAULT 'default',
        bot_host_id TEXT NOT NULL,
        bot_workspace_id TEXT NOT NULL,
        bot_agent_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('update', 'check_in')),
        message_id TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_dispatch_events_created ON bot_dispatch_events(created_at);
      PRAGMA user_version=3;
    `);
    if (version < 4) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bot_folders (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL DEFAULT 'default',
          host_id TEXT NOT NULL,
          name TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS bot_folders_by_host ON bot_folders(host_id, sort_order, created_at);
      `);
      const cols = db.prepare("PRAGMA table_info(bot_threads)").all() as { name: string }[];
      if (!cols.some(c => c.name === "folder_id")) {
        db.exec("ALTER TABLE bot_threads ADD COLUMN folder_id TEXT;");
      }
      db.exec("PRAGMA user_version=4;");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
