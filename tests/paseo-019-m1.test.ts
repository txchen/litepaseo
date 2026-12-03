import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageDimensions, needsImageResize, resizeImage } from "../src/web/image-resize.ts";
import { uploadedImageLinks, verifiedUploadedImage } from "../src/server/uploaded-image-links.ts";
import { saveMessageImages, withMessageImages } from "../src/server/message-images.ts";
import { Store } from "../src/server/store.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createApp } from "../src/server/app.ts";

test("image-resize dimensions and MIME guard enforce 2000px without upscaling or resizing GIF", async () => {
  assert.deepEqual(imageDimensions(4000, 3000), { width: 2000, height: 1500 });
  assert.deepEqual(imageDimensions(1000, 4000), { width: 500, height: 2000 });
  assert.deepEqual(imageDimensions(2000, 800), { width: 2000, height: 800 });
  assert.deepEqual(imageDimensions(1, 8000), { width: 1, height: 2000 });
  assert.equal(imageDimensions(0, 20), null);
  assert.equal(imageDimensions(Infinity, 20), null);
  for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
    assert.equal(needsImageResize(mime, 2001, 20), true);
    assert.equal(needsImageResize(mime, 20, 2001), true);
    assert.equal(needsImageResize(mime, 2000, 2000), false);
  }
  assert.equal(needsImageResize("image/gif", 4000, 4000), false);
  assert.equal(needsImageResize("text/plain", 4000, 4000), false);
  const file = new File(["original"], "test.png", { type: "image/png" });
  assert.equal(await resizeImage(file), file, "no browser canvas preserves original");
});

const image = { id: "remote", fileName: "shot.png", mimeType: "image/png", size: 3, path: "/uploads/shot.png" };
test("uploaded-image links admit only signed timeline references for the exact host and agent", () => {
  const url = uploadedImageLinks("h", "a", [image])[0];
  const token = new URL(url, "http://local").searchParams.get("token")!;
  assert.deepEqual(verifiedUploadedImage("h", "a", token), image);
  assert.equal(verifiedUploadedImage("other", "a", token), null);
  assert.equal(verifiedUploadedImage("h", "other", token), null);
  assert.equal(verifiedUploadedImage("h", "a", token + "x"), null);
  assert.equal(verifiedUploadedImage("h", "a", "../../etc/passwd"), null);
  for (const bad of [{ ...image, mimeType: "text/plain" }, { ...image, path: "/etc/passwd" }, { ...image, path: "/x.svg", mimeType: "image/svg+xml" }])
    assert.deepEqual(uploadedImageLinks("h", "a", [bad]), []);
});

test("timeline uploaded images read only signed paths and local message images take priority; archive passes force and safety results", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-m1-"));
  const store = new Store(directory), hosts = new Hosts();
  const reads: unknown[][] = [], archives: unknown[][] = [];
  let bytes = new Uint8Array([1, 2, 3]);
  const safety = { archivedAt: "2026-01-01", removedDirectory: false, directoryLeftBehind: { path: "/worktree", reason: "uncommitted changes" }, canceled: false };
  hosts.clients.set("h", { driver: {
    readFile: async (...args: unknown[]) => { reads.push(args); return { size: 3, bytes };  },
    archiveWorkspace: async (...args: unknown[]) => { archives.push(args); return safety; },
  } } as never);
  const app = createApp(store, hosts, "token", directory);
  const headers = { authorization: "Bearer token", "content-type": "application/json" };
  try {
    const item = { type: "user_message", messageId: "m", images: [image] };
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
    const relative = uploadedImageLinks("h", "a", [{ ...image, path: "uploads/shot.png" }])[0];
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
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("provider_switch has a dedicated escaped template with context and truncation instead of raw fallback", () => {
  const source = readFileSync(new URL("../src/web/TimelineRowView.vue", import.meta.url), "utf8");
  assert.match(source, /v-else-if="item.type === 'provider_switch'"/);
  for (const field of ["fromProvider", "fromModel", "toProvider", "toModel", "context.includedItems", "context.truncated"]) assert.ok(source.includes(`item.${field}`));
  assert.ok(source.indexOf("item.type === 'provider_switch'") < source.indexOf('<details v-else class='));
});

test("resizeImage uses proportional canvas output and gracefully handles decode/canvas failure", async () => {
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  let failDecode = false, failCanvas = false;
  const canvas = { width: 0, height: 0, getContext: () => failCanvas ? null : { drawImage() {} }, toBlob: (done: (blob: Blob) => void) => done(new Blob(["resized"], { type: "image/png" })) };
  class FakeImage {
    naturalWidth = 4000; naturalHeight = 1000;
    onload = () => {}; onerror = () => {};
    set src(_value: string) { queueMicrotask(() => failDecode ? this.onerror() : this.onload()); }
  }
  Object.defineProperty(globalThis, "Image", { configurable: true, value: FakeImage });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => canvas } });
  const file = new File(["original"], "test.png", { type: "image/png" });
  try {
    const resized = await resizeImage(file);
    assert.notEqual(resized, file);
    assert.equal(await resized.text(), "resized");
    assert.deepEqual([canvas.width, canvas.height], [2000, 500]);
    failCanvas = true;
    assert.equal(await resizeImage(file), file);
    failDecode = true;
    assert.equal(await resizeImage(file), file);
  } finally {
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage); else Reflect.deleteProperty(globalThis, "Image");
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument); else Reflect.deleteProperty(globalThis, "document");
  }
});
