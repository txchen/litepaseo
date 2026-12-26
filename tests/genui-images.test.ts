import test from "node:test";
import assert from "node:assert/strict";
import { resolveGenUiImages } from "../src/web/genui-images.ts";

const base = "/api/hosts/remote/agents/a%2Fb";

test("GenUI resolves quoted HTML and JS paths once, in the conversation's agent scope", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(url);
    assert.equal(init.mode, "same-origin");
    assert.equal(init.redirect, "error");
    return new Response("cover", { headers: { "content-type": "image/png" } });
  });
  const source = `<img src="lp-image:///tmp/a%20b.png"><script>img.src = ['lp-image:///tmp/a b.png', \`lp-image://art/a&b.png\`][i]</script>`;
  const { html, images } = await resolveGenUiImages(source, base, new AbortController().signal);
  assert.deepEqual(requests, [`${base}/image?path=%2Ftmp%2Fa%20b.png`, `${base}/image?path=art%2Fa%26b.png`]);
  assert.deepEqual(html, ['<img src="', 0, `"><script>img.src = ['`, 0, "', `", 1, "`][i]</script>"]);
  assert.equal(await images?.[0]?.text(), "cover");
});

test("GenUI preserves escaped quotes in JS strings and leaves computed paths alone", async () => {
  const signal = new AbortController().signal;
  const source = String.raw`root.innerHTML = "<img src=\"lp-image:///tmp/a.png\">";`;
  const { html } = await resolveGenUiImages(source, undefined, signal);
  assert.deepEqual(html, [String.raw`root.innerHTML = "<img src=\"`, 0, String.raw`\">";`]);
  const computed = '["lp-image://" + x, `lp-image://${x}.png`]';
  assert.deepEqual(await resolveGenUiImages(computed, base, signal), { html: computed });
});

test("GenUI resolves both Windows drive spellings to the same absolute path", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return new Response("cover", { headers: { "content-type": "image/png" } });
  });
  const source = '["lp-image:///C:/Users/me/cover.png", "lp-image://C:/Users/me/cover.png"]';
  await resolveGenUiImages(source, base, new AbortController().signal);
  assert.deepEqual(requests, [`${base}/image?path=C%3A%2FUsers%2Fme%2Fcover.png`]);
});

test("GenUI leaves remote images to CSP, rejects non-local and SVG paths, and isolates failed fetches", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url.endsWith("missing.png")) return new Response("not found", { status: 404 });
    return new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
  });
  const signal = new AbortController().signal;
  const remote = '<img src="https://example.org/remote.png">';
  assert.deepEqual(await resolveGenUiImages(remote, base, signal), { html: remote });
  const source = `['lp-image://https://example.org/a.png', 'lp-image://a.svg', 'lp-image://missing.png', 'lp-image://wrong.png']`;
  const { images } = await resolveGenUiImages(source, base, signal);
  assert.deepEqual(requests, [`${base}/image?path=missing.png`, `${base}/image?path=wrong.png`]);
  assert.deepEqual(images, [null, null]);
});
