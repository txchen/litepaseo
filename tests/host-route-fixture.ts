import type { TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";

export function hostRouteFixture(t: TestContext, methods: Record<string, unknown>, api: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "litepaseo-host-route-"));
  const store = new Store(dir);
  const hosts = new Hosts();
  const host = store.addHost("Main", "ws://example.invalid/ws");
  const driver: Record<string, unknown> = {
    getConnectionState: () => ({ status: "connected" }),
    subscribeConnectionStatus: () => () => {},
    getLastServerInfoMessage: () => ({ features: {} }),
    observeAgents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    close: async () => {},
    ...methods,
  };
  hosts.attach(host.id, driver as never, { dispose: async () => {}, ...api } as never);
  const app = createApp(store, hosts, "test-token", dir);
  t.after(async () => {
    app.dispose();
    await hosts.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const headers = { authorization: "Bearer test-token", "content-type": "application/json" };
  const request = (path: string, body?: unknown) => app.request(`/api/hosts/${host.id}${path}`, {
    method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body),
  });
  return { app, host, driver, headers, request };
}
