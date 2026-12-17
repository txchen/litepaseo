import test from "node:test";
import assert from "node:assert/strict";
import { draftCounts, mailHref, rewriteCodexCitations } from "../src/web/codex-blocks.ts";
import { renderMarkdown } from "../src/web/markdown.ts";
import { expandGenUiSlashPrompt } from "../src/shared/genui-prompt.ts";
import { plainUserMessageText, splitAssistantContent, splitUserSystemEnvelopes } from "../src/web/structured-content.ts";
import { fileReferenceHref, parseFileLink } from "../src/web/timeline-display.ts";

const fileContext = { session: "host:a", cwd: "/repo/packages/app", workspace: "/repo" };

test("ordinary Markdown stays on the unsegmented path", () => {
  const md = "# Heading\n\nA paragraph with a [link](https://example.com), `code`, and <span>text</span>.\n\n| a | b |\n|---|---|\n|1|2|";
  assert.equal(splitAssistantContent(md), null);
  assert.equal(rewriteCodexCitations(md, fileContext), md);
  assert.equal(splitAssistantContent("ordinary inline <system-notice>not top level</system-notice> prose"), null);
});

test("system envelopes extract labels, metadata and bodies in order without trimming untouched prose", () => {
  const text = 'Lead **in**\r\n\r\n<paseo-system\r\n kind="agent-message" source-agent-title="Worker &amp; Bot">\r\n<title>  Review finished  </title>\r\n<status>done</status>\r\n<duration>3s</duration>\r\n<result>Shipped &lt;safe&gt; **markup**.</result>\r\n</paseo-system>\r\n\r\nMiddle\n\n<irc event="message" sender="Lin">Hey!</irc>\n\nEnd  ';
  assert.deepEqual(splitAssistantContent(text), [
    { type: "markdown", text: "Lead **in**\r\n\r\n" },
    { type: "system", label: "Paseo", title: "Review finished", metadata: [
      { label: "Kind", value: "agent-message" }, { label: "Agent", value: "Worker & Bot" },
      { label: "Status", value: "done" }, { label: "Duration", value: "3s" },
    ], body: "Shipped <safe> **markup**." },
    { type: "markdown", text: "\r\nMiddle\n\n" },
    { type: "system", label: "IRC", title: "", metadata: [{ label: "Agent", value: "Lin" }, { label: "Event", value: "message" }], body: "Hey!" },
    { type: "markdown", text: "\nEnd  " },
  ]);
  assert.deepEqual(splitAssistantContent('<task-notification><status>completed</status><summary>Built &#x2713;</summary><body>Details</body></task-notification>'), [
    { type: "system", label: "Task notification", title: "Built ✓", metadata: [{ label: "Status", value: "completed" }], body: "Details" },
  ]);
  assert.equal(splitAssistantContent('<system-notice title="working">Not finished'), null);
  assert.equal(splitAssistantContent('<system-notice title=invalid>Do not strip</system-notice>'), null);
  assert.equal(splitAssistantContent('<system-notice>done</system-notice> and then more prose'), null);
});

test("system and Codex delimiters inside backtick and tilde fences are literal", () => {
  const fakeXml = '<system-notice title="Example">Not a card</system-notice>';
  const fakeDirective = '::code-comment{path="README.md" body="Not a card"}';
  const code = `\`\`\`\`xml\n${fakeXml}\n\`\`\`\n${fakeDirective}\n\`\`\`\`\n\n~~~md\n:::writing\nDraft\n:::\n~~~\n\n- \`\`\`xml\n  ${fakeXml}\n  \`\`\`\n`;
  assert.equal(splitAssistantContent(code), null);
  const segments = splitAssistantContent(`${code}<system-notice kind="finished">\n\`\`\`xml\n<status>example</status>\n</system-notice>\n\`\`\`\nDone\n</system-notice>`);
  assert.equal(segments?.[0].type, "markdown");
  assert.equal(segments?.[0].text, code);
  const notice = segments?.[1];
  assert.equal(notice?.type, "system");
  assert.equal(notice?.body, "```xml\n<status>example</status>\n</system-notice>\n```\nDone");
});

