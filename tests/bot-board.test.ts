import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createApp } from "../src/server/app.ts";
import { boardSchema } from "../src/server/board.ts";
import { bridgeScript } from "../src/server/bot-bridge-script.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import type { Board } from "../src/shared/wire.ts";
import { daemon } from "./bot-daemon.ts";

const card = { id: randomUUID(), title: "Idea", column: "Backlog", hostId: null, agentId: null };
test("board tags trim, drop blanks, preserve the first spelling and enforce limits after deduplication", () => {
  const parse = (tags: unknown[]) => boardSchema.parse({ revision: 0, cards: [{ ...card, tags }] }).cards[0].tags;
  assert.deepEqual(parse([" One ", "one", " ONE", "  ", "two"]), ["One", "two"]);
  const ten = Array.from({ length: 10 }, (_, i) => `${i}`.repeat(40));
  assert.deepEqual(parse([...ten, ten[0]]), ten);
  assert.throws(() => parse([...ten, "extra"]));
  assert.throws(() => parse(["x".repeat(41)]));
  assert.throws(() => parse([123]));
});

const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
async function boardEvents(app: ReturnType<typeof createApp>, signal: AbortSignal, query = "") {
  const response = await app.request("/api/stream" + query, { signal, headers });
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return async (): Promise<Board> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end === -1) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Stream ended before board update");
        buffer += value;
        continue;
      }
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!event.startsWith("data: ")) continue;
      const message = JSON.parse(event.slice(6));
      if (message.type === "board") return message.board;
    }
  };
}

