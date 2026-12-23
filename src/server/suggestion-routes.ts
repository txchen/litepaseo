import { z } from "zod";
import { BtwError, buildBtwLiveStatus, extractBtwContext, streamBtwAnswer } from "./btw.ts";
import {
  NextSuggestionCache,
  NextSuggestionError,
  clearNextSuggestion,
  defaultPiRunner,
  generateNextSuggestion,
  generateTitle,
  type SuggestionMessage,
  nextSuggestionConfig,
  nextSuggestionSettings,
  resolveNextSuggestionUpdate,
  saveNextSuggestion,
} from "./next-suggestion.ts";
import { errorMessage, type App, type Ctx, type RouteContext } from "./route-context.ts";

const BtwRequest = z.object({
  question: z.string().trim().min(1).max(8_000),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(16_000),
      }),
    )
    .max(16)
    .default([]),
});

const PredictRequest = z.object({
  lastSeqEnd: z.number().int().nonnegative(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(12_000),
      }),
    )
    .min(1)
    .max(20),
});

export async function timelineTitle(c: Ctx, { store, fetch, hosts, pi }: RouteContext, host: string, agent: string) {
  const config = nextSuggestionConfig(store);
  if (!config) return c.json({ error: "Configure an AI helper in Settings first." }, 409);
  if (!config.autoTitle) return c.json({ error: "AI session renaming is turned off in Settings." }, 409);
  const { driver } = hosts.get(host);
  const { signal } = c.req.raw;
  const { entries } = await driver.fetchAgentTimeline(agent, {
    direction: "tail", limit: 200, projection: "projected", wholeTurns: false,
  });
  if (signal.aborted) return new Response(null, { status: 499 });
  const messages: SuggestionMessage[] = [];
  let remaining = 12_000;
  for (let i = entries.length - 1; i >= 0 && remaining > 0 && messages.length < 20; i--) {
    const { item } = entries[i];
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if (typeof item.text !== "string") continue;
    const text = item.text.trim().slice(0, Math.min(4000, remaining));
    if (!text) continue;
    messages.unshift({ role: item.type === "user_message" ? "user" : "assistant", text });
    remaining -= text.length;
  }
  if (!messages.length) return c.json({ error: "No user or assistant text to title." }, 400);
  try {
    const title = await generateTitle(config, messages, fetch, signal, pi);
    if (signal.aborted) return new Response(null, { status: 499 });
    return title;
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof NextSuggestionError) return c.json({ error: error.message }, error.status);
    throw error;
  }
}

