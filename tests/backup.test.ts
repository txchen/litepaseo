import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { Store } from "../src/server/store.ts";
import { backup, restore } from "../src/server/backup.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "lp-backup-"));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("legacy migration backs up committed data and rolls back a failed migration", () => {
  const f = fixture();
  try {
    const path = join(f.root, "litepaseo.sqlite");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE hosts(id TEXT PRIMARY KEY,label TEXT,connection TEXT); INSERT INTO hosts VALUES('h','label','secret');");
    old.close();
    const migrated = new Store(f.root);
    assert.equal(migrated.hosts()[0].connection, "secret");
    assert.equal(migrated.db.prepare("PRAGMA user_version").get()!.user_version, 3);
    migrated.close();
    const backups = readdirSync(f.root).filter(n => n.startsWith("pre-migration"));
    assert.equal(backups.length, 1);
    const snapshot = new DatabaseSync(join(f.root, backups[0]));
    assert.equal(snapshot.prepare("PRAGMA user_version").get()!.user_version, 0);
    snapshot.close();
    new Store(f.root).close();
    assert.equal(readdirSync(f.root).filter(n => n.startsWith("pre-migration")).length, 1);

    const badDir = join(f.root, "bad"); mkdirSync(badDir);
    const bad = new DatabaseSync(join(badDir, "litepaseo.sqlite"));
    bad.exec("CREATE TABLE board(id INTEGER PRIMARY KEY,broken TEXT)"); bad.close();
    assert.throws(() => new Store(badDir));
    const check = new DatabaseSync(join(badDir, "litepaseo.sqlite"));
    assert.equal(check.prepare("PRAGMA user_version").get()!.user_version, 0);
    assert.equal(check.prepare("SELECT name FROM sqlite_master WHERE name='hosts'").get(), undefined);
    check.close();
  } finally { f.cleanup(); }
});

test("newer schemas and interrupted restores are refused", () => {
  const f = fixture();
  try {
    const db = new DatabaseSync(join(f.root, "litepaseo.sqlite"));
    db.exec("PRAGMA user_version=999"); db.close();
    assert.throws(() => new Store(f.root), /newer/);
    assert.equal(readdirSync(f.root).some(n => n.startsWith("pre-migration")), false);
    writeFileSync(join(f.root, ".restore-incomplete"), "interrupted");
    assert.throws(() => new Store(f.root), /interrupted restore/);
  } finally { f.cleanup(); }
});

