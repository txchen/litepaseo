import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { Hosts } from "../src/server/hosts.ts";
import { createLinkPreview, extractPageTitle, MAX_PREVIEW_BYTES } from "../src/server/link-preview.ts";
import { Store } from "../src/server/store.ts";

const publicIp = "93.184.215.14";
const lookup = async () => [publicIp];
const page = (body: string, headers: HeadersInit = { "content-type": "text/html" }, status = 200) => ({
  status, headers: new Headers(headers),
  body: (async function* () { yield Buffer.from(body); })(), close() {},
});

test("link preview rejects private literals, credentials, internal DNS and redirects at every hop", async () => {
  const opens: [string, string][] = [];
  const requested = createLinkPreview({
    lookup: async (host) => host === "internal.example" ? [publicIp, "fd00::1"] : lookup(),
    openPage: async (url, address) => {
      opens.push([url.href, address]);
      const location = url.searchParams.get("location");
      return location ? page("", { "content-type": "text/html", location }, 302) : page("<title>OK</title>");
    },
  });
  for (const invalid of ["/relative", "file:///tmp/a", "https://user:pass@example.org", "https:example.org"])
    await assert.rejects(requested(invalid));
  for (const host of ["localhost", "a.localhost.", "127.0.0.1", "0x7f.1", "10.0.0.1", "169.254.169.254", "[::1]", "[fd00::1]", "[fe80::1]", "[::ffff:192.168.1.3]", "[64:ff9b::a00:1]", "[::ffff:0:7f00:1]", "internal.example"])
    assert.equal(await requested(`http://${host}/`), null, host);
  assert.deepEqual(opens, []);
  for (const redirect of ["http://169.254.169.254/", "http://[::ffff:7f00:1]/", "http://internal.example/", "file:///tmp/a"]) {
    const start = `https://example.org/?${new URLSearchParams({ location: redirect })}`;
    assert.equal(await requested(start), null);
    assert.deepEqual(opens.splice(0), [[start, publicIp]]);
  }
  const start = `https://example.org/?${new URLSearchParams({ location: "https://docs.example.org/read#section" })}`;
  assert.deepEqual(await requested(start), {
    url: start, finalUrl: "https://docs.example.org/read", host: "docs.example.org", title: "OK",
  });
  assert.deepEqual(opens, [[start, publicIp], ["https://docs.example.org/read", publicIp]]);
});

test("page titles are decoded as text, trimmed, collapsed and capped", () => {
  assert.equal(extractPageTitle(`<!-- <title>bad</title> --> <script>"<title>bad</title>"</script>
    <meta content="<title>Not a title</title>"><TITLE class="a>b">  A &amp; B\n&nbsp; &#x1F680; &#65; &eacute; &notin; &lt;b&gt;  </TITLE>`), "A & B 🚀 A é ∉ <b>");
  assert.equal(extractPageTitle(`<title>${"🚀".repeat(210)}</title>`), "🚀".repeat(200));
  assert.equal(extractPageTitle("<title>\n &nbsp;</title>"), null);
  assert.equal(extractPageTitle("<title>incomplete"), null);
});

test("only HTML bodies are read; streaming stops at 64 KiB, regardless of Content-Length", async () => {
  let chunks = 0, closed = 0;
  const first = Buffer.alloc(MAX_PREVIEW_BYTES - 6, 0x20);
  const preview = createLinkPreview({ lookup, openPage: async (url) => ({
    status: 200,
    headers: new Headers({ "content-type": url.pathname === "/plain" ? "text/plain" : "application/xhtml+xml; charset=utf-8", "content-length": "9000000" }),
    body: (async function* () {
      chunks++;
      yield url.pathname === "/found" ? Buffer.concat([Buffer.from("<title>XHTML</title>"), first]) : first;
      chunks++;
      yield Buffer.from("<title>Outside limit</title>");
      chunks++;
      yield Buffer.from("more");
    })(),
    close() { closed++; },
  }) });
  assert.equal(await preview("https://example.org/plain"), null);
  assert.equal(chunks, 0);
  assert.equal((await preview("https://example.org/capped"))?.title, null);
  assert.equal(chunks, 2);
  assert.equal((await preview("https://example.org/found"))?.title, "XHTML");
  assert.equal(chunks, 3);
  assert.equal(closed, 3);
});

