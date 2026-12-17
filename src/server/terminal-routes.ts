import { z } from "zod";
import { eventStream } from "./sse.ts";
import { hostPath as path, type App, type RouteContext } from "./route-context.ts";

const TERMINAL_FLUSH_MS = 16;

const clampSize = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};

export function registerTerminalRoutes(app: App, { hosts, streamValidity, encodingOf }: RouteContext) {
  app.get("/api/hosts/:host/terminals", async (c) => {
    const cwd = path.parse(c.req.query("cwd"));
    const result = await hosts.get(c.req.param("host")).driver.listTerminals(cwd);
    return c.json((result.terminals ?? []).map((t) => ({ id: t.id, name: t.name, title: t.title ?? null, cwd: t.cwd })));
  });

  app.post("/api/hosts/:host/terminals", async (c) => {
    const input = z
      .object({
        cwd: path,
        rows: z.number().int().min(4).max(500),
        cols: z.number().int().min(10).max(1000),
        name: z.string().max(80).optional(),
        profileId: z.string().optional(),
      })
      .parse(await c.req.json());
    const driver = hosts.get(c.req.param("host")).driver;
    const profile = input.profileId
      ? (await driver.getDaemonConfig()).config.terminalProfiles?.find((p) => p.id === input.profileId)
      : undefined;
    if (input.profileId && !profile) return c.json({ error: "Terminal profile no longer exists. Reload profiles." }, 409);
    const result = await driver.createTerminal(input.cwd, input.name ?? profile?.name, undefined, {
      ...(profile ? { command: profile.command, args: profile.args } : {}),
      size: { rows: input.rows, cols: input.cols },
    });
    if (!result.terminal) return c.json({ error: result.error ?? "Could not open a terminal" }, 502);
    return c.json({ id: result.terminal.id, name: result.terminal.name, title: result.terminal.title ?? null, cwd: result.terminal.cwd }, 201);
  });

  app.delete("/api/hosts/:host/terminals/:id", async (c) => {
    await hosts.get(c.req.param("host")).driver.killTerminal(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/hosts/:host/terminals/:id/input", async (c) => {
    const input = z
      .union([
        z.object({ data: z.string().min(1).max(64 * 1024) }),
        z.object({ rows: z.number().int().min(4).max(500), cols: z.number().int().min(10).max(1000) }),
      ])
      .parse(await c.req.json());
    const { driver } = hosts.get(c.req.param("host"));
    driver.sendTerminalInput(
      c.req.param("id"),
      "data" in input ? { type: "input", data: input.data } : { type: "resize", rows: input.rows, cols: input.cols },
    );
    return c.json({ ok: true });
  });

  app.get("/api/hosts/:host/terminals/:id/stream", (c) => {
    const { driver } = hosts.get(c.req.param("host"));
    const id = c.req.param("id");
    const rows = clampSize(c.req.query("rows"), 24, 4, 500);
    const cols = clampSize(c.req.query("cols"), 80, 10, 1000);
    return eventStream(
      c.req.raw.signal,
      (send) => {
        let pending: Uint8Array[] = [];
        let timer: ReturnType<typeof setTimeout> | undefined;
        const flush = () => {
          timer = undefined;
          if (!pending.length) return;
          send({ t: "o", d: Buffer.concat(pending).toString("base64") });
          pending = [];
        };
        const push = (bytes: Uint8Array) => {
          pending.push(bytes);
          timer ??= setTimeout(flush, TERMINAL_FLUSH_MS);
        };
        const subscription = driver.observeTerminal(
          id,
          (event) => {
            if (event.type === "output") push(event.data);
            else if (event.replay.type === "begin") {
              pending = [];
              send({ t: "reset" });
            } else if (event.replay.type === "data") push(event.replay.data);
          },
          { restore: { mode: "full-snapshot", scrollbackLines: 5000, size: { rows, cols } } },
        );
        let exited = false;
        const finishExit = () => {
          if (exited) return;
          exited = true;
          clearTimeout(timer);
          flush();
          send({ t: "exit" });
        };
        const stop = subscription.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "terminal_stream_exit") finishExit();
          },
          error: finishExit,
        });
        subscription.ready.catch(finishExit);
        return () => {
          clearTimeout(timer);
          stop();
          void subscription.release().catch(() => {});
        };
      },
      streamValidity(c),
      encodingOf(c),
    );
  });
}