test("live WAL backup restores all persisted data with private permissions; corruption and overwrite are rejected", async () => {
  const f = fixture();
  const home = join(f.root, "home"), archive = join(f.root, "backup"), target = join(f.root, "restored");
  const store = new Store(home);
  try {
    writeFileSync(join(home, "token"), "a".repeat(64));
    store.addHost("host", "secret-connection");
    store.setSetting("vapid", "private-push-key");
    store.setSetting("totp_secret", "private-totp-key");
    store.addSession({ id: "s", secretHash: "hash", label: "phone", created: 0, lastSeen: 0, expires: 1e15 });
    store.savePushSubscription({ endpoint: "https://push.example/1", sessionId: "s", p256dh: "key", auth: "auth", prefs: { attention: true, turns: true }, created: 0 });
    store.saveBoard(0, [{ id: "card", title: "Saved", column: "Todo", hostId: null, agentId: null }]);
    store.saveBotThread({ workspaceId: "w", hostId: "h", title: "Notes", pinned: true, createdAt: 10, updatedAt: 12, archivedAt: null, deletedAt: null });
    store.enrollBotAgent("h", "w", "a", "cookie");
    store.db.exec(`INSERT INTO bot_schedules(id,name,cron,timezone,prompt,target_mode,created_at,updated_at,status,pause_reason)
      VALUES('1','Daily','0 0 * * *','UTC','test','new',0,0,'active',NULL),('2','Weekly','0 0 * * 0','UTC','test','new',0,0,'paused','manual')`);
    backup(home, archive);
    assert.throws(() => backup(home, archive), /exist/i);
    await restore(archive, target);
    const restored = new Store(target);
    assert.deepEqual(restored.hosts(), store.hosts());
    assert.deepEqual(restored.board(), store.board());
    assert.deepEqual(restored.sessions(), store.sessions());
    assert.deepEqual(restored.pushSubscriptions(), store.pushSubscriptions());
    assert.equal(restored.setting("totp_secret"), "private-totp-key");
    assert.equal(restored.setting("vapid"), "private-push-key");
    assert.deepEqual(restored.botThread("w"), store.botThread("w"));
    assert.deepEqual(restored.botAgentToken("a"), store.botAgentToken("a"));
    assert.deepEqual(restored.db.prepare("SELECT * FROM bot_schedules ORDER BY id").all().map(r => [r.status, r.pause_reason]),
      [["paused", "restored_from_backup"], ["paused", "manual"]]);
    assert.equal(store.db.prepare("SELECT status FROM bot_schedules WHERE id='1'").get()!.status, "active");
    restored.close();
    assert.equal(readFileSync(join(target, "token"), "utf8"), "a".repeat(64));
    assert.equal(statSync(target).mode & 0o777, 0o700);
    for (const file of ["litepaseo.sqlite", "token"]) assert.equal(statSync(join(target, file)).mode & 0o777, 0o600);
    await assert.rejects(restore(archive, target), /empty/);
    writeFileSync(join(archive, "token"), "b".repeat(64));
    const invalid = join(f.root, "invalid");
    await assert.rejects(restore(archive, invalid), /checksum/);
    assert.deepEqual(readdirSync(invalid), ["service-lock.sqlite"]);
    const server = createServer();
    const locked = join(f.root, "locked"); mkdirSync(locked);
    await new Promise<void>(resolve => server.listen(join(locked, "control.sock"), resolve));
    try { await assert.rejects(restore(archive, locked), /EADDRINUSE/); }
    finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  } finally { store.close(); f.cleanup(); }
});

test("restore validates the advertised schema and leaves v1 migration to Store startup", async () => {
  const f = fixture();
  try {
    const home = join(f.root, "home"), archive = join(f.root, "backup"), target = join(f.root, "restored");
    const store = new Store(home);
    store.addHost("v1", "ws://example.invalid");
    store.close();
    writeFileSync(join(home, "token"), "legacy");
    backup(home, archive);
    const path = join(archive, "litepaseo.sqlite"), manifestPath = join(archive, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const db = new DatabaseSync(path);
    for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bot_%'").all())
      db.exec(`DROP TABLE ${row.name}`);
    db.close();
    const publish = (schema: number) => {
      manifest.schema = schema;
      manifest.files["litepaseo.sqlite"] = createHash("sha256").update(readFileSync(path)).digest("hex");
      writeFileSync(manifestPath, JSON.stringify(manifest));
    };
    publish(3);
    await assert.rejects(restore(archive, target), /no such table/);
    publish(1);
    await assert.rejects(restore(archive, target), /failed validation/);
    const legacy = new DatabaseSync(path);
    legacy.exec("PRAGMA user_version=1");
    legacy.close();
    publish(1);
    await restore(archive, target);
    const restored = new Store(target);
    assert.equal(restored.hosts()[0].label, "v1");
    assert.equal(restored.db.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.equal(restored.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name LIKE 'bot_%'").get()?.n, 7);
    assert.ok(readdirSync(target).some(n => n.startsWith("pre-migration-v1-")));
    restored.close();
  } finally { f.cleanup(); }
});

test("Store upgrades schema v2 to dispatch events once and retains snapshots across reopen", () => {
  const f = fixture();
  try {
    const old = new Store(f.root);
    old.db.exec("DROP TABLE bot_dispatch_events; PRAGMA user_version=2");
    old.close();
    const upgraded = new Store(f.root);
    const event = { id: "e", botId: "default", botHostId: "h", botAgentId: "a", botWorkspaceId: "w", kind: "update" as const,
      messageId: "m", createdAt: 123, attempts: [] };
    upgraded.insertDispatchEvent(event);
    upgraded.close();
    const reopened = new Store(f.root);
    assert.deepEqual(reopened.dispatchEvent(event.id, event), event);
    assert.equal(readdirSync(f.root).filter(n => n.startsWith("pre-migration-v2-")).length, 1);
    reopened.close();
  } finally { f.cleanup(); }
});
