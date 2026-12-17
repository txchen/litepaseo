import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/server/store.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createApp } from "../src/server/app.ts";
import { imageReadTarget } from "../src/server/media.ts";
import { uploadedImageLinks, verifiedUploadedImage } from "../src/server/uploaded-image-links.ts";
import { saveMessageImages, withMessageImages } from "../src/server/message-images.ts";

test("an absolute image path is read from its own folder; a relative one from the cwd", () => {
  assert.deepEqual(imageReadTarget("/Users/me/other/run/shot.png", "/Users/me/app"), { root: "/Users/me/other/run", path: "shot.png" });
  assert.deepEqual(imageReadTarget("/a/b/../c/./x.png", undefined), { root: "/a/c", path: "x.png" });
  assert.deepEqual(imageReadTarget("/x.png", undefined), { root: "/", path: "x.png" });
  assert.deepEqual(imageReadTarget("C:\\Users\\me\\x.png", undefined), { root: "C:/Users/me", path: "x.png" });
  assert.deepEqual(imageReadTarget("docs/a.png", "/repo"), { root: "/repo", path: "docs/a.png" });
  assert.equal(imageReadTarget("docs/a.png", undefined), null);
  assert.equal(imageReadTarget("/", undefined), null);
});

test("message images outside the agent's workspace are served through the daemon", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-test-"));
  const store = new Store(directory);
  const hosts = new Hosts();
  const reads: unknown[][] = [];
  hosts.clients.set("h", {
    driver: {
      readFile: async (root: string, path: string, _encoding: unknown, max: number) => {
        reads.push([root, path, max]);
        if (path === "missing.png") throw new Error("not found");
        return { size: 3, bytes: new Uint8Array([1, 2, 3]) };
      },
    },
  } as never);
  const app = createApp(store, hosts, "test-token", directory);
  const get = (path: string) =>
    app.request(`/api/hosts/h/agents/a1/image?path=${encodeURIComponent(path)}`, { headers: { authorization: "Bearer test-token" } });
  try {
    const ok = await get("/Users/me/unity/.local/run-018/natural-startup.png");
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
    assert.deepEqual(reads[0].slice(0, 2), ["/Users/me/unity/.local/run-018", "natural-startup.png"]);
    assert.equal((await get("/Users/me/missing.png")).status, 404);
    // Only raster images: nothing else on the machine is readable this way.
    assert.equal((await get("/etc/passwd")).status, 415);
    assert.equal((await get("/Users/me/a.svg")).status, 415);
    assert.equal(reads.length, 2);
    const svg = await app.request("/api/hosts/h/agents/a1/image?path=/Users/me/a.svg&preview=1", {
      headers: { authorization: "Bearer test-token" },
    });
    assert.equal(svg.status, 200);
    assert.equal(svg.headers.get("content-type"), "image/svg+xml");
    assert.equal(svg.headers.get("x-content-type-options"), "nosniff");
    assert.match(svg.headers.get("content-security-policy") ?? "", /^sandbox; default-src 'none';/);
    assert.deepEqual(reads.at(-1)?.slice(0, 2), ["/Users/me", "a.svg"]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

const uploadedImage = { id: "remote", fileName: "shot.png", mimeType: "image/png", size: 3, path: "/uploads/shot.png" };

test("uploaded-image links admit only signed timeline references for the exact host and agent", () => {
  const url = uploadedImageLinks("h", "a", [uploadedImage])[0];
  const token = new URL(url, "http://local").searchParams.get("token")!;
  assert.deepEqual(verifiedUploadedImage("h", "a", token), uploadedImage);
  assert.equal(verifiedUploadedImage("other", "a", token), null);
  assert.equal(verifiedUploadedImage("h", "other", token), null);
  assert.equal(verifiedUploadedImage("h", "a", token + "x"), null);
  assert.equal(verifiedUploadedImage("h", "a", "../../etc/passwd"), null);
  for (const bad of [{ ...uploadedImage, mimeType: "text/plain" }, { ...uploadedImage, path: "/etc/passwd" }, { ...uploadedImage, path: "/x.svg", mimeType: "image/svg+xml" }])
    assert.deepEqual(uploadedImageLinks("h", "a", [bad]), []);
});

test("timeline uploaded images read only signed paths and local message images take priority; archive passes force and safety results", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-uploaded-"));
  const store = new Store(directory), hosts = new Hosts();
  const reads: unknown[][] = [], archives: unknown[][] = [];
  let bytes = new Uint8Array([1, 2, 3]);
  const safety = { archivedAt: "2026-01-01", removedDirectory: false, directoryLeftBehind: { path: "/worktree", reason: "uncommitted changes" }, canceled: false };
  hosts.clients.set("h", { driver: {
    readFile: async (...args: unknown[]) => { reads.push(args); return { size: 3, bytes }; },
    archiveWorkspace: async (...args: unknown[]) => { archives.push(args); return safety; },
  } } as never);
  const app = createApp(store, hosts, "token", directory);
  const headers = { authorization: "Bearer token", "content-type": "application/json" };
  try {
    const item = { type: "user_message", messageId: "m", images: [uploadedImage] };
    const enriched = withMessageImages(store, "h", "a", item);
    const url = (enriched.imageUrls as string[])[0];
    const response = await app.request(url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Cache-Control"), "private, max-age=86400");
    assert.equal(response.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
    assert.deepEqual(reads[0].slice(0, 2), ["/uploads", "shot.png"]);
    assert.equal((await app.request(url.replace("/agents/a/", "/agents/b/"), { headers })).status, 404);
    assert.equal((await app.request("/api/hosts/h/agents/a/uploaded-image?path=/etc/passwd", { headers })).status, 404);
    assert.equal(reads.length, 1);
    const relative = uploadedImageLinks("h", "a", [{ ...uploadedImage, path: "uploads/shot.png" }])[0];
    assert.equal((await app.request(relative, { headers })).status, 404);
    assert.equal(reads.length, 1);
    hosts.agents.set("h:a", { cwd: "/workspace" } as never);
    assert.equal((await app.request(relative, { headers })).status, 200);
    assert.deepEqual(reads.at(-1)!.slice(0, 2), ["/workspace", "uploads/shot.png"]);
    bytes = new Uint8Array(16 * 1024 * 1024 + 1);
    assert.equal((await app.request(url, { headers })).status, 404);
    saveMessageImages(store, "h", "a", "m", [{ data: "AQID", mimeType: "image/png" }]);
    assert.match((withMessageImages(store, "h", "a", item).imageUrls as string[])[0], /message-images\/m\/0$/);
    for (const force of [false, true]) {
      const response = await app.request("/api/hosts/h/workspaces/w/archive", { method: "POST", headers, body: JSON.stringify({ force }) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, ...safety });
      assert.deepEqual(archives.at(-1), ["w", undefined, force ? { force: true } : undefined]);
    }
    const invalid = await app.request("/api/hosts/h/workspaces/w/archive", { method: "POST", headers, body: '{"force":"yes"}' });
    assert.equal(invalid.status, 400);
  } finally {
    app.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
