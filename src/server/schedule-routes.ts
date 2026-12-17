import { z } from "zod";
import { errorMessage, hostPath as path, type App, type Ctx, type RouteContext } from "./route-context.ts";

export function registerScheduleRoutes(app: App, { hosts, store }: RouteContext) {
  app.get("/api/schedules", async (c) => {
    const results = await Promise.all(
      store.hosts().map(async (h) => {
        try {
          if (hosts.state(h.id) !== "connected") return { hostId: h.id, schedules: [], error: "Host is offline" };
          const list = await hosts.get(h.id).driver.scheduleList();
          return { hostId: h.id, schedules: list.schedules ?? [], error: list.error ?? null };
        } catch (error) {
          return { hostId: h.id, schedules: [], error: errorMessage(error, "Schedules unavailable") };
        }
      }),
    );
    return c.json(results);
  });

  app.post("/api/hosts/:host/schedules", async (c) => {
    const input = z
      .object({
        name: z.string().trim().max(120).optional(),
        prompt: z.string().trim().min(1).max(20000),
        cron: z.string().trim().min(9).max(120),
        timezone: z.string().max(80).optional(),
        cwd: path,
        provider: z.string().min(1).max(200),
        model: z.string().min(1).max(300).optional(),
        thinkingOptionId: z.string().min(1).max(200).optional(),
        archiveOnFinish: z.boolean().default(true),
        runOnCreate: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const result = await hosts.get(c.req.param("host")).driver.scheduleCreate({
      prompt: input.prompt,
      name: input.name || null,
      cadence: { type: "cron", expression: input.cron, ...(input.timezone ? { timezone: input.timezone } : {}) },
      target: {
        type: "new-agent",
        config: {
          provider: input.provider,
          cwd: input.cwd,
          ...(input.model ? { model: input.model } : {}),
          ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
          archiveOnFinish: input.archiveOnFinish,
          isolation: "local",
          title: input.name || null,
        },
      },
      runOnCreate: input.runOnCreate,
    });
    if (result.error) return c.json({ error: result.error }, 400);
    return c.json(result.schedule, 201);
  });

  app.patch("/api/hosts/:host/schedules/:id", async (c) => {
    const input = z
      .object({
        name: z.string().trim().max(120).nullable().optional(),
        prompt: z.string().trim().min(1).max(20000).optional(),
        cron: z.string().trim().min(9).max(120).optional(),
        timezone: z.string().max(80).optional(),
        cwd: path.optional(),
        provider: z.string().min(1).max(200).optional(),
        model: z.string().min(1).max(300).nullable().optional(),
        archiveOnFinish: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const agentConfig = {
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.archiveOnFinish !== undefined ? { archiveOnFinish: input.archiveOnFinish } : {}),
    };
    const result: any = await hosts.get(c.req.param("host")).driver.scheduleUpdate({
      id: c.req.param("id"),
      ...(input.name !== undefined ? { name: input.name || null } : {}),
      ...(input.prompt ? { prompt: input.prompt } : {}),
      ...(input.cron ? { cadence: { type: "cron" as const, expression: input.cron, ...(input.timezone ? { timezone: input.timezone } : {}) } } : {}),
      ...(Object.keys(agentConfig).length ? { newAgentConfig: agentConfig } : {}),
    });
    if (result?.error) return c.json({ error: result.error }, 400);
    return c.json(result?.schedule ?? { ok: true });
  });

  const action = (name: "pause" | "resume" | "run" | "delete" | "logs") => async (c: Ctx) => {
    const { driver } = hosts.get(c.req.param("host")!);
    const options = { id: c.req.param("id")! };
    const result: any =
      name === "pause" ? await driver.schedulePause(options)
      : name === "resume" ? await driver.scheduleResume(options)
      : name === "run" ? await driver.scheduleRunOnce(options)
      : name === "delete" ? await driver.scheduleDelete(options)
      : await driver.scheduleLogs(options);
    if (result?.error) return c.json({ error: result.error }, 400);
    return c.json(name === "logs" ? { runs: (result.runs ?? []).slice(-50).reverse() } : { ok: true });
  };
  app.post("/api/hosts/:host/schedules/:id/pause", action("pause"));
  app.post("/api/hosts/:host/schedules/:id/resume", action("resume"));
  app.post("/api/hosts/:host/schedules/:id/run", action("run"));
  app.delete("/api/hosts/:host/schedules/:id", action("delete"));
  app.get("/api/hosts/:host/schedules/:id/logs", action("logs"));
}
