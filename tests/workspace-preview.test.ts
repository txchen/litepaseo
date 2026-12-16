import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { Store } from "../src/server/store.ts";
import { highlight, languageFor } from "../src/web/highlight.ts";

test("workspace resolution, bounded previews and image isolation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lp-files-"));
  const store = new Store(dir);
  t.after(async () => {
    app.dispose();
    hosts.clients.clear();
    await hosts.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const hosts = new Hosts();
  const files = [".hidden", "src/lib/Only.ts", "src/a.ts", "lib/a.ts", "lib/A.ts"];
  hosts.clients.set("h", { driver: {
    async listDirectory(_: string, parent: string) {
      const prefix = parent === "." ? "" : parent + "/";
      const names = new Set(files.filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length).split("/")[0]));
      return { entries: Array.from(names, name => ({ name, path: prefix + name, kind: files.includes(prefix + name) ? "file" : "directory" })) };
    },
    async readFile(_: string, path: string, offset: unknown, limit: number) {
      if (path === "big.html") return { path, bytes: Buffer.alloc(limit), size: 1, kind: "text" };
      const bytes = Buffer.from(path === "fake.pdf" ? "<html>" : "%PDF-1.7");
      return { path, bytes, size: path === "big.pdf" ? 16777217 : bytes.length, kind: "text", mime: String(limit) };
    },
  } } as never);
  const app = createApp(store, hosts, "token", dir);
  const get = (route: string, path: string) => app.request("/api/hosts/h/fs/" + route + "?" + new URLSearchParams({ cwd: "/repo", path }),
    { headers: { authorization: "Bearer token" } });
  const resolve = async (path: string) => (await get("resolve", path)).json();
  assert.deepEqual(await resolve("/repo/.hidden"), { status: "exact", path: ".hidden" });
  assert.deepEqual(await resolve("./src/a.ts"), { status: "exact", path: "src/a.ts" });
  for (const query of ["lib/Only.ts", "only.TS"])
    assert.deepEqual(await resolve(query), { status: "unique", path: "src/lib/Only.ts" });
  assert.deepEqual(await resolve("a.ts"), { status: "ambiguous", candidates: ["src/a.ts", "lib/a.ts"] });
  assert.deepEqual(await resolve("ly.ts"), { status: "missing" });
  for (const query of ["../x", "src/../x", "/repo2/x", "//share/x", "\\\\?\\C:\\x", "C:/test", "NUL.txt"])
    assert.equal((await get("resolve", query)).status, 400, query);
  for (const file of ["a.txt", "fake.pdf"]) assert.equal((await get("pdf", file)).status, 415);
  assert.equal((await get("pdf", "big.pdf")).status, 413);
  assert.equal((await get("read", "big.html")).status, 413);
  const pdf = await get("pdf", 'a".PDF');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-disposition"), 'inline; filename="a_.PDF"');
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pdf.headers.get("cache-control"), "private, no-store");
  assert.equal(pdf.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'self'");
  for (const ext of ["pdf", "svg", "html", "htm", "txt"]) {
    const file = "test." + ext;
    assert.equal((await get("raw", file)).status, 415);
    const data = await (await get("read", file)).json();
    assert.equal(Number(data.mime), (["pdf", "txt"].includes(ext) ? 1 : 5) * 1048576 + 1);
    assert.equal(highlight("x".repeat(250000), languageFor(file)), null);
  }
});
