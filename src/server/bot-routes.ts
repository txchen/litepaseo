import { z } from "zod";
import { LABEL_COLORS, MAX_BOT_AUTO_COMPACT_TOKENS, MIN_BOT_AUTO_COMPACT_TOKENS, type BotMessage } from "../shared/wire.ts";
import type { BotManager } from "./bot-manager.ts";
import { contextAttachments, hostPath, HttpError, type App, type RouteContext } from "./route-context.ts";
import { timelineTitle } from "./suggestion-routes.ts";
import { eventStream } from "./sse.ts";
import type { VersionedCollection } from "./versioned-collection.ts";

const name = z.string().trim().min(1).max(200);
const launch = z.object({
  provider: name, model: z.string().trim().min(1).max(300), modeId: name.optional(), thinkingOptionId: name.optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(), enableGenUi: z.boolean().optional(),
  autoCompactTokens: z.number().int().min(MIN_BOT_AUTO_COMPACT_TOKENS).max(MAX_BOT_AUTO_COMPACT_TOKENS).nullable().optional(),
});
const promptText = z.string().max(100_000).optional();
const create = z.object({ title: name.optional(), initialPrompt: promptText, prompt: promptText, attachments: contextAttachments.optional(), folderId: name.nullable().optional() });
const folderName = z.string().trim().min(1).max(80);

function optionalJson(text: string): unknown {
  try { return JSON.parse(text || "{}"); }
  catch (error) {
    if (error instanceof SyntaxError) throw new HttpError(400, "Invalid JSON");
    throw error;
  }
}

function cursor<T>(collection: VersionedCollection<T>, generation?: string, since?: string) {
  let last = generation === collection.generation && Number.isInteger(Number(since)) ? Number(since) : -1;
  return () => {
    const changes = collection.changesSince(last);
    last = collection.seq;
    if (changes?.length === 0) return null;
    return { generation: collection.generation, seq: last, ...(changes ? { changes } : { snapshot: collection.snapshot() }) };
  };
}

