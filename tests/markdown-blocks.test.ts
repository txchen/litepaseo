import test from "node:test";
import assert from "node:assert/strict";
import { isUnclosedFence, parseMarkdownBlocks } from "../src/web/markdown-blocks.ts";

test("parseMarkdownBlocks escapes raw HTML and strips unsafe link/image schemes", () => {
  const md = [
    '<script>window.pwn = 1</script>',
    "",
    'Inline <img src=x onerror=alert(1)> and `<script>safe</script>`',
    "",
    '[bad](javascript:alert(1)) [data](data:text/html,hi) [ok](https://example.com/a "tip") [app](/?session=h%3Aa1&file=a.ts) [copy](#litepaseo-copy-path=%2Ftmp%2Fx)',
    "",
    '![evil](javascript:alert(1)) ![local](/api/hosts/h/agents/a/image?path=x.png) ![web](https://example.com/p.png "pic")',
  ].join("\n");

  const blocks = parseMarkdownBlocks(md, true);
  const joined = blocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
  assert.doesNotMatch(joined, /<script\b/i);
  assert.doesNotMatch(joined, /<img\b[^>]*onerror=/i);
  assert.match(joined, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(joined, /javascript:/i);
  assert.doesNotMatch(joined, /data:text\/html/i);
  assert.match(joined, /&lt;script&gt;window\.pwn = 1&lt;\/script&gt;/);
  assert.match(joined, /<code>&lt;script&gt;safe&lt;\/script&gt;<\/code>/);
  assert.match(joined, /<a href="https:\/\/example\.com\/a" title="tip" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(joined, /<a href="\/\?session=h%3Aa1&amp;file=a\.ts">app<\/a>/);
  assert.match(joined, /<a href="#litepaseo-copy-path=%2Ftmp%2Fx">copy<\/a>/);
  assert.match(joined, /<img src="\/api\/hosts\/h\/agents\/a\/image\?path=x\.png" alt="local" loading="lazy" decoding="async">/);
  assert.match(joined, /<img src="https:\/\/example\.com\/p\.png" alt="web" title="pic" loading="lazy" decoding="async">/);
});

test("parseMarkdownBlocks supports GFM tables, task lists, Setext headings and reference links", () => {
  const md = [
    "Heading beta",
    "===",
    "",
    "[reference][dest]",
    "",
    "[dest]: https://example.com/beta",
    "",
    "- [x] done",
    "- [ ] todo",
    "",
    "| Col A | Col B |",
    "| --- | ---: |",
    "| 1 | 2 |",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md, true);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0]!.kind, "html");
  assert.match(blocks[0]!.html, /<h1>Heading beta<\/h1>/);
  assert.equal(blocks[1]!.kind, "html");
  assert.match(blocks[1]!.html, /<a href="https:\/\/example\.com\/beta" target="_blank" rel="noopener noreferrer">reference<\/a>/);
  assert.equal(blocks[2]!.kind, "html");
  assert.match(blocks[2]!.html, /<li class="task"><input type="checkbox" disabled checked> done<\/li>/);
  assert.match(blocks[2]!.html, /<li class="task"><input type="checkbox" disabled> todo<\/li>/);
  assert.equal(blocks[3]!.kind, "html");
  assert.match(blocks[3]!.html, /^<div class="table-wrap"><table>/);
});

test("parseMarkdownBlocks preserves settled block identity while streaming and invalidates on new link defs", () => {
  const first = parseMarkdownBlocks("Stable paragraph\n\nstream-tail-one", false);
  assert.equal(first.length, 2);

  const second = parseMarkdownBlocks("Stable paragraph\n\nstream-tail-one-two", false, first);
  assert.equal(second.length, 2);
  assert.strictEqual(second[0], first[0], "unchanged leading paragraph keeps exact block reference");
  assert.notStrictEqual(second[1], first[1]);

  // Adding a reference link definition later invalidates earlier blocks so [ref][r] resolves.
  const unresolved = parseMarkdownBlocks("See [ref][r]\n\ntail", false);
  const resolved = parseMarkdownBlocks("See [ref][r]\n\ntail\n\n[r]: https://example.com/r", false, unresolved);
  assert.notStrictEqual(resolved[0], unresolved[0]);
  assert.equal(resolved[0]!.kind, "html");
  assert.match(resolved[0]!.html, /href="https:\/\/example\.com\/r"/);
});

test("parseMarkdownBlocks blocks inRawBlock HTML injection and sticky inLink state leaks", () => {
  const payloads = [
    "<code><img/src=x/onerror=alert(1)>",
    "<kbd><svg/onload=alert(1)>",
    "<pre><a/href=javascript:alert(1)>click</a></pre>",
    "<kbd><style>body{display:none}</style>",
    "<a/href=javascript:alert(1)>click</a>",
  ];
  for (const md of payloads) {
    const html = parseMarkdownBlocks(md, true).map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.doesNotMatch(html, /<(?:img|svg|style|script|a)\b/i, `raw tag leaked for ${md}: ${html}`);
    assert.doesNotMatch(html, /<img\//i, `slash-separated tag leaked for ${md}: ${html}`);
    assert.doesNotMatch(html, /<svg\//i, `slash-separated svg leaked for ${md}: ${html}`);
    assert.doesNotMatch(html, /<a\//i, `slash-separated anchor leaked for ${md}: ${html}`);
  }

  // Unclosed literal <a> tag in one paragraph must not break autolinking in subsequent paragraphs.
  const sticky = parseMarkdownBlocks("Use <a href> here\n\nVisit https://example.com/ok next", true);
  assert.equal(sticky.length, 2);
  assert.equal(sticky[0]!.kind, "html");
  assert.equal(sticky[1]!.kind, "html");
  assert.match(sticky[0]!.html, /&lt;a href&gt;/);
  assert.match(sticky[1]!.html, /<a href="https:\/\/example\.com\/ok" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/ok<\/a>/);
});

test("isUnclosedFence and streaming code block loading state", () => {
  assert.equal(isUnclosedFence("```ts\nconst a = 1;"), true);
  assert.equal(isUnclosedFence("```ts\nconst a = 1;\n```"), false);
  assert.equal(isUnclosedFence("~~~js\nfoo()\n~~~"), false);
  assert.equal(isUnclosedFence("    indented code\n"), false);

  const streaming = parseMarkdownBlocks("Intro\n\n```ts\nconst a = 1;", false);
  assert.equal(streaming[1]!.kind, "code");
  assert.equal(streaming[1]!.node.loading, true);

  const closedWhileStreaming = parseMarkdownBlocks("Intro\n\n```ts\nconst a = 1;\n```", false, streaming);
  assert.equal(closedWhileStreaming[1]!.kind, "code");
  assert.equal(closedWhileStreaming[1]!.node.loading, false);

  const finalized = parseMarkdownBlocks("Intro\n\n```ts\nconst a = 1;", true, streaming);
  assert.equal(finalized[1]!.kind, "code");
  assert.equal(finalized[1]!.node.loading, false);
});
