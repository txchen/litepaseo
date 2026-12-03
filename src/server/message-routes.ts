import { supportsHostMessageQueue, mergeMessageQueues } from "./host-queue.ts";
import { z } from "zod";
import { DRAFT_AGENT_SCOPE } from "./attachments.ts";
import { messageDeliveryModes } from "./message-delivery.ts";
import { saveMessageImages } from "./message-images.ts";
import { confirmedMessages } from "./message-status.ts";
import { eventStream } from "./sse.ts";
import { attachmentOwner, errorMessage, type App, type Ctx, type RouteContext } from "./route-context.ts";

/**
 * Sending to an agent: staged attachments, direct messages (send, steer, interrupt), and the
 * server-side queue that delivers a message when the agent next goes idle.
 */
export function registerMessageRoutes(app: App, { store, hosts, attachments, sendQueue, streamValidity, encodingOf }: RouteContext) {
  const target = (c: Ctx) => [c.req.param("host")!, c.req.param("agent")!] as const;

  // ---- Attachments -----------------------------------------------------------------------------
  app.get("/api/hosts/:host/agents/:agent/attachments/capabilities", async (c) =>
    c.json(await attachments.capabilities(hosts, ...target(c))));
  app.post("/api/hosts/:host/agents/:agent/attachments", async (c) => {
    const [host, agent] = target(c);
    hosts.get(host);
    try {
      const name = decodeURIComponent(c.req.header("x-file-name") ?? "");
      const mime = c.req.header("content-type")?.split(";")[0].trim().toLowerCase() || "application/octet-stream";
      return c.json(attachments.put(attachmentOwner(c), host, agent, name, mime, Buffer.from(await c.req.arrayBuffer())), 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  app.delete("/api/hosts/:host/agents/:agent/attachments/:id", (c) => {
    try {
      attachments.remove(c.req.param("id"), attachmentOwner(c), ...target(c));
    } catch {
      return c.json({ error: "Attachment already expired or unavailable" }, 404);
    }
    return c.json({ ok: true });
  });
  // Draft attachments for starting a brand-new session before an agent ID exists.
  app.get("/api/hosts/:host/draft/:provider/attachments/capabilities", (c) => {
    hosts.get(c.req.param("host"));
    return c.json(attachments.providerCapabilities(c.req.param("provider")));
  });
  app.post("/api/hosts/:host/draft/:provider/attachments", async (c) => {
    const host = c.req.param("host");
    hosts.get(host);
    try {
      const name = decodeURIComponent(c.req.header("x-file-name") ?? "");
      const mime = c.req.header("content-type")?.split(";")[0].trim().toLowerCase() || "application/octet-stream";
      return c.json(attachments.put(attachmentOwner(c), host, DRAFT_AGENT_SCOPE, name, mime, Buffer.from(await c.req.arrayBuffer())), 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  app.delete("/api/hosts/:host/draft/:provider/attachments/:id", (c) => {
    try {
      attachments.remove(c.req.param("id"), attachmentOwner(c), c.req.param("host"), DRAFT_AGENT_SCOPE);
    } catch {
      return c.json({ error: "Attachment already expired or unavailable" }, 404);
    }
    return c.json({ ok: true });
  });

  // ---- Queue -----------------------------------------------------------------------------------
  /** Runs a queue operation; its refusal (being sent, gone, …) is a 409 with the reason. */
  const queueOp = async (c: Ctx, op: () => unknown) => {
    try {
      await op();
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 409);
    }
    return c.json({ ok: true });
  };
  app.get("/api/queue/stream", (c) => eventStream(c.req.raw.signal, (send) => {
    let lastJson = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const emitNow = (force = false) => {
      const summary = hosts.hostQueue.summary(sendQueue.summary());
      const json = JSON.stringify(summary);
      if (!force && json === lastJson) return;
      lastJson = json;
      send(summary);
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        emitNow();
      }, 50);
      timer.unref?.();
    };
    const stop = sendQueue.onChange(() => emitNow()), stopHosts = hosts.onAgentsChanged(schedule);
    const stopNative = hosts.hostQueue.onChange(() => emitNow());
    emitNow(true);
    return () => {
      clearTimeout(timer);
      stop();
      stopHosts();
      stopNative();
    };
  }, streamValidity(c), encodingOf(c)));
  app.get("/api/hosts/:host/agents/:agent/queue/stream", (c) => eventStream(c.req.raw.signal, (send) => {
    const [host, agent] = target(c);
    const publish = () => send(mergeMessageQueues(hosts.hostQueue.snapshot(host, agent), sendQueue.list(host, agent)));
    const stop = sendQueue.onChange(publish);
    let native = false, stopNative = () => {};
    const syncNative = () => {
      const driver = hosts.clients.get(host)?.driver;
      const supported = !!driver && supportsHostMessageQueue(driver);
      if (supported === native) return;
      stopNative();
      native = supported;
      stopNative = supported ? hosts.hostQueue.watch(host, agent, publish) : () => {};
      publish();
    };
    const stopHosts = hosts.onHostsChanged(syncNative);
    syncNative();
    publish();
    return () => { stop(); stopNative(); stopHosts(); };
  }, streamValidity(c), encodingOf(c)));
  app.get("/api/hosts/:host/agents/:agent/queue", async (c) =>
    c.json(mergeMessageQueues(await hosts.hostQueue.list(...target(c)), sendQueue.list(...target(c)))));
  const isLocal = (c: Ctx) => sendQueue.list(...target(c)).some(item => item.id === c.req.param("id"));
  const nativeOnly = (c: Ctx) => !isLocal(c) && supportsHostMessageQueue(hosts.get(target(c)[0]).driver);
  const refusal = (reason: string) => reason === "already_dispatching"
    ? "This queued message is already being sent." : "Queued message was already removed or sent.";
  app.post("/api/hosts/:host/agents/:agent/queue", async (c) => {
    const input = z.object({ id: z.string().uuid(), text: z.string().trim().max(100000),
      attachmentIds: z.array(z.string().uuid()).max(4).default([]) })
      .refine((v) => !!v.text || !!v.attachmentIds.length).parse(await c.req.json());
    const [host, agent] = target(c);
    hosts.get(host);
    if (sendQueue.accepted(host, agent, input.id)) return c.json({ ok: true });
    try {
      const attachmentNames = input.attachmentIds.map((id) => attachments.get(id, attachmentOwner(c), host, agent).name);
      const prepared = await attachments.prepare(hosts, attachmentOwner(c), host, agent, input.attachmentIds);
      const { driver } = hosts.get(host);
      if (supportsHostMessageQueue(driver)) {
        saveMessageImages(store, host, agent, input.id, prepared.images);
        let receipt;
        try {
          receipt = await driver.sendMessage(agent, input.text, { messageId: input.id, activeTurnBehavior: "queue",
            ...(prepared.images.length ? { images: prepared.images } : {}),
            ...(prepared.attachments.length ? { attachments: prepared.attachments } : {}) });
        } catch {
          return c.json({ error: "Host queue outcome unknown. Refresh the queue before retrying." }, 502);
        }
        sendQueue.recordAccepted(host, agent, input.id);
        attachments.consumed(input.attachmentIds);
        if (receipt?.deliveryStatus !== "queued") hosts.wakeTimeline(host, agent, true);
        return c.json({ ok: true, source: "host", deliveryStatus: receipt?.deliveryStatus ?? "sent" }, 201);
      }
      sendQueue.add({ id: input.id, text: input.text, host, agent, attachmentNames, prepared });
      attachments.consumed(input.attachmentIds);
      return c.json({ ok: true }, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  app.post("/api/hosts/:host/agents/:agent/queue/:id/control", async (c) => {
    const { action } = z.object({ action: z.enum(["pause", "resume", "up", "check"]) }).parse(await c.req.json());
    if (nativeOnly(c)) return c.json({ error: "Host queued messages cannot be paused or reordered here." }, 409);
    return queueOp(c, () => sendQueue.control(...target(c), c.req.param("id"), action));
  });
  app.delete("/api/hosts/:host/agents/:agent/queue/:id", async (c) => {
    if (!nativeOnly(c)) {
      try { sendQueue.remove(...target(c), c.req.param("id")); }
      catch (error) { return c.json({ error: errorMessage(error) }, 409); }
      return c.json({ ok: true, source: "local" });
    }
    const [host, agent] = target(c);
    try {
      const res = await hosts.get(host).driver.withdrawAgentQueueItem(agent, c.req.param("id"));
      if (!res.withdrawn) return c.json({ error: refusal(res.reason) }, 409);
      return c.json({ ok: true, source: "host", item: { id: res.item.id, text: res.item.text } });
    } catch { return c.json({ error: "Unable to withdraw the host queued message. Refresh the queue before retrying." }, 502); }
  });
  app.patch("/api/hosts/:host/agents/:agent/queue/:id", async (c) => {
    const { text } = z.object({ text: z.string().max(100000) }).parse(await c.req.json());
    if (nativeOnly(c)) return c.json({ error: "Withdraw the host queued message to edit it in the composer." }, 409);
    return queueOp(c, () => sendQueue.edit(...target(c), c.req.param("id"), text));
  });
  app.post("/api/hosts/:host/agents/:agent/queue/:id/send", async (c) => {
    const body = await c.req.text();
    const { behavior } = z.object({ behavior: z.enum(["steer", "interrupt"]).optional() }).parse(body.trim() ? JSON.parse(body) : {});
    if (!nativeOnly(c)) return queueOp(c, () => sendQueue.interrupt(...target(c), c.req.param("id")));
    const [host, agent] = target(c);
    const client = hosts.get(host);
    const canSteer = messageDeliveryModes(client.directory.facts(agent)?.provider ?? "").includes("steer");
    if (behavior === "steer" && !canSteer) return c.json({ error: "Steer is unavailable for this provider. Choose Send now with interrupt." }, 409);
    const activeTurnBehavior = behavior ?? (canSteer ? "steer" : "interrupt");
    try {
      const res = await client.driver.promoteAgentQueueItem(agent, c.req.param("id"), activeTurnBehavior);
      if (!res.promoted) return c.json({ error: refusal(res.reason) }, 409);
      hosts.wakeTimeline(host, agent, true);
      return c.json({ ok: true, source: "host", behavior: activeTurnBehavior });
    } catch { return c.json({ error: "Unable to promote the host queued message. Refresh the queue before retrying." }, 502); }
  });

  // ---- Direct messages -------------------------------------------------------------------------
  app.post("/api/hosts/:host/agents/:agent/messages/status", async (c) => {
    const { messageIds } = z.object({ messageIds: z.array(z.string().uuid()).min(1).max(20) }).parse(await c.req.json());
    const { driver } = hosts.get(c.req.param("host"));
    return c.json({ confirmed: await confirmedMessages(driver, c.req.param("agent"), messageIds) });
  });
  app.post("/api/hosts/:host/agents/:agent/messages", async (c) => {
    const input = z
      .object({
        text: z.string().trim().max(100000),
        attachmentIds: z.array(z.string().uuid()).max(4).refine((ids) => new Set(ids).size === ids.length).default([]),
        messageId: z.string().uuid(),
        behavior: z.enum(["send", "steer", "interrupt"]),
      })
      .refine((input) => !!input.text || input.attachmentIds.length > 0)
      .parse(await c.req.json());
    const [host, agent] = target(c);
    if (input.behavior === "steer") {
      const provider = hosts.get(host).directory.facts(agent)?.provider;
      if (!provider || !messageDeliveryModes(provider).includes("steer"))
        return c.json({ error: "Steer is unavailable for this provider. Your message was not sent. Choose Queue or Interrupt.", delivery: "not-sent" }, 409);
      const summary = hosts.agents.get(`${host}:${agent}`);
      const active = summary && summary.status !== "initializing" &&
        (summary.turnActive === true || (summary.turnActive === undefined && summary.status === "running"));
      if (!active)
        return c.json({ error: "There is no active turn to steer. Your message was not sent. Wait for the agent or send a new message.", delivery: "not-sent" }, 409);
    }
    if (input.behavior === "send") {
      const summary = hosts.agents.get(`${host}:${agent}`);
      const idle = summary && (summary.turnActive === false ||
        (summary.turnActive === undefined && summary.status !== "running" && summary.status !== "initializing"));
      if (!idle)
        return c.json({ error: "The agent is no longer idle. Your message was not sent. Choose Queue or Interrupt.", delivery: "not-sent" }, 409);
    }
    let prepared;
    try {
      prepared = await attachments.prepare(hosts, attachmentOwner(c), host, agent, input.attachmentIds);
      saveMessageImages(store, host, agent, input.messageId, prepared.images);
    } catch (error) {
      return c.json({ error: errorMessage(error), delivery: "not-sent" }, 400);
    }
    try {
      await hosts
        .get(host)
        .api.agents.ref(agent)
        .send(input.text, { messageId: input.messageId, activeTurnBehavior: input.behavior === "send" ? "steer" : input.behavior,
          ...(prepared.images.length ? { images: prepared.images } : {}),
          ...(prepared.attachments.length ? { attachments: prepared.attachments } : {}),
        });
      attachments.consumed(input.attachmentIds);
      hosts.wakeTimeline(host, agent, true);
      return c.json({ status: "acknowledged", messageId: input.messageId });
    } catch {
      return c.json({ error: "Delivery outcome unknown. Refresh the conversation before retrying.", messageId: input.messageId }, 502);
    }
  });
}
