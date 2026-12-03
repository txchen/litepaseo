import test from "node:test";
import assert from "node:assert/strict";
import { resizeImage } from "../src/web/image-resize.ts";
import { AttachmentStore } from "../src/web/attachment-store.ts";

test("resizeImage preserves metadata, rejects growing/over-budget/invalid outputs and revokes URLs", async t => {
  let output: Blob | null = new Blob(["small"], { type: "image/png" });
  let created = 0, revoked = 0;
  class ImageMock {
    naturalWidth = 4000; naturalHeight = 3000;
    onload = () => {};
    set src(_value: string) { queueMicrotask(() => this.onload()); }
  }
  t.mock.method(URL, "createObjectURL", () => { created++; return "blob:test"; });
  t.mock.method(URL, "revokeObjectURL", () => { revoked++; });
  const descriptors = ["Image", "document"].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "Image", { configurable: true, value: ImageMock });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done: (blob: Blob | null) => void) => done(output) }) } });
  try {
    const original = new File(["original bytes"], "shot.png", { type: "image/png", lastModified: 12345 });
    const resized = await resizeImage(original, 10);
    assert.equal(resized.size, 5);
    assert.equal(resized.name, original.name);
    assert.equal(resized.type, original.type);
    assert.equal(resized.lastModified, original.lastModified);
    for (const blob of [new Blob(["x".repeat(30)], { type: "image/png" }), new Blob(["x".repeat(12)], { type: "image/png" }), new Blob(["small"], { type: "image/jpeg" }), new Blob([], { type: "image/png" }), null]) {
      output = blob;
      assert.equal(await resizeImage(original, 10), original);
    }
    assert.equal(created, 6);
    assert.equal(revoked, created);
  } finally {
    ["Image", "document"].forEach((key, i) => { if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});

test("AttachmentStore clear invalidates delayed resize and the remainder of a batch", async t => {
  const loads: (() => void)[] = [];
  let previews = 0, uploads = 0;
  class ImageMock {
    naturalWidth = 100; naturalHeight = 100;
    onload = () => {};
    set src(_value: string) { loads.push(() => this.onload()); }
  }
  const descriptors = ["Image", "document"].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "Image", { configurable: true, value: ImageMock });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {} });
  t.mock.method(URL, "createObjectURL", () => { previews++; return "blob:test"; });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const file = new File(["image"], "shot.png", { type: "image/png" });
  try {
    for (const midBatch of [false, true]) {
      const store = new AttachmentStore();
      t.mock.method(store, "upload", async () => { uploads++; });
      const pending = store.add("a", "/api", [file, file, file], { images: true, files: true, maxBytes: 100 });
      await tick();
      if (midBatch) { loads.shift()!(); await tick(); assert.equal(store.get("a").length, 1); }
      const before = previews, uploaded = uploads;
      store.clear();
      loads.shift()!();
      await pending;
      assert.equal(store.entries.size, 0);
      assert.equal(previews, before, "no preview or subsequent resize URL after clear");
      assert.equal(uploads, uploaded);
      assert.equal(loads.length, 0);
    }
  } finally {
    ["Image", "document"].forEach((key, i) => { if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});

test("resizeImage fits images initially over 8 MiB before enforcing the upload budget", async () => {
  const keys = ["createImageBitmap", "document"];
  const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  let closed = 0;
  Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, value: async () => ({ width: 5000, height: 4000, close() { closed++; } }) });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done: (blob: Blob) => void) => done(new Blob(["compressed"], { type: "image/jpeg" })) }) } });
  try {
    const original = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.png", { type: "image/png", lastModified: 123 });
    const result = await resizeImage(original, 8 * 1024 * 1024);
    assert.equal(result.name, "large.jpg");
    assert.equal(result.type, "image/jpeg");
    assert.equal(result.lastModified, 123);
    assert.equal(result.size, 10);
    assert.equal(closed, 1);
  } finally {
    keys.forEach((key, i) => { if (descriptors[i]) Object.defineProperty(globalThis, key, descriptors[i]!); else Reflect.deleteProperty(globalThis, key); });
  }
});