test("one deadline includes DNS, redirects and body reading", async () => {
  let release!: (ips: string[]) => void;
  let opens = 0;
  let signal: AbortSignal | undefined;
  const preview = createLinkPreview({ timeoutMs: 15, lookup: (name) => name === "slow.example" ? new Promise((resolve) => { release = resolve; }) : lookup(),
    openPage: async (_url, _address, abort) => {
      opens++;
      signal = abort;
      return { ...page(""), body: (async function* () {
        await new Promise<void>((resolve) => abort.addEventListener("abort", () => resolve(), { once: true }));
        yield "<title>late</title>";
      })() };
    },
  });
  assert.equal(await preview("https://slow.example"), null);
  release([publicIp]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(opens, 0, "DNS that finishes late cannot open a socket");
  assert.equal(await preview("https://example.org"), null);
  assert.ok(signal?.aborted);
});

test("previews deduplicate in-flight work and keep a bounded LRU including failures", async () => {
  let now = 0;
  const calls: string[] = [];
  const preview = createLinkPreview({ now: () => now, maxEntries: 2, ttlMs: 50, lookup, openPage: async (url) => {
    calls.push(url.pathname);
    return url.pathname === "/bad" ? page("bad", { "content-type": "text/plain" }) : page(`<title>${url.pathname}</title>`);
  } });
  const get = (path: string) => preview(`https://example.org/${path}`);
  const results = await Promise.all([get("a"), get("a#another-section"), get("a")]);
  assert.deepEqual(calls, ["/a"]);
  assert.equal(results[0], results[1]);
  await get("bad");
  assert.equal(await get("bad"), null);
  await get("a");
  await get("b");
  await get("a");
  assert.deepEqual(calls, ["/a", "/bad", "/b"]);
  await get("bad"); // least recently used entry was evicted
  now += 50;
  await get("a"); // expired
  assert.deepEqual(calls, ["/a", "/bad", "/b", "/bad", "/a"]);
});

test("authenticated HTTP link preview and file stat use bounded public/daemon metadata paths", async () => {
  const directory = mkdtempSync(join(tmpdir(), "litepaseo-preview-test-"));
  const store = new Store(directory);
  try {
    const hosts = new Hosts();
    const calls: string[][] = [];
    const entry = (name: string, kind: string, size: number) => ({ name, kind, size, path: name });
    hosts.clients.set("h", { driver: {
      listDirectory: async (cwd: string, path: string) => {
        calls.push([cwd, path]);
        if (path === ".") return { entries: [entry("docs", "directory", 0)] };
        if (path === "docs") return { entries: [entry("report.md", "file", 123_456_789)] };
        throw new Error("Path is outside workspace or missing");
      },
      readFile: async () => assert.fail("must not download the file"),
    } } as never);
    let externalCalls = 0;
    const app = createApp(store, hosts, "preview-token", directory, { linkPreview: createLinkPreview({ lookup, openPage: async () => {
      externalCalls++;
      return page("<title>Documentation</title>");
    } }) });
    const get = (path: string) => app.request(path, { headers: { authorization: "Bearer preview-token" } });
    const previewPath = "/api/link-preview?" + new URLSearchParams({ url: "https://example.org" });
    const statPath = (path: string, cwd = "/checkout", host = "h") => `/api/hosts/${host}/fs/stat?` + new URLSearchParams({ cwd, path });
    assert.equal((await app.request(previewPath)).status, 401);
    assert.equal((await app.request(statPath("docs"))).status, 401);
    assert.equal(externalCalls, 0);
    assert.deepEqual(calls, []);
    assert.deepEqual(await (await get(previewPath)).json(), { url: "https://example.org/", finalUrl: "https://example.org/", host: "example.org", title: "Documentation" });
    assert.equal((await get("/api/link-preview?url=http://127.0.0.1")).status, 422);
    assert.equal((await get("/api/link-preview?url=data:text/html")).status, 400);
    assert.equal(externalCalls, 1);
    assert.deepEqual(await (await get(statPath("docs/report.md"))).json(), { exists: true, isDirectory: false, size: 123_456_789 });
    assert.deepEqual(await (await get(statPath("docs/"))).json(), { exists: true, isDirectory: true, size: null });
    assert.deepEqual(await (await get(statPath("."))).json(), { exists: true, isDirectory: true, size: null });
    const missing = { exists: false, isDirectory: false, size: null };
    for (const path of ["docs/missing", "symlink-out/file", "../../secret", "/other/secret"])
      assert.deepEqual(await (await get(statPath(path))).json(), missing);
    assert.equal((await get(statPath("../secret", "C:\\work"))).status, 200);
    assert.equal((await get(statPath("docs", ""))).status, 400);
    assert.equal((await get(statPath("\0"))).status, 400);
    assert.equal((await get(statPath("docs", "/checkout", "unknown"))).status, 404);
    assert.deepEqual(calls, [["/checkout", "docs"], ["/checkout", "."], ["/checkout", "."], ["/checkout", "docs"], ["/checkout", "symlink-out"]]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