test("inline Codex file citations use the existing workspace links or copy paths", () => {
  const line = 'See :codex-file-citation{path="src/a (1).ts" line_start="7" line_end="12"} for context.';
  const markdown = rewriteCodexCitations(line, fileContext);
  assert.equal(markdown, 'See [a (1).ts:7–12](/?session=host%3Aa&file=packages%2Fapp%2Fsrc%2Fa%20%281%29.ts&line=7-12 "Codex file citation: a (1).ts:7–12") for context.');
  const html = renderMarkdown(markdown);
  assert.match(html, /href="\/\?session=host%3Aa&amp;file=.*" title="Codex file citation: a \(1\)\.ts:7–12">a \(1\)\.ts:7–12<\/a>/);
  assert.deepEqual(parseFileLink(fileReferenceHref("/outside/Résumé.md", undefined, fileContext)), { kind: "copy", path: "/outside/Résumé.md" });
  assert.deepEqual(parseFileLink(fileReferenceHref("docs/", undefined, fileContext)), { kind: "reveal", session: "host:a", path: "packages/app/docs" });
  for (const literal of [`\`${line}\``, `~~~md\n${line}\n~~~`, `    ${line}`, `\\:codex-file-citation{path="x.md"}`, ':codex-file-citation{path="open', ':codex-file-citation{bad}', '[:codex-file-citation{path="literal"}](https://example.com)']) {
    assert.equal(rewriteCodexCitations(literal, fileContext), literal);
  }
});

test("Codex code comments support attribute and legacy Markdown bodies", () => {
  const inline = '::code-comment{title="Use an index" path="src/cache.ts" line="42" body="Avoid the scan.\\n\\n**Use a map.**"}';
  const legacy = '::code-comment{title=\'Legacy\' path="docs/cache.md" line="5-9"}\nLook here:\n\n```txt\n::\n```\n::';
  assert.deepEqual(splitAssistantContent(`${inline}\n\n${legacy}`), [
    { type: "code-comment", title: "Use an index", file: { path: "src/cache.ts", label: "cache.ts", range: { line: 42 } }, body: "Avoid the scan.\n\n**Use a map.**" },
    { type: "code-comment", title: "Legacy", file: { path: "docs/cache.md", label: "cache.md", range: { line: 5, end: 9 } }, body: "Look here:\n\n```txt\n::\n```" },
  ]);
  assert.deepEqual(splitAssistantContent('::code-comment{file="/repo/src/a.ts" start=42 end=43 priority=2 confidence=0.9 body="Fix this."}\n::'), [
    { type: "code-comment", title: "", file: { path: "/repo/src/a.ts", label: "a.ts", range: { line: 42, end: 43 } }, body: "Fix this." },
  ]);
  assert.equal(splitAssistantContent('::code-comment{title="No file" body="incomplete"}'), null);
  assert.equal(splitAssistantContent('::code-comment{path="a.ts"}\nStill writing…'), null);
  assert.equal(splitAssistantContent('::code-comment{path="a.ts" body="unfinished'), null);
});

test("writing variants, alternative tones and Unicode draft counts", () => {
  const text = ':::writing{variant="social_post" title="An update"}\nHello world.\n---tone Friendly\n你好，world!\n---tone Precise\n日本語 と 한국어.\n:::';
  assert.deepEqual(splitAssistantContent(text), [{ type: "writing", kind: "Social post", title: "An update", tones: [
    { label: "Default", body: "Hello world." }, { label: "Friendly", body: "你好，world!" }, { label: "Precise", body: "日本語 と 한국어." },
  ] }]);
  assert.deepEqual(draftCounts("A well-formed test isn't hard. 你好，世界！"), { cjk: 4, words: 5 });
  assert.deepEqual(draftCounts("日本語 と 한국어"), { cjk: 7, words: 0 });
  assert.deepEqual(splitAssistantContent(':::writing\n---tone Wry\nDraft.\n:::'), [{ type: "writing", kind: "Draft", title: "", tones: [{ label: "Wry", body: "Draft." }] }]);
  assert.equal(splitAssistantContent(':::writing{variant="email"}\nDraft.\n---tone Formal\nText'), null);
  assert.equal(splitAssistantContent(':::writing{variant="email" unexpected}\nDraft.\n:::'), null);
});

test("follow-up chips require completed directives and preserve prompts", () => {
  const text = ':::followups\n- :followup{label="Check tests" prompt="Run the tests.\\nSummarize failures."}\n::followup{prompt="Explain the result"}\n:::';
  const items = [
    { label: "Check tests", prompt: "Run the tests.\nSummarize failures." },
    { label: "Explain the result", prompt: "Explain the result" },
  ];
  assert.deepEqual(splitAssistantContent(text), [{ type: "followups", items }]);
  assert.deepEqual(splitAssistantContent(':followup{prompt="Explain the result"}'), [{ type: "followups", items: [items[1]] }]);
  assert.equal(splitAssistantContent(text.slice(0, -3)), null);
  assert.equal(splitAssistantContent(text.replace("::followup{prompt=", "::followup{label=")), null);
});