export function registerBotRoutes(app: App, ctx: RouteContext, bot: BotManager) {
  const { store, hosts, streamValidity, encodingOf } = ctx;
  app.get("/api/bot", c => c.json(bot.state()));
  app.post("/api/bot/enable", async c => {
    const input = launch.extend({ hostId: name, botCwd: hostPath.default("~/.litepaseo-bot"), existing: z.boolean().default(false) }).strict().parse(await c.req.json());
    const thread = await bot.exclusive("config", () => bot.enable(input));
    return c.json({ ...bot.state(), thread });
  });
  app.post("/api/bot/disable", async c => {
    await bot.exclusive("config", () => bot.disable());
    return c.json(bot.state());
  });
  app.patch("/api/bot/config", async c => {
    const optionalId = name.nullable().transform(value => value ?? undefined).optional();
    const input = launch.partial().extend({ modeId: optionalId, thinkingOptionId: optionalId }).strict().parse(await c.req.json());
    await bot.exclusive("config", async () => bot.patch(input));
    return c.json(bot.state());
  });
  app.post("/api/bot/repair", async c => {
    await bot.exclusive("config", () => bot.repair());
    return c.json(bot.state());
  });
  app.post("/api/bot/sync-projects", async c => {
    await bot.sync();
    return c.json({ ok: true });
  });
  app.post("/api/bot/threads", async c => {
    const { title, initialPrompt, prompt, attachments, folderId } = create.parse(optionalJson(await c.req.text()));
    return c.json(await bot.newThread(title, prompt ?? initialPrompt, { attachments, folderId }), 201);
  });
  app.get("/api/bot/threads/archived", c => {
    const { limit, offset, q } = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(30),
      offset: z.coerce.number().int().nonnegative().default(0),
      q: z.string().max(200).optional(),
    }).parse(c.req.query());
    return c.json(store.archivedBotThreads(bot.enabled().hostId, limit, offset, q ?? ""));
  });
  app.get("/api/bot/folders", c => c.json({ folders: store.botFolders(bot.enabled().hostId) }));
  app.post("/api/bot/folders", async c => {
    const { name } = z.object({ name: folderName }).strict().parse(optionalJson(await c.req.text()));
    return c.json(bot.createFolder(name), 201);
  });
  app.post("/api/bot/folders/reorder", async c => {
    const { ids } = z.object({ ids: z.array(name).min(1).max(200) }).strict().parse(optionalJson(await c.req.text()));
    return c.json({ folders: bot.reorderFolders(ids) });
  });
  app.patch("/api/bot/folders/:id", async c => {
    const patch = z.object({ name: folderName.optional(), sortOrder: z.number().int().min(0).max(100_000).optional() })
      .strict().refine(p => p.name !== undefined || p.sortOrder !== undefined, "Provide name or sortOrder.")
      .parse(optionalJson(await c.req.text()));
    return c.json(bot.updateFolder(c.req.param("id"), patch));
  });
  app.delete("/api/bot/folders/:id", c => c.json(bot.deleteFolder(c.req.param("id"))));
  app.post("/api/bot/threads/:ws/folder", async c => {
    const { folderId } = z.object({ folderId: name.nullable() }).strict().parse(optionalJson(await c.req.text()));
    return c.json(bot.moveThreadToFolder(c.req.param("ws"), folderId));
  });
  app.get("/api/bot/labels", async c => {
    const driver = bot.workspaceDriver();
    if (typeof driver.listWorkspaceLabels !== "function") return c.json({ labels: [] });
    return c.json({ labels: (await driver.listWorkspaceLabels()).labels ?? [] });
  });
  const labelName = z.string().trim().min(1).max(60);
  const assignment = z.object({ name: labelName, color: z.enum(LABEL_COLORS).default("blue"), assigned: z.boolean() }).strict();
  app.post("/api/bot/threads/:ws/labels", async c => {
    const { name, color, assigned } = assignment.parse(optionalJson(await c.req.text()));
    const workspaceId = c.req.param("ws"), driver = bot.workspaceDriver(workspaceId);
    if (typeof driver.setWorkspaceLabel !== "function") throw new HttpError(409, "Workspace labels are unsupported on this host.");
    return c.json(await driver.setWorkspaceLabel({ workspaceId, label: { name, color }, assigned }));
  });
  app.delete("/api/bot/labels/:name", async c => {
    const driver = bot.workspaceDriver();
    if (typeof driver.deleteWorkspaceLabel !== "function") throw new HttpError(409, "Workspace labels are unsupported on this host.");
    return c.json(await driver.deleteWorkspaceLabel({ name: labelName.parse(c.req.param("name")) }));
  });
  app.post("/api/bot/threads/:ws/read", async c => {
    const ws = c.req.param("ws");
    await bot.workspaceDriver(ws).clearWorkspaceAttention(ws);
    return c.json({ ok: true });
  });
  app.post("/api/bot/threads/:ws/unread", async c => {
    const ws = c.req.param("ws");
    await bot.workspaceDriver(ws).markWorkspaceUnread(ws);
    return c.json({ ok: true });
  });
  app.post("/api/bot/threads/:ws/agents", async c => {
    const ws = c.req.param("ws");
    const { initialPrompt } = create.parse(optionalJson(await c.req.text()));
    return c.json(await bot.exclusive(ws, () => bot.addAgent(ws, initialPrompt)), 201);
  });
  const removal = z.object({ scheduleAction: z.enum(["pause", "retarget"]).optional(), retargetWorkspaceId: name.optional() }).strict();
  const update = (ws: string, change: Parameters<BotManager["update"]>[1], options?: z.infer<typeof removal>) =>
    bot.exclusive(ws, () => bot.update(ws, change, options));
  app.post("/api/bot/threads/:ws/title", async c => c.json(await update(c.req.param("ws"), z.object({ title: name }).parse(await c.req.json()))));
  app.post("/api/bot/threads/:ws/auto-title", async c => {
    const ws = c.req.param("ws");
    const { agentId } = z.object({ agentId: name.optional() }).parse(optionalJson(await c.req.text()));
    const { hostId } = bot.enabled();
    const thread = bot.threads.get(ws);
    if (!thread || thread.hostId !== hostId) throw new HttpError(404, "Bot thread not found.");
    const agent = hosts.botAgents.snapshot().filter(a => a.hostId === hostId && a.workspaceId === ws && (!agentId || a.id === agentId))
      .sort((a, b) => b.activityAt - a.activityAt)[0];
    if (!agent) throw new HttpError(409, "No active agent in this Bot thread.");
    const title = await timelineTitle(c, ctx, hostId, agent.id);
    if (typeof title !== "string") return title;
    if (bot.threads.get(ws)?.title !== thread.title || bot.enabled().hostId !== hostId)
      throw new HttpError(409, "Bot thread changed while generating a title.");
    await update(ws, { title });
    return c.json({ title, previousTitle: thread.title });
  });
  app.post("/api/bot/threads/:ws/pin", async c => c.json(await update(c.req.param("ws"), z.object({ pinned: z.boolean() }).parse(await c.req.json()))));
  app.post("/api/bot/threads/:ws/archive", async c => c.json(await update(c.req.param("ws"), "archive", removal.parse(optionalJson(await c.req.text())))));
  app.post("/api/bot/threads/:ws/restore", async c => c.json(await update(c.req.param("ws"), "restore")));
  app.delete("/api/bot/threads/:ws", async c => c.json(await update(c.req.param("ws"), "delete", removal.parse(optionalJson(await c.req.text())))));
  app.get("/api/bot/schedules", c => c.json(bot.scheduler.list()));
  app.post("/api/bot/schedules", async c => c.json(bot.scheduler.write(await c.req.json()), 201));
  app.patch("/api/bot/schedules/:id", async c => c.json(bot.scheduler.write(await c.req.json(), c.req.param("id"))));
  app.delete("/api/bot/schedules/:id", c => c.json(bot.scheduler.delete(c.req.param("id"))));
  app.post("/api/bot/schedules/:id/pause", c => c.json(bot.scheduler.pause(c.req.param("id"))));
  app.post("/api/bot/schedules/:id/resume", c => c.json(bot.scheduler.resume(c.req.param("id"))));
  app.post("/api/bot/schedules/:id/run", async c => c.json(await bot.scheduler.run(c.req.param("id"))));
  app.post("/api/bot/schedules/:id/stop", async c => c.json(await bot.scheduler.stop(c.req.param("id"))));
  app.get("/api/bot/schedules/:id/logs", c => {
    const id = c.req.param("id");
    if (!store.botSchedule(id)) throw new HttpError(404, "Schedule not found.");
    return c.json(store.botScheduleLogs(id));
  });
  app.get("/api/bot/threads/:ws/schedule-runs", c => {
    const ws = c.req.param("ws");
    const thread = store.botThread(ws);
    if (!thread || thread.hostId !== bot.enabled().hostId || thread.deletedAt) throw new HttpError(404, "Bot thread not found.");
    return c.json({ items: store.botThreadScheduleRuns(ws), compactions: store.botThreadCompactions(ws) });
  });
  app.get("/api/bot/dispatches", c => {
    const { botWorkspaceId, activeOnly, limit, offset } = z.object({ botWorkspaceId: name.optional(),
      activeOnly: z.enum(["0", "1", "true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(30),
      offset: z.coerce.number().int().nonnegative().default(0) }).parse(c.req.query());
    const rows = store.dispatches({ botHostId: bot.enabled().hostId, botWorkspaceId, activeOnly: activeOnly === "1" || activeOnly === "true", limit: limit + 1, offset });
    return c.json({ items: rows.slice(0, limit).map(d => bot.dispatcher.view(d)), nextOffset: rows.length > limit ? offset + limit : null });
  });
  app.get("/api/bot/events/:id", c => {
    const identifier = z.string().min(1).max(200);
    const { botHostId, botWorkspaceId, botAgentId, messageId, reports } = z.object({
      botHostId: identifier, botWorkspaceId: identifier, botAgentId: identifier, messageId: identifier, reports: z.enum(["0", "1"]).optional(),
    }).parse(c.req.query());
    const event = bot.enabled().hostId === botHostId && store.dispatchEvent(c.req.param("id"), { botHostId, botWorkspaceId, botAgentId });
    if (!event || event.messageId !== messageId) throw new HttpError(404, "Dispatch event not found.");
    c.header("Cache-Control", "no-store");
    if (reports !== "1") for (const attempt of event.attempts) delete attempt.reportExcerpt;
    return c.json(event);
  });
  app.get("/api/bot/dispatch-origin", c => {
    const { host, workspace } = z.object({ host: name, workspace: name }).parse(c.req.query());
    const config = store.botConfig();
    return c.json(config?.enabled ? store.dispatchOrigin(config.hostId, host, workspace) : null);
  });
  app.get("/api/bot/files", async c => c.json(await bot.repo().list(hostPath.parse(c.req.query("path") ?? "."), c.req.query("includeLocal") === "1")));
  app.get("/api/bot/file", async c => c.json(await bot.repo().read(hostPath.parse(c.req.query("path")), c.req.query("includeLocal") === "1")));
  app.put("/api/bot/file", async c => {
    const input = z.object({ path: hostPath, content: z.string(), expectedModifiedAt: name, expectedRevision: name.optional() }).parse(await c.req.json());
    return c.json(await bot.repo().write(input.path, input.content, { modifiedAt: input.expectedModifiedAt, revision: input.expectedRevision }));
  });
  app.post("/api/bot/files", async c => {
    const { path, kind } = z.object({ path: hostPath, kind: z.enum(["file", "directory"]) }).parse(await c.req.json());
    await bot.repo().create(path, kind);
    return c.json({ ok: true }, 201);
  });
  app.get("/api/bot/git/commits", async c => c.json(await bot.repo().commits()));
  app.get("/api/bot/git/diff", async c => c.json(await bot.repo().diff(z.string().regex(/^[a-f\d]{4,80}$/i).parse(c.req.query("sha")), hostPath.parse(c.req.query("path")))));
  app.get("/api/bot/stream", c => eventStream(c.req.raw.signal, send => {
    const dispatches = cursor(bot.dispatcher.views, c.req.query("dgeneration"), c.req.query("dsince"));
    const schedules = cursor(bot.scheduler.views, c.req.query("sgeneration"), c.req.query("ssince"));
    const folders = cursor(bot.folders, c.req.query("fgeneration"), c.req.query("fsince"));
    const threads = cursor(bot.threads, c.req.query("tgeneration"), c.req.query("tsince"));
    const agents = cursor(hosts.botAgents, c.req.query("generation"), c.req.query("since"));
    let stateJson = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const state = bot.state(), json = JSON.stringify(state);
      if (json !== stateJson) send({ type: "state", state } satisfies BotMessage);
      stateJson = json;
      const f = folders(), t = threads(), a = agents(), d = dispatches(), s = schedules();
      if (s) send({ type: "schedules", ...s } satisfies BotMessage);
      if (d) send({ type: "dispatches", ...d } satisfies BotMessage);
      if (f) send({ type: "folders", ...f } satisfies BotMessage);
      if (t) send({ type: "threads", ...t } satisfies BotMessage);
      if (a) send({ type: "agents", ...a } satisfies BotMessage);
    };
    const stop = bot.onChange(() => { timer ??= setTimeout(flush, 50); });
    flush();
    return () => { clearTimeout(timer); stop(); };
  }, streamValidity(c), encodingOf(c)));
}
