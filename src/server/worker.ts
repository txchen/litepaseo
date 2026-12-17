import { parseHostTarget } from "@getpaseo/protocol/host-target";
import { serve } from "@hono/node-server";
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Store } from "./store.ts";
import { Hosts } from "./hosts.ts";
import { createApp } from "./app.ts";
import { generateToken, tokenFile } from "./auth.ts";
import { ipcNow } from "./ticket-ipc.ts";
import { effectiveConfig } from "./config.ts";

export function seedLocalHost(store: Store, endpoint: string | undefined) {
  if (!endpoint) return;
  const port = /^127\.0\.0\.1:([0-9]+)$/.exec(endpoint)?.[1];
  if (!port || Number(port) < 1 || Number(port) > 65535)
    throw new Error("LITEPASEO_AUTO_LOCAL_HOST must be 127.0.0.1:<port> (1–65535)");
  parseHostTarget(endpoint);
  store.transaction(() => { if (!store.hosts().length) store.addHost("Local", endpoint); });
}

export async function runWorker(directory: string, webRoot: string) {
  if (!process.send) throw new Error("worker is an internal supervised command");
  const tokenPath = join(directory, "token");
  if (!existsSync(tokenPath)) writeFileSync(tokenPath, generateToken(), { mode: 0o600, flag: "wx" });
  const store = new Store(directory), hosts = new Hosts();
  seedLocalHost(store, process.env.LITEPASEO_AUTO_LOCAL_HOST);
  const config = effectiveConfig(store, process.env);
  const port = Number(config.port.value), hostname = config.bind.value;
  let localOrigin: string | undefined;
  const app = createApp(store, hosts, tokenFile(tokenPath), webRoot, { localOrigin: () => localOrigin, pushSubject: config["push-subject"].value, compression: config.compression.value !== "off" });
  for (const host of store.hosts()) {
    try { hosts.add(host); } catch { console.error("Could not initialize host", host.id); }
  }
  const server = serve({ fetch: app.fetch, port, hostname });
  app.dictationStreams.attach(server as import("node:http").Server);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const timer = setTimeout(() => process.exit(1), 5000); timer.unref();
    app.dispose();
    await hosts.close();
    if ("closeAllConnections" in server) server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    if (process.connected) process.disconnect();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  process.once("disconnect", () => void shutdown());
  server.once("error", (error: NodeJS.ErrnoException) => {
    const message = error.code === "EADDRINUSE" ? `Port ${port} on ${hostname} is already in use (choose another with: litepaseo config set port <number>)`
      : error.code === "EACCES" ? `Not permitted to listen on ${hostname}:${port}` : error.message;
    console.error(message);
    process.send?.({ type: "fatal", error: message });
    process.exitCode = 1;
    void shutdown();
  });
  server.once("listening", () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    const url = `http://${hostname}:${actualPort}`;
    if (hostname === "127.0.0.1" && process.env.LITEPASEO_LOCAL_LOGIN === "1") localOrigin = new URL(url).origin;
    process.on("message", (msg: { type?: string; id?: string; deadlineMs?: number }) => {
      if (typeof msg?.id !== "string") return;
      const id = msg.id;
      if (msg.type === "cancel-ticket") return app.cancelTicket(id);
      if (msg.type !== "login-ticket" || !process.connected || stopping) return;
      let result: ReturnType<typeof app.issueTicket> | { error: "disabled" | "not_ready" } = { error: "not_ready" };
      try {
        if (msg.deadlineMs !== undefined && ipcNow() < msg.deadlineMs) {
          result = localOrigin ? app.issueTicket(id) : { error: "disabled" };
          if (ipcNow() >= msg.deadlineMs) {
            app.cancelTicket(id);
            result = { error: "not_ready" };
          }
        }
      } catch { /* Store unavailable: reply not_ready without exposing secrets. */ }
      try {
        process.send?.({ type: "login-ticket", id, result }, (error: Error | null) => { if (error) app.cancelTicket(id); });
      } catch { app.cancelTicket(id); }
    });
    console.log(`LitePaseo ready at ${url}`);
    process.send?.({ type: "ready", url });
  });
}