test("quoted fence inside a top-level code fence does not close the outer fence", () => {
  const md = [
    "````markdown",
    "> ```",
    "<system-notice title=\"Literal\">Inside code</system-notice>",
    "````",
  ].join("\n");
  assert.equal(splitAssistantContent(md), null);
});

test("user messages parse complete system envelopes while keeping plain user text intact", () => {
  assert.equal(splitUserSystemEnvelopes("Plain prompt with no XML"), null);
  const incoming = '<paseo-system kind="agent-notification" source-agent-title="Reviewer" event="finished">\nDone.\n</paseo-system>\nFollow up text';
  const segments = splitUserSystemEnvelopes(incoming);
  assert.ok(segments && segments.length === 2);
  assert.equal(segments[0].type, "system");
  assert.equal(segments[0].label, "Paseo");
  assert.deepEqual(segments[1], { type: "text", text: "Follow up text" });
});

test("top-level ```app blocks segment cleanly while ordinary code and nested examples stay Markdown", () => {
  assert.equal(splitAssistantContent("```html\n<div>plain</div>\n```"), null);
  assert.equal(splitAssistantContent("```ts\nconst app = 1;\n```"), null);

  const nested = [
    "````markdown",
    "```app title=\"Example\"",
    "<div>Not rendered</div>",
    "```",
    "````",
    "",
    "> ```app title=\"Quoted\"",
    "> <div>Not rendered</div>",
    "> ```",
  ].join("\n");
  assert.equal(splitAssistantContent(nested), null);

  const closed = [
    "Here is a calculator:",
    "",
    '```app title="Rate Calculator"',
    "<div>Hello</div>",
    "```",
    "",
    "Adjust the slider above.",
  ].join("\n");
  assert.deepEqual(splitAssistantContent(closed), [
    { type: "markdown", text: "Here is a calculator:\n\n" },
    { type: "genui", title: "Rate Calculator", code: "<div>Hello</div>", closed: true },
    { type: "markdown", text: "\nAdjust the slider above." },
  ]);

  const streaming = "Working:\n\n```app Latency\n<svg><circle r='5'/>";
  assert.deepEqual(splitAssistantContent(streaming), [
    { type: "markdown", text: "Working:\n\n" },
    { type: "genui", title: "Latency", code: "<svg><circle r='5'/>", closed: false },
  ]);

  const expanded = expandGenUiSlashPrompt("/ui build a simulator", false);
  const userSegs = splitUserSystemEnvelopes(expanded.text);
  assert.ok(userSegs && userSegs.length === 2);
  assert.deepEqual(userSegs[0], { type: "text", text: "build a simulator" });
  assert.equal(userSegs[1].type, "system");
  assert.equal(userSegs[1].title, "Interactive UI enabled");
  assert.equal(plainUserMessageText(expanded.text), "build a simulator");

  // 4+ space indented ``` inside an app block must not prematurely close the fence.
  const indentedFence = [
    '```app title="Code Sample"',
    "<pre>",
    "    ```",
    "</pre>",
    "```",
  ].join("\n");
  assert.deepEqual(splitAssistantContent(indentedFence), [
    { type: "genui", title: "Code Sample", code: "<pre>\n    ```\n</pre>", closed: true },
  ]);
});

test("mail headers and file directives stay local and encoded, and multi-line file cards consume their own delimiter", () => {
  assert.equal(mailHref("To: a@b.co\nSubject: A & B\n\nHello?"), "mailto:a@b.co?subject=A%20%26%20B&body=Hello%3F");
  assert.equal(mailHref("To: javascript:alert(1)\nHi"), "");
  assert.equal(mailHref("To: a@b.co%0Abcc=x\nHi"), "");
  for (const directive of ['::file{path="a.png" size="5 KB"}', ':::file{path="a.txt"}\n:::', ':::visualization{path="plot.html"}\n:::', ':codex-file-citation{purpose="output" path="a.png"}', '\uE200visualize\uE202{"path":"/tmp/a.html"}\uE201']) {
    assert.equal(splitAssistantContent(directive)?.[0].type, "file");
  }
  assert.equal(splitAssistantContent('::file{path="https://example.com/a.png"}'), null);
  for (const name of ["file", "visualization"]) {
    const parts = splitAssistantContent(':::' + name + '{path="plot.html"}\ncaption\nmore\n:::\nafter');
    assert.equal(parts?.[0].type, "file");
    assert.deepEqual(parts?.[1], { type: "markdown", text: "after" });
  }
});