export function registerSuggestionRoutes(app: App, ctx: RouteContext) {
  const { store, fetch, hosts, pi } = ctx;
  const cache = new NextSuggestionCache();
  const piRunner = pi ?? defaultPiRunner;
  let settingsRevision = 0;

  app.get("/api/next-suggestion", (c) => c.json(nextSuggestionSettings(store)));
  app.get("/api/next-suggestion/pi", async (c) => c.json(await piRunner.detect()));
  app.put("/api/next-suggestion", async (c) => {
    try {
      const body = await c.req.json();
      const revisionBefore = settingsRevision;
      const savedBefore = nextSuggestionConfig(store);
      const candidate = resolveNextSuggestionUpdate(savedBefore, body);

      if (candidate.provider === "pi") {
        const isOnlyDisabling =
          savedBefore?.provider === "pi" &&
          savedBefore.model === candidate.model &&
          (savedBefore.btwModel ?? "") === (candidate.btwModel ?? "") &&
          (!candidate.autoSuggestions || savedBefore.autoSuggestions) &&
          (!candidate.autoTitle || savedBefore.autoTitle);
        if (!isOnlyDisabling) {
          const check = piRunner.checkAvailable
            ? await piRunner.checkAvailable(candidate.model || candidate.btwModel || "")
            : await piRunner.detect();
          if (!check.available) {
            return c.json({ error: check.error || "Pi CLI is not available on this server." }, 400);
          }
          if (settingsRevision !== revisionBefore) {
            return c.json({ error: "AI helper settings changed while validating; please try again." }, 409);
          }
        }
      }

      const saved = saveNextSuggestion(store, body);
      settingsRevision++;
      cache.clear();
      return c.json(saved);
    } catch (error) {
      const message = error instanceof z.ZodError ? error.issues[0]?.message ?? "Invalid settings" : errorMessage(error);
      return c.json({ error: message }, 400);
    }
  });
  app.delete("/api/next-suggestion", (c) => {
    clearNextSuggestion(store);
    settingsRevision++;
    cache.clear();
    return c.json(nextSuggestionSettings(store));
  });
  app.post("/api/next-suggestion/test", async (c) => {
    const config = nextSuggestionConfig(store);
    if (!config) return c.json({ error: "AI helper is not configured." }, 409);
    const { signal } = c.req.raw;
    try {
      const text = await generateNextSuggestion(
        config,
        [
          { role: "user", text: "Fix the failing unit test and check the build." },
          { role: "assistant", text: "Fixed the test and the build passes." },
        ],
        fetch,
        piRunner,
        signal,
      );
      if (signal.aborted) return new Response(null, { status: 499 });
      return c.json({ ok: true, sample: text || "(empty suggestion)" });
    } catch (error) {
      if (signal.aborted) return new Response(null, { status: 499 });
      if (error instanceof NextSuggestionError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  app.post("/api/hosts/:host/agents/:agent/generate-title", async (c) => {
    const { host, agent } = c.req.param();
    const title = await timelineTitle(c, ctx, host, agent);
    if (typeof title !== "string") return title;
    const previousTitle = hosts.findAgent(`${host}:${agent}`)?.title ?? "";
    await hosts.get(host).driver.updateAgent(agent, { name: title });
    return c.json({ title, previousTitle });
  });

  app.post("/api/hosts/:host/agents/:agent/btw", async (c) => {
    const config = nextSuggestionConfig(store);
    if (!config) return c.json({ error: "Configure an AI helper in Settings first to use /btw." }, 409);
    const input = BtwRequest.parse(await c.req.json());
    const { host, agent } = c.req.param();
    const { driver } = hosts.get(host);
    const { signal } = c.req.raw;
    let entries;
    let liveStatus: { liveContext: string; workerCount: number } = { liveContext: "", workerCount: 0 };
    try {
      const [page, live] = await Promise.all([
        driver.fetchAgentTimeline(agent, {
          direction: "tail",
          limit: 200,
          projection: "projected",
          wholeTurns: false,
        }),
        buildBtwLiveStatus({ store, hosts, hostId: host, agentId: agent, signal }).catch(() => ({ liveContext: "", workerCount: 0 })),
      ]);
      entries = page.entries;
      liveStatus = live;
    } catch (error) {
      if (signal.aborted) return new Response(null, { status: 499 });
      return c.json({ error: errorMessage(error, "Could not load conversation context.") }, 502);
    }
    if (signal.aborted) return new Response(null, { status: 499 });

    const { transcript, count } = extractBtwContext(entries);
    const encoder = new TextEncoder();
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    signal.addEventListener("abort", onAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const stopHeartbeat = () => {
          if (heartbeat) {
            clearInterval(heartbeat);
            heartbeat = undefined;
          }
        };
        const enqueueRaw = (chunk: string) => {
          if (closed || abortController.signal.aborted) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
            stopHeartbeat();
            abortController.abort();
          }
        };
        const sendEvent = (event: string, data: unknown) => {
          enqueueRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        const close = () => {
          if (closed) return;
          closed = true;
          stopHeartbeat();
          signal.removeEventListener("abort", onAbort);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        heartbeat = setInterval(() => enqueueRaw(": ping\n\n"), 15_000);
        heartbeat.unref?.();

        const effectiveModel = config.btwModel?.trim() || config.model || (config.provider === "pi" ? "pi" : "");
        sendEvent("meta", { model: effectiveModel, contextItems: count, liveWorkers: liveStatus.workerCount });

        try {
          const result = await streamBtwAnswer({
            config,
            transcript,
            liveContext: liveStatus.liveContext,
            history: input.history,
            question: input.question,
            fetchImpl: fetch,
            piRunner,
            signal: abortController.signal,
            onDelta: (text) => sendEvent("delta", { text }),
          });
          sendEvent("done", { model: result.model, text: result.text });
        } catch (error) {
          if (!abortController.signal.aborted) {
            const msg = error instanceof BtwError ? error.message : errorMessage(error, "/btw request failed.");
            sendEvent("error", { error: msg });
          }
        } finally {
          close();
        }
      },
      cancel() {
        abortController.abort();
        signal.removeEventListener("abort", onAbort);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  });

  app.post("/api/hosts/:host/agents/:agent/next-suggestion", async (c) => {
    const config = nextSuggestionConfig(store);
    if (!config || !config.autoSuggestions) return c.json({ status: "disabled", text: "" });
    const input = PredictRequest.parse(await c.req.json());
    const key = `${c.req.param("host")}:${c.req.param("agent")}:${input.lastSeqEnd}`;
    const { signal } = c.req.raw;
    try {
      const text = await cache.getOrRun(
        key,
        (sharedSignal) => generateNextSuggestion(config, input.messages, fetch, piRunner, sharedSignal),
        signal,
      );
      if (signal.aborted) return new Response(null, { status: 499 });
      return c.json({ status: text ? "ready" : "empty", text });
    } catch (error) {
      if (signal.aborted) return new Response(null, { status: 499 });
      if (error instanceof NextSuggestionError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });
}