test("all HTTP Plan writes broadcast committed revisions and persist Bot links without replacing conversation links", { timeout: 10000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "lp-board-"));
  const store = new Store(home), app = createApp(store, new Hosts(), "test-token", home);
  const controller = new AbortController();
  t.after(() => { controller.abort(); app.dispose(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const next = await boardEvents(app, controller.signal);
  const path = `/cards/${card.id}`;
  const request = (method: string, suffix: string, body?: unknown) => app.request("/api/board" + suffix, { method, headers, body: JSON.stringify(body) });
  const write = async (method: string, suffix: string, body?: unknown) => {
    const res = await request(method, suffix, body);
    assert.ok(res.ok);
    const board = await res.json();
    assert.deepEqual(await next(), board);
    return board.cards[0];
  };
  const initial = await write("PUT", "", { revision: 0, cards: [{ ...card, tags: [" Work ", "work"], botWorkspaceId: "first" }] });
  assert.deepEqual(initial, { ...card, tags: ["Work"], botWorkspaceId: "first" });
  assert.equal((await request("PUT", "", { revision: 0, cards: [] })).status, 409);
  for (const bad of [{ tags: ["a".repeat(41)] }, { botWorkspaceId: " " }, { column: "Later" }])
    assert.equal((await request("PATCH", path, bad)).status, 400);
  const updated = await write("PATCH", path, { tags: [" Web", "WEB"], botWorkspaceId: "second", link: { hostId: "h", agentId: "a" } });
  assert.deepEqual([updated.tags, updated.botWorkspaceId, updated.agentId], [["Web"], "second", "a"]);
  const commented = await write("POST", path + "/comments", { text: "Note" });
  const final = await write("DELETE", path + "/comments/" + commented.comments[0].id);
  assert.deepEqual(final.comments, []);
  const reopened = new Store(home);
  try { assert.deepEqual(reopened.board(), { revision: 4, cards: [final] }); } finally { reopened.close(); }
  const catchUp = await boardEvents(app, controller.signal, "?boardRevision=1");
  assert.deepEqual(await catchUp(), store.board());
  assert.equal((await write("PATCH", path, { botWorkspaceId: null })).agentId, "a");
});

test("installed lpbot.mjs manages Plan cards over the authenticated bridge and streams edits and deletions", { timeout: 30000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "lp-board-bot-")), cwd = join(home, "bot");
  mkdirSync(cwd);
  const store = new Store(home), hosts = new Hosts();
  const bot = daemon("bot", cwd), worker = daemon("linux", "/home/demo");
  const host = store.addHost("bot", "local"), target = store.addHost("linux", "local");
  const workspaceId = "wks_aaaaaaaaaaaaaaaa", agentId = randomUUID(), cookie = randomUUID();
  store.setBotConfig({ enabled: true, configGeneration: 1, hostId: host.id, botCwd: cwd, provider: "pi", model: "test" });
  store.saveBotThread({ workspaceId, hostId: host.id, title: "Coordinator", pinned: false, createdAt: 1, updatedAt: 1, deletedAt: null, archivedAt: null });
  store.enrollBotAgent(host.id, workspaceId, agentId, cookie);
  bot.workspace(workspaceId); bot.agent(agentId, workspaceId);
  worker.workspace("visible"); worker.agent("worker", "visible");
  const app = createApp(store, hosts, "test-token", home), controller = new AbortController();
  t.after(async () => { controller.abort(); app.dispose(); await hosts.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  hosts.attach(host.id, bot.driver as never, bot.api as never);
  hosts.attach(target.id, worker.driver as never, worker.api as never);
  const next = await boardEvents(app, controller.signal);
  while (!bot.state.file) await delay(5, undefined, { signal: t.signal });
  // Forward the actual script's wakeup to the test daemon's observeFile subscription.
  watch(join(cwd, ".local/bridge/wakeup"), { signal: controller.signal }, () => bot.state.file?.update({ type: "fs.file.update" }));
  async function run(args: string[], stdin = "") {
    const child = promisify(execFile)(process.execPath, [".local/bin/lpbot.mjs", ...args], {
      cwd, env: { ...process.env, PASEO_AGENT_ID: agentId, LITEPASEO_BOT_COOKIE: cookie }, timeout: 5000,
    });
    child.child.stdin!.end(stdin);
    return (await child).stdout;
  }
  const board = async (args: string[], stdin?: string) => JSON.parse(await run(["board", ...args], stdin));
  async function edit(args: string[], stdin?: string) {
    const result = await board(args, stdin);
    const event = await next();
    assert.deepEqual(event, store.board());
    assert.deepEqual(event.cards.find(c => c.id === result.id), result);
    return result;
  }
  assert.match(await run(["--help"]), /board add/);
  const help = await run(["board", "--help"]);
  assert.match(help, /board comment <id> .*--text .*--stdin/);
  assert.match(help, /board delete <id>/);
  const task = await edit(["add", "--title", "Ship", "--column", "Backlog", "--tag", "Docs", "--tag", "Test", "--tags", "docs, Web", "--description", "-", "--link-current"], "Long\n**notes**");
  assert.deepEqual([task.column, task.tags, task.botWorkspaceId, task.description], ["Backlog", ["Docs", "Test", "Web"], workspaceId, "Long\n**notes**"]);
  const other = await edit(["add", "--title", "Other"]);
  assert.equal(other.column, "Todo");
  const matches = await board(["list", "--column", "Backlog", "--tag", "docs", "--query", "NOTES"]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, task.id);
  assert.deepEqual(await board(["list", "--column", "Doing"]), []);
  const updated = await edit(["update", task.id, "--title", "Release", "--tag", "CI", "--column", "Doing", "--link-host", "linux", "--link-agent", "worker"]);
  assert.deepEqual([updated.title, updated.tags, updated.column, updated.hostId, updated.agentId, updated.botWorkspaceId], ["Release", ["CI"], "Doing", target.id, "worker", null]);
  const commented = await edit(["comment", task.id, "--text", "-"], "  Started  ");
  assert.equal(commented.comments[0].text, "Started");
  assert.deepEqual(await board(["show", task.id]), commented);
  const piped = await edit(["comment", task.id, "--stdin"], "  Next\nstep  ");
  assert.equal(piped.comments.at(-1).text, "Next\nstep");
  const explicit = await edit(["comment", task.id, "--stdin", "--text", "Explicit"], "Ignored");
  assert.equal(explicit.comments.at(-1).text, "Explicit");
  const linked = await edit(["update", task.id, "--link-current", "--clear-tags"]);
  assert.deepEqual([linked.tags, linked.agentId, linked.botWorkspaceId], [[], null, workspaceId]);
  const done = await edit(["update", task.id, "--column", "Done", "--unlink"]);
  assert.equal(done.botWorkspaceId, null);
  const before = store.board();
  await assert.rejects(board(["delete"]), { code: 1, stderr: "Missing card ID\n" });
  await assert.rejects(board(["update", task.id, "--unlink", "--link-current"]), { stderr: "Conflicting link options\n" });
  await assert.rejects(board(["update", task.id, "--column", "Later"]), {
    stderr: 'column: Invalid option: expected one of "Backlog"|"Todo"|"Doing"|"Done"\n',
  });
  await assert.rejects(board(["add", "--title", "Invalid", "--tag", "a".repeat(41)]), {
    stderr: "tags.0: Too big: expected string to have <=40 characters\n",
  });
  await assert.rejects(board(["comment", task.id, "--stdin"], "  "), {
    stderr: "text: Too small: expected string to have >=1 characters\n",
  });
  assert.deepEqual(store.board(), before);
  assert.deepEqual(await board(["delete", task.id]), { ok: true });
  const after = { revision: before.revision + 1, cards: [other] };
  assert.deepEqual(await next(), after);
  await assert.rejects(board(["delete", task.id]), { code: 1, stderr: "Task not found\n" });
  assert.deepEqual(store.board(), after);
  assert.match(bridgeScript, /\/\/\s+board list /);
  assert.match(bridgeScript, /\/\/\s+board add /);
});
