import test from "node:test";
import assert from "node:assert/strict";
import { hostRouteFixture } from "./host-route-fixture.ts";

test("plugin registry index and detail expose version and readme", async (t) => {
  const { app, host, headers } = hostRouteFixture(t, {
    getLastServerInfoMessage: () => ({
      features: { pluginManagement: true, pluginSourceInstallation: true, pluginRegistry: true },
    }),
    listPluginRegistry: async () => ({
      registry: { name: "Paseo Registry", url: "https://plugins.paseo.sh" },
      categories: [{ slug: "workflow", label: "Workflow" }],
      featured: ["paseo/demo"],
      plugins: [
        {
          id: "paseo/demo",
          name: "Demo Plugin",
          description: "A helpful plugin",
          categories: ["workflow"],
          author: { github: "paseo", name: "Paseo Team" },
          repository: { url: "https://github.com/getpaseo/demo" },
          license: "MIT",
          installs: 42,
          updatedAt: "2026-11-20T00:00:00Z",
          artifact: { kind: "npm", version: "1.2.3" },
        },
      ],
    }),
    getRegistryPlugin: async (id: string) => ({
      id,
      name: "Demo Plugin",
      description: "A helpful plugin",
      categories: ["workflow"],
      author: { github: "paseo" },
      repository: { url: "https://github.com/getpaseo/demo" },
      updatedAt: "2026-11-20T00:00:00Z",
      readme: "# Demo\nHello world",
      artifact: { kind: "npm", version: "1.2.3" },
    }),
  });
  const regIdx = await app.request(`/api/hosts/${host.id}/plugin-registry`, { headers });
  assert.equal(regIdx.status, 200);
  const regJson = (await regIdx.json()) as any;
  assert.equal(regJson.plugins[0].id, "paseo/demo");
  assert.equal(regJson.plugins[0].version, "1.2.3");

  const regDetail = await app.request(`/api/hosts/${host.id}/plugin-registry/paseo/demo`, { headers });
  assert.equal(regDetail.status, 200);
  assert.match(((await regDetail.json()) as any).readme, /# Demo/);
});

test("plugin scorecards omit absent grades, resolve safe links and sanitize revision and review URLs", async (t) => {
  const plugin: any = { id: "owner/plugin", name: "Plugin", description: "Test", categories: [], author: { github: "owner" }, repository: { url: "javascript:bad" }, updatedAt: "2026-01-01", artifact: { kind: "git", remote: "https://github.com/o/p", commit: "abc" }, links: [{ label: "good", url: "https://example.com" }, { label: "bad", url: "javascript:bad" }, { label: "http", url: "http://example.com" }], funding: [{ url: "https://github.com/sponsors/o" }, { url: "http://bad" }], requirements: { paseo: ">=0.19" } };
  const f = hostRouteFixture(t, {
    getLastServerInfoMessage: () => ({ features: { pluginRegistry: true, pluginRegistryScorecards: true } }),
    listPluginRegistry: async () => ({ registry: { name: "Registry", url: "https://example.com" }, plugins: [plugin] }),
    getRegistryPlugin: async () => plugin,
  });
  let p = (await (await f.request("/plugin-registry")).json()).plugins[0];
  assert.equal(p.scorecard, undefined); assert.equal(p.repositoryUrl, ""); assert.equal(p.links.length, 1); assert.equal(p.funding.length, 1);
  plugin.scorecardSummary = { health: { grade: "good" }, review: { status: "passed_with_notes", score: 3, noteCount: 2 } };
  p = (await (await f.request("/plugin-registry")).json()).plugins[0];
  assert.equal(p.scorecard.health.grade, "good"); assert.equal(p.scorecard.review.noteCount, 2);
  plugin.health = { grade: "excellent", summary: "Healthy", signals: [{ id: "a", summary: "Works" }] };
  plugin.review = { status: "passed", score: 4, reviewUrl: "javascript:bad", policyUrl: "http://bad", notes: [], passed: [], capabilities: [] };
  plugin.history = [{ label: "v1", kind: "git", publishedAt: "2026-01-01", url: "http://bad", reviewUrl: "javascript:bad" }, { label: "v2", kind: "git", publishedAt: "2026-02-01", url: "https://example.com" }];
  p = await (await f.request("/plugin-registry/owner/plugin")).json();
  assert.equal(p.health.grade, "excellent"); assert.equal(p.scorecard.health.grade, "excellent"); assert.equal(p.review.reviewUrl, undefined); assert.equal(p.review.policyUrl, undefined);
  assert.equal(p.history.length, 2); assert.ok(p.history.some((r: any) => r.url === "https://example.com/"));
  assert.doesNotMatch(JSON.stringify(p), /javascript:|http:\/\//);
});
