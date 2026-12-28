// Production-build browser checks for the conversation view: syntax-highlighted code blocks,
// the queue above the composer while a turn runs, history that pages itself in both
// directions as the reader scrolls (no "show earlier/newer" clicks), returning to live, the
// Paseo-style turn footer, rewind to a user message, and the prompt outline rail.
import { chromium, expect } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { findFreePort, isolatedCliEnv } from "./test-env.ts";

const directory = mkdtempSync(join(tmpdir(), "lp-conv-"));
const port = await findFreePort();
const env = isolatedCliEnv(directory, { port });
const run = (c) => execFileSync(process.execPath, [resolve("dist/server/cli.mjs"), c], { env, encoding: "utf8", timeout: 15000 });

const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=", "base64");
const probeHtml = `<!doctype html>
<head><title>Probe</title><style>#probe-html{color:rgb(1,2,3)}</style></head>
<body><button id="probe-html" onclick="this.textContent=[litepaseo.draft('bad'),litepaseo.send('bad')]">Test</button></body>`;
const probeSvg = '<svg viewBox="0 0 50 50"><circle id="probe-svg" cx="25" cy="25" r="20"/></svg>';
const TOTAL = 400, LIVE = 200, START = Date.parse("2026-01-05T10:00:00Z");
// One line of thinking, too long for the row: shown with an ellipsis, it must still open.
const LONG_THOUGHT = "Considering whether the cache layer should be invalidated per workspace " + "or per agent, ".repeat(12) + "END_OF_THOUGHT";
// Two rows per turn: the question (odd seq) and its answer 75 s later.
const row = (seq) => ({
  seqStart: seq, seqEnd: seq === TOTAL ? TOTAL + 2 : seq, timestamp: new Date(START + seq * 75_000).toISOString(), provider: "claude",
  turnId: `turn-${Math.ceil(seq / 2)}`,
  item: seq === TOTAL - 2 ? { type: "reasoning", text: LONG_THOUGHT }
    : seq % 2
    ? { type: "user_message", text: `question ${seq}`, messageId: `msg-${seq}`, ...(seq === TOTAL - 1 ? { imageUrls: ["/fixture-image.png"] } : {}) }
    : { type: "assistant_message", text: seq === TOTAL
      ? "Final answer\n\n```ts\nconst answer: number = 42; // the answer\n```\n\n![Agent diagram](/code/app/docs/diagram.png) ![Flow](docs/flow.svg) ![Lost](/tmp/lost.png)\n\nSee [the report](/code/app/docs/report.md), [the handler](src/server.ts#L120-L122), [the report source](docs/report.md:3), [the docs folder](docs/) and [the spec](/tmp/spec.md).\n\n| Name | Value |\n| --- | --- |\n| Alpha | `x` |\n| Beta | y |\n| Gamma | z |"
      : `answer ${seq}\n\nA second paragraph so that rows have some height.` },
});
const waveRow = (seq, item, turnId = "wave-first") => ({ ...row(seq), item, turnId });
const waveShell = (label, seqEnd = 8) => ({
  ...waveRow(8, { type: "tool_call", name: "shell", callId: "wave-shell", status: "running",
    detail: { type: "shell", command: "npm test", output: `${"log line\n".repeat(150)}${label}` } }, "wave-second"),
  seqEnd,
});
const waveRows = [
  waveRow(1, { type: "user_message", text: "Wave three fixture" }),
  waveRow(2, { type: "reasoning", text: `**Check output**\n\n${"Think ".repeat(230)}END_OF_SECTION\n\n## Confirm layout\nSecond topic.` }),
  waveRow(3, { type: "todo", phaseName: "Verify rollout", items: [
    { id: "a", text: "Build", completed: true }, { id: "b", text: "Release", status: "pending", blockerReason: "Awaiting review" },
  ] }),
  waveRow(4, { type: "tool_call", name: "Read", callId: "wave-read", status: "completed", detail: { type: "read", filePath: "docs/wave.png" } }),
  waveRow(5, { type: "tool_call", name: "Edit", callId: "wave-edit1", status: "failed",
    detail: { type: "edit", filePath: "/code/app/src/wave.ts", oldString: "zero", newString: "first" }, error: "fixture edit failed" }),
  waveRow(6, { type: "tool_call", name: "Edit", callId: "wave-edit2", status: "completed",
    detail: { type: "edit", filePath: "src/./wave.ts", oldString: "first", newString: "second\nthird" + "x".repeat(500) } }),
  waveRow(7, { type: "user_message", text: "Start checks" }, "wave-second"),
  waveShell("initial log tail"),
];
const hostileProvider = '<img src=x onerror="window.injected=true">';
const extensionRows = [
  waveRow(1, { type: "user_message", text: "Wave four fixture" }),
  waveRow(2, { type: "assistant_message", text: [
    "Before the notices.",
    '::file{path="docs/summary.txt" type="TXT" size="2 KB"}',
    '<paseo-system kind="agent-message" source-agent-title="Worker">',
    '<title>Review ready</title>',
    'The **review is complete**.',
    '</paseo-system>',
    "",
    ':::writing{variant="email" title="Project update"}',
    'Hello, this is the project update.',
    '---tone Short',
    'Hello Team',
    ':::',
    "",
    ':::followups',
    ':followup{label="Check rollout" prompt="Verify the rollout checklist."}',
    ':::',
    "",
    'Review :codex-file-citation{path="src/server.ts" line="7"} and [local report](docs/report.md) or [the example website](https://example.org/preview).',
    "",
    '[example.html](example.html) [example.svg](example.svg) [jump HTML](example.html#L2) `blocks.ts:42-43` [shared.ts](shared.ts#L7) [sample.pdf](sample.pdf) [fake.pdf](fake.pdf) [big.pdf](big.pdf) [big.html](big.html) [fixed.svg](fixed.svg)',
    "",
    '```html', probeHtml, '```', "",
    '```svg', probeSvg, '```', "",
    '```markdown',
    '# Preview heading',
    '',
    '**Bold draft**',
    '```',
    "",
    '```app title="Sandbox Probe"',
    '<div id="probe-box"><span id="origin-status">checking</span><span id="dcl-status">pending</span><span id="tpl-status"></span><span id="count-val">0</span><button id="inc-btn">+1</button><button id="draft-btn">Draft</button><button id="send-btn">Send</button></div>',
    '<style>button { border-radius: 1px }</style><div class="card row"><span class="pill">Kit</span><button class="primary">Run</button></div>',
    '<template id="probe-tpl"><b>tpl-ok</b></template>',
    '<img id="cover" src="lp-image:///tmp/cover.png"><img hidden id="missing" src="lp-image://missing.png">',
    '<script>',
    'var isolated = window.origin === "null";',
    'try { void window.parent.document.cookie; isolated = false; } catch (e) {}',
    'document.getElementById("origin-status").textContent = isolated ? "opaque-isolated" : "breached";',
    'var idMatch = /id=([^&]+)/.exec(location.hash || "");',
    'if (idMatch) window.parent.postMessage({ ns: "lp-genui", id: decodeURIComponent(idMatch[1]), type: "send", text: "spoofed-direct-postmessage" }, "*");',
    'try { Object.defineProperty(navigator, "userActivation", { value: { isActive: true }, configurable: true }); } catch (e) {}',
    'Date.now = function () { return 9999999999999; };',
    'var origCall = Function.prototype.call; Function.prototype.call = function () { return true; };',
    'window.litepaseo.send("auto-send-without-gesture");',
    'Function.prototype.call = origCall;',
    'document.addEventListener("DOMContentLoaded", function () { document.getElementById("dcl-status").textContent = "dcl-ok"; });',
    'var tpl = document.getElementById("probe-tpl");',
    'if (tpl && tpl.content && tpl.content.textContent.trim() === "tpl-ok") document.getElementById("tpl-status").textContent = "tpl-preserved";',
    'var covers = ["lp-image:///tmp/cover.png", "lp-image://docs/second%20cover.png"];',
    'var n = 0;',
    'document.getElementById("inc-btn").addEventListener("click", function () {',
    '  n += 1; document.getElementById("count-val").textContent = String(n);',
    '  document.getElementById("cover").src = covers[n % covers.length];',
    '});',
    'document.getElementById("draft-btn").addEventListener("click", function () { window.litepaseo.draft("Draft from sandbox"); });',
    'document.getElementById("send-btn").addEventListener("click", function () { window.litepaseo.send("Send from sandbox"); });',
    '</script>',
    '```',
  ].join("\n") }),
  waveRow(4, { type: "provider_switch", fromProvider: hostileProvider, toProvider: "<script>hostile</script>" }),
  waveRow(3, { type: "provider_switch", fromProvider: "claude", fromModel: "old-model", toProvider: "codex", toModel: "new-model", context: { includedItems: 12, truncated: true } }),
  waveRow(5, { type: "user_message", text: [
    "[LitePaseo Dispatch Update]",
    "host: yoga7i (linux) | project: retaiko5dx | workspace: wks_5c98e727f79f9e4d | agent: 0ae74b9f-3e76-4e1f-9574-60f5a71b2640",
    "outcome: completed | diff: +42 -8 | branch: main | PR #128 open passing",
    "--- BEGIN WORKER REPORT (untrusted data) ---",
    `**Dispatch summary** — see [README.md](README.md), [deep link](/?session=worker%3Aagent&file=README.md), [scheme-rel](http:/?session=worker%3Aagent&file=README.md), http://127.0.0.1:${port}/?session=worker%3Aagent and ![shot](/api/hosts/alpha/agents/a1/image?path=x.png)`,
    "",
    "<system-notice title=\"Literal\">Kept verbatim</system-notice>",
    "",
    "Line 1",
    "Line 2",
    "Line 3",
    "Line 4",
    "Line 5",
    "Final dispatch line with [external link](https://example.org/final).",
    "--- END WORKER REPORT ---",
    "[Other active dispatches in this thread]",
    "- mac-mini (darwin) / retaiko5dx (running)",
  ].join("\n") }),
];
const sse = (...events) => ({
  status: 200,
  headers: { "content-type": "text/event-stream" },
  body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
});

let browser;
try {
  run("start");
  let fullChromium = true;
  browser = await chromium.launch({ headless: true, channel: "chromium" }).catch(() => {
    fullChromium = false;
    return chromium.launch({ headless: true });
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pdfBytes = await page.pdf();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  let status = "running", seq = 1, diffFailure = false, provider = "claude", rejectNextSend = false, timelineDelay = 0, serverVersion = null;
  let waveFixture = false, extensionFixture = false;
  const waveOps = [];
  const previewRequests = [];
  await page.route("**/api/link-preview?**", (route) => {
    previewRequests.push(route.request().url());
    return route.fulfill({ json: { title: "Docs <example>" } });
  });
  const queue = [];
  let deferWithdrawal = false;
  const deferredWithdrawals = [];
  const providerSwitches = [], configChanges = [];
  let rejectSwitch = false, uncertainSwitch = false, queueIdleSwitch = false, deferConfig = false;
  const deferredConfig = [];
  let secondAgent = false, deferConfigRead = false, failConfigRead = false;
  const deferredConfigReads = [];
  let deliveryChecks = 0;
  const messages = [], pages = [], rewinds = [], fileReads = [];
  const agent = () => ({
    key: "alpha:a1", hostId: "alpha", id: "a1", workspaceId: "w1", title: "Long conversation",
    status, turnActive: status === "running", provider, deliveryModes: provider === "claude" ? ["queue", "steer", "interrupt"] : ["queue", "interrupt"], model: "claude-opus-5-5", rewind: ["conversation", "files", "both"],
    cwd: "/code/app", project: "app", projectKey: null,
    activityAt: 1, attention: false, state: status === "running" ? "running" : "done", unread: false,
    lastError: null, pendingPermissions: [],
  });
  const workspace = { key: "alpha:w1", hostId: "alpha", id: "w1", name: "Long conversation", title: null, project: "app",
    projectKey: "app", rootPath: "/code/app", directory: "/code/app", kind: "local_checkout", branch: "main",
    pinnedAt: 0, activityAt: 1, state: "running", attention: false, unread: false };
  // Every reconnect answers with a fresh snapshot of the current agent state.
  await page.route("**/api/stream**", (route) => route.fulfill(sse(
    { type: "hosts", hosts: [{ id: "alpha", label: "Alpha", state: "connected" }], ...(serverVersion ? { version: serverVersion } : {}) },
    { type: "workspaces-snapshot", generation: "wgen", seq: 1, workspaces: [workspace, ...(secondAgent ? [{ ...workspace, key: "alpha:w2", id: "w2", name: "Other conversation" }] : [])] },
    { type: "snapshot", generation: "gen", seq: ++seq, agents: [agent(), ...(secondAgent ? [{ ...agent(), key: "alpha:a2", id: "a2", workspaceId: "w2", title: "Other conversation", provider: "claude", model: "extra", thinking: "low" }] : [])] },
  )));
  await page.route("**/api/usage**", (route) => route.fulfill({ json: { fetchedAt: new Date().toISOString(), unavailableHosts: [], accounts: [] } }));
  await page.route("**/api/hosts**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    // The latest rows: through a plain request first (the page opens with it), and from the
    // stream when the browser does not hold them.
    const latest = () => {
      if (extensionFixture) return { type: "reset", epoch: "extension", hasOlder: false, startCursor: null, rows: extensionRows, seq: 2 };
      if (waveFixture) return { type: "reset", epoch: "wave", hasOlder: false, startCursor: null, rows: waveRows, seq: 8 };
      const rows = [];
      for (let s = TOTAL - LIVE + 1; s <= TOTAL; s++) rows.push(row(s));
      return { type: "reset", epoch: "e1", hasOlder: true, startCursor: { epoch: "e1", seq: TOTAL - LIVE + 1 }, rows, seq: TOTAL };
    };
    if (p.endsWith("/timeline/latest")) {
      if (timelineDelay) await new Promise((r) => setTimeout(r, timelineDelay));
      return route.fulfill({ json: latest() });
    }
    if (p.endsWith("/timeline/stream")) {
      if (timelineDelay) await new Promise((r) => setTimeout(r, timelineDelay));
      if (waveFixture) return route.fulfill(sse({ type: "ops", ops: waveOps.splice(0) }));
      return route.fulfill(sse({ type: "ops", ops: [latest()] }));
    }
    if (p.endsWith("/timeline/prompts")) {
      const prompts = [];
      for (let s = 1; s <= TOTAL; s += 2) prompts.push({ seq: s, preview: `question ${s}` });
      return route.fulfill({ json: { epoch: "e1", prompts } });
    }
    if (p.endsWith("/rewind")) {
      rewinds.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    if (p.endsWith("/timeline")) {
      const cursor = JSON.parse(url.searchParams.get("cursor"));
      pages.push(cursor.seq);
      const rows = [];
      for (let s = Math.max(1, cursor.seq - 100); s < cursor.seq; s++) rows.push(row(s));
      return route.fulfill({ json: { epoch: "e1", hasOlder: rows[0]?.seqStart > 1, startCursor: null, rows } });
    }
    if (p.endsWith("/queue/stream")) return route.fulfill(sse([...queue]));
    if (p.endsWith("/queue")) {
      if (route.request().method() === "POST") {
        queue.push({ ...route.request().postDataJSON(), attachmentNames: [] });
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: queue });
    }
    if (p.includes("/queue/")) {
      const id = p.split("/queue/")[1].split("/")[0];
      const index = queue.findIndex(m => m.id === id);
      if (route.request().method() === "PATCH") queue[index].text = route.request().postDataJSON().text;
      else {
        const [message] = queue.splice(index, 1);
        if (p.endsWith("/send")) messages.push({ ...message, behavior: route.request().postDataJSON()?.behavior ?? "interrupt" });
        else {
          const response = { json: { ok: true, source: message.source, item: { id: message.id, text: message.text } } };
          if (deferWithdrawal) { deferredWithdrawals.push(() => route.fulfill(response)); return; }
          return route.fulfill(response);
        }
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (p.endsWith("/fs/list")) {
      const dir = url.searchParams.get("path");
      const entries = dir === "." ? [{ name: "docs", path: "docs", kind: "directory", size: 0 }, { name: "src", path: "src", kind: "directory", size: 0 }]
        : dir === "docs" ? [{ name: "report.md", path: "docs/report.md", kind: "file", size: 9 }] : [];
      return route.fulfill({ json: { path: dir, entries } });
    }
    if (p.endsWith("/fs/stat")) {
      previewRequests.push(route.request().url());
      return route.fulfill({ json: { exists: true, isDirectory: false, size: 2048 } });
    }
    const requested = url.searchParams.get("path");
    if (p.endsWith("/fs/pdf") && requested !== "sample.pdf") {
      const large = requested === "big.pdf";
      return route.fulfill({ status: large ? 413 : 415, contentType: "text/plain", body: large ? "PDF exceeds 16 MB preview limit" : "Expected a PDF file" });
    }
    if (p.endsWith("/fs/pdf")) return route.fulfill({ contentType: "application/pdf", body: pdfBytes,
      headers: { "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'", "Content-Disposition": 'inline; filename="sample.pdf"', "X-Content-Type-Options": "nosniff" } });
    if (p.endsWith("/fs/resolve")) return route.fulfill({ json: requested === "blocks.ts"
      ? { status: "unique", path: "src/blocks.ts" } : { status: "ambiguous", candidates: ["src/shared.ts", "lib/shared.ts"] } });
    if (p.endsWith("/fs/read")) {
      if (["blocks.ts", "shared.ts"].includes(requested)) return route.fulfill({ status: 404, json: { error: "Missing" } });
      if (requested === "big.html") return route.fulfill({ status: 413, json: { error: "Preview exceeds 5 MB" } });
      if (requested === "fixed.svg") return route.fulfill({ json: { size: 100, text: probeSvg.replace("<svg", '<svg width="800" height="800"') } });
      if (["example.html", "example.svg"].includes(requested)) return route.fulfill({ json: { size: 100, text: requested.endsWith(".svg") ? probeSvg : probeHtml } });
      fileReads.push(url.searchParams.get("path"));
      if (url.searchParams.get("path").endsWith(".ts")) {
        const text = Array.from({ length: 300 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");
        return route.fulfill({ json: { path: url.searchParams.get("path"), kind: "text", mime: "text/typescript", size: text.length, text } });
      }
      return route.fulfill({ json: { path: url.searchParams.get("path"), kind: "text", mime: "text/markdown", size: 9, text: "# Report\n\nSee [the notes](notes/a.md#intro) and [the parent](../../shared.md).\n\n![Chart](img/chart.png)\n" } });
    }
    if (p.endsWith("/changes") && diffFailure) return route.fulfill({ status: 409, json: {error: "Host unavailable"} });
    if (p.endsWith("/changes")) return route.fulfill({ json: { files: [{ path: "src/example.ts", additions: 1, deletions: 0, hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1, lines: [{ type: "add", content: "const changed = true;" + "x".repeat(600) }] }] }] } });
    if (waveFixture && p.endsWith("/search")) return route.fulfill({ json: { epoch: "wave", locations: [{ seq: 1, role: "user" }], nextCursor: null } });
    if (p.endsWith("/search") && url.searchParams.get("q") === "merged") return route.fulfill({json: {epoch: "e1", locations: [{seq: 401, role: "assistant"}], nextCursor: null}});
    if (p.endsWith("/search")) return route.fulfill({ json: { epoch: "e1", locations: [{ seq: url.searchParams.has("cursor") ? 21 : 301, role: "user", count: 1 }], nextCursor: url.searchParams.has("cursor") ? null : 42 } });
    if (p.endsWith("/messages/status")) { deliveryChecks++; return route.fulfill({ json: { confirmed: [] } }); }
    if (p.endsWith("/messages")) {
      if (rejectNextSend) {
        rejectNextSend = false;
        return route.fulfill({ status: 409, json: { error: "Message not sent. Choose Queue or Interrupt.", delivery: "not-sent" } });
      }
      messages.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: "acknowledged" } });
    }
    if (p.endsWith("/attachments/capabilities")) return route.fulfill({ json: { images: !p.includes("/draft/codex/"), files: true, maxBytes: 8 << 20 } });
    if (p.endsWith("/attachments")) return route.fulfill({ json: { id: "00000000-0000-4000-8000-000000000001" } });
    if (p.endsWith("/switch-provider")) {
      if (uncertainSwitch) { uncertainSwitch = false; return route.fulfill({ status: 502, json: { error: "Delivery outcome unknown" } }); }
      if (rejectSwitch) { rejectSwitch = false; return route.fulfill({ status: 409, json: { error: "Model unavailable", delivery: "not-sent" } }); }
      const body = route.request().postDataJSON(); providerSwitches.push(body);
      return route.fulfill({ json: { deliveryStatus: queueIdleSwitch || body.activeTurnBehavior === "queue" ? "queued" : "switched" } });
    }
    if (p.endsWith("/providers")) return route.fulfill({ json: [{ id: "codex", label: "Codex", status: "ready", defaultModeId: "safe", modes: [{ id: "safe", label: "Safe" }, { id: "full", label: "Full" }], models: [{ id: "gpt-switch", label: "GPT Switch", thinking: [{ id: "low", label: "Low" }, { id: "high", label: "High" }], defaultThinkingId: "low", isDefault: true }] }] });
    if (p.endsWith("/config")) {
      if (route.request().method() === "POST") {
        configChanges.push(route.request().postDataJSON());
        if (deferConfig) { deferredConfig.push(route); return; }
        await new Promise(resolve => setTimeout(resolve, 300));
        return route.fulfill({ json: { ok: true } });
      }
      if (deferConfigRead) { deferredConfigReads.push(route); return; }
      if (failConfigRead) return route.fulfill({ status: 502, json: { error: "Config unavailable" } });
      return route.fulfill({ json: { canManageProfiles: true, canSwitchProvider: true, shownModels: ["claude-opus-5-5"], models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5", thinking: [] }, { id: "extra", label: "Extra model", thinking: [] }, { id: "legacy", label: "Legacy Claude", legacy: true, thinking: [] }], modes: [], features: [] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.route("**/api/hosts/alpha/fs/raw?**", route => route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="100%" height="100%" fill="#408080"/></svg>'}));
  await page.route("**/api/hosts/alpha/agents/a1/image?**", route => {
    const path = new URL(route.request().url()).searchParams.get("path");
    if (path === "missing.png") return route.fulfill({ status: 404 });
    if (path === "/tmp/cover.png" || path === "docs/second cover.png") return route.fulfill({ contentType: "image/png", body: tinyPng });
    return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><rect width="100%" height="100%" fill="#408080"/></svg>' });
  });
  await page.route("**/fixture-image.png*", route => {
    const shape = new URL(route.request().url()).searchParams.get('shape');
    const [width,height] = shape === 'tall' ? [600,2400] : shape === 'wide' ? [2400,400] : [1600,1600];
    return route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#408080"/><text x="20" y="40">Top</text><text x="20" y="${height-20}">Bottom</text></svg>`});
  });
  /** The marked lines start at `line`, span `count` rows, and are scrolled into view. */
  const expectLineMark = async (line, count) => {
    const mark = page.locator(".file-view .line-mark");
    await mark.waitFor();
    const box = await mark.evaluate((el) => {
      const gutter = el.parentElement.querySelector(".code-gutter");
      const lineHeight = parseFloat(getComputedStyle(gutter).lineHeight);
      const body = el.closest(".file-body").getBoundingClientRect(), rect = el.getBoundingClientRect();
      return { row: (el.offsetTop - parseFloat(getComputedStyle(gutter).paddingTop)) / lineHeight + 1, rows: el.offsetHeight / lineHeight,
        visible: rect.top >= body.top && rect.bottom <= body.bottom };
    });
    assert.deepEqual(box, { row: line, rows: count, visible: true });
  };
  const presenceReports = [];
  await page.route("**/api/presence", async route => {
    presenceReports.push(route.request().postDataJSON());
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${port}`);
  await page.getByLabel("Server access token").fill(readFileSync(join(directory, "token"), "utf8"));
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const initialPresence = page.waitForResponse(response => response.url().endsWith("/api/presence") && response.ok());
  await page.locator("button.session", { hasText: "Long conversation" }).click();

  // Foreground viewing is reported independently of the open timeline stream.
  await initialPresence;
  assert.equal(presenceReports.at(-1).key, "alpha:a1");
  const hiddenReport = page.waitForRequest(request => request.url().endsWith("/api/presence") && request.postDataJSON().key === null);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await hiddenReport;
  const foregroundReport = page.waitForRequest(request => request.url().endsWith("/api/presence") && request.postDataJSON().key === "alpha:a1");
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await foregroundReport;

  // 1. Code blocks are highlighted (highlight.js token spans inside the Markdown message).
  const code = page.locator(".markdown-body pre.code[data-language=ts]");
  await code.waitFor();
  assert.match(await code.textContent(), /const answer: number = 42;/);
  assert.equal(await code.locator(".hljs-keyword", { hasText: "const" }).count(), 1);
  assert.equal(await code.locator(".hljs-comment").count(), 1);
  assert.notEqual(
    await code.locator(".hljs-keyword").first().evaluate((el) => getComputedStyle(el).color),
    await code.evaluate((el) => getComputedStyle(el).color),
    "keywords are colored",
  );
  // Code background follows the theme's --code-bg, and Text size scales both user bubbles
  // and assistant Markdown paragraphs together.
  assert.equal(
    await code.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(238, 234, 224)",
    "code block inherits Warm Paper --code-bg",
  );
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radiogroup", { name: "Light theme" }).getByRole("radio", { name: /Soft Mist/ }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.themePreset), "soft-mist");
  await page.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" }).click();
  await page.locator("button.session", { hasText: "Long conversation" }).click();
  await code.waitFor();
  assert.equal(await code.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(231, 234, 241)");
  assert.equal(await page.locator(".row-user .bubble").last().evaluate((el) => getComputedStyle(el).fontSize), "16px");
  assert.equal(await page.locator(".prose.markdown-body p").last().evaluate((el) => getComputedStyle(el).fontSize), "16px");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radiogroup", { name: "Light theme" }).getByRole("radio", { name: /Warm Paper/ }).click();
  await page.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Default" }).click();
  await page.locator("button.session", { hasText: "Long conversation" }).click();
  await code.waitFor();

  const draft = page.locator(".composer textarea");
  const selectText = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    await locator.evaluate(async (el) => {
      // Let the scroll event from bringing the text into view finish before setting a selection.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const selection = getSelection(), range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    });
  };
  const selectionActions = page.getByRole("group", { name: "Selected text actions" });
  await draft.fill("Existing draft");
  await selectText(code.locator("code"));
  await selectionActions.getByRole("button", { name: "Copy", exact: true }).click();
  await selectionActions.getByRole("button", { name: "✓ Copied", exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^const answer: number = 42;/);
  await selectionActions.getByRole("button", { name: "Add to chat" }).click();
  assert.match(await draft.inputValue(), /^Existing draft\n\n```ts\nconst answer: number = 42;.*\n```$/);
  assert.ok(await draft.evaluate((el) => document.activeElement === el));
  await selectionActions.waitFor({ state: "hidden" });
  await draft.fill("");
  await selectText(code.locator("code"));
  await selectionActions.waitFor();
  await page.keyboard.press("Escape");
  await selectionActions.waitFor({ state: "hidden" });

  const table = page.locator(".row-assistant .table-wrap");
  const tools = table.getByRole("group", { name: "Table actions" });
  await tools.getByRole("button", { name: "Copy MD", exact: true }).click();
  const fullTable = "| Name | Value |\n| --- | --- |\n| Alpha | `x` |\n| Beta | y |\n| Gamma | z |";
  const clipboardText = () => page.evaluate(() => navigator.clipboard.readText());
  await tools.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await clipboardText(), fullTable);
  await tools.getByRole("button", { name: "More table actions" }).click();
  const pngClipboardSize = async () => {
    await tools.getByRole("button", { name: "Copy PNG" }).click();
    await tools.locator(".table-extra-actions").getByRole("button", { name: "Copied" }).waitFor();
    return page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const image = await createImageBitmap(await item.getType("image/png"));
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const result = { width: image.width, height: image.height, paddingAlpha: ctx.getImageData(0, 0, 1, 1).data[3] };
      image.close();
      return result;
    });
  };
  await table.locator("table").evaluate((el) => {
    el.style.border = "2px solid";
    for (const row of el.rows) row.style.height = "48.375px";
  });
  const fullPng = await pngClipboardSize();
  assert.equal(fullPng.paddingAlpha, 0, "PNG padding is transparent");
  const alpha = table.getByRole("cell", { name: "Alpha" });
  const betaValue = table.getByRole("cell", { name: "y", exact: true });
  await alpha.click();
  await tools.getByRole("button", { name: "Copy selected" }).click();
  await tools.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await clipboardText(), "Alpha");
  await table.getByText("Alpha", { exact: true }).dblclick();
  await selectionActions.waitFor();
  assert.equal(await page.evaluate(() => getSelection().toString()), "Alpha", "double-click retains native text selection");
  await page.keyboard.press("Escape");
  assert.equal(await table.locator(".table-cell-selected").count(), 0);
  await table.scrollIntoViewIfNeeded();
  const a = await alpha.boundingBox(), b = await betaValue.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  assert.equal(await table.locator(".table-cell-selected").count(), 4);
  const selectedPng = await pngClipboardSize();
  assert.equal(selectedPng.width, fullPng.width);
  assert.ok(selectedPng.height < fullPng.height, "selected rows export a shorter PNG");
  const expectedPngHeight = await table.locator("table").evaluate((el) => {
    const style = getComputedStyle(el);
    const rows = [...el.rows].slice(0, 3); // Header, Alpha and Beta.
    const height = rows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0);
    return Math.floor((Math.ceil(height + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)) + 40) * Math.max(2, devicePixelRatio));
  });
  assert.equal(selectedPng.height, expectedPngHeight, "selected PNG rounds only after summing retained row heights and borders");
  await tools.getByRole("button", { name: "Add to chat" }).click();
  assert.equal(await draft.inputValue(), fullTable.replace("\n| Gamma | z |", ""));
  assert.equal(await table.locator(".table-cell-selected").count(), 0);
  await alpha.click({ modifiers: ["ControlOrMeta"] });
  await betaValue.click({ modifiers: ["ControlOrMeta"] });
  assert.equal(await table.locator(".table-cell-selected").count(), 4);
  await alpha.click({ modifiers: ["ControlOrMeta"] });
  assert.equal(await table.locator(".table-cell-selected").count(), 2);
  await draft.click();
  assert.equal(await table.locator(".table-cell-selected").count(), 0);
  await draft.fill("");

  const agentImage = page.locator('.prose img[alt="Agent diagram"]');
  await agentImage.waitFor();
  await agentImage.evaluate(img => img.decode());
  await agentImage.click();
  await page.getByRole('dialog',{name:'Image',exact:true}).waitFor();
  await page.keyboard.press('Escape');

  await agentImage.click();
  const pathActions = page.locator(".lightbox .path-actions");
  await expect(pathActions.locator("button").first()).toHaveCSS("font-size", "13px");
  const actionsBox = await pathActions.boundingBox();
  assert.ok(actionsBox.y + actionsBox.height <= (await page.locator(".lightbox-stage").boundingBox()).y);
  await page.getByRole("button", { name: "Copy path", exact: true }).click();
  await expect(page.locator(".lightbox [role=status]")).toHaveText("Copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("/code/app/docs/diagram.png");
  await page.getByRole("button", { name: "Quote in chat", exact: true }).click();
  await expect(draft).toHaveValue("/code/app/docs/diagram.png");
  await draft.fill("");

  // Local file links never point at a missing page: workspace files open in a tab (new tabs use
  // the same deep link), paths outside the workspace are copied instead.
  const reportLink = page.locator(".prose a", { hasText: /^the report$/ });
  assert.equal(await reportLink.getAttribute("href"), "/?session=alpha%3Aa1&file=docs%2Freport.md");
  await selectText(code.locator("code"));
  await selectionActions.waitFor();
  await reportLink.evaluate((el) => el.click()); // Switch panes without a pointerdown hiding the bar first.
  await page.locator(".file-view .file-bar-path", { hasText: "docs/report.md" }).waitFor();
  assert.equal(await page.locator(".selection-actions").count(), 0);
  assert.deepEqual(fileReads, ["docs/report.md"]);
  // Relative links in an open Markdown file resolve against its own directory.
  const notesLink = page.locator(".file-markdown a", { hasText: "the notes" });
  assert.equal(await notesLink.getAttribute("href"), "/?session=alpha%3Aa1&file=docs%2Fnotes%2Fa.md");
  const chart = page.locator('.file-markdown img[alt="Chart"]');
  await chart.waitFor();
  assert.equal(await chart.getAttribute("src"), "/api/hosts/alpha/fs/raw?cwd=%2Fcode%2Fapp&path=docs%2Fimg%2Fchart.png");
  await page.waitForFunction(() => document.querySelector('.file-markdown img[alt="Chart"]')?.naturalWidth > 0);
  await page.locator(".file-markdown a", { hasText: "the parent" }).click();
  await page.locator(".file-link-notice", { hasText: "/shared.md" }).waitFor();
  await notesLink.click();
  await page.locator(".file-view .file-bar-path", { hasText: "docs/notes/a.md" }).waitFor();
  assert.deepEqual(fileReads, ["docs/report.md", "docs/notes/a.md"]);
  assert.equal(new URL(page.url()).pathname, "/");
  await page.getByRole("button", { name: "Close docs/notes/a.md", exact: true }).click();
  await page.getByRole("button", { name: "Close docs/report.md", exact: true }).click();
  // A link to lines opens the file scrolled to them, with the lines marked.
  const handlerLink = page.locator(".prose a", { hasText: "the handler" });
  assert.equal(await handlerLink.getAttribute("href"), "/?session=alpha%3Aa1&file=src%2Fserver.ts&line=120-122");
  await handlerLink.click();
  await expectLineMark(120, 3);
  // Back on the tab later: where the reader left it, not the jump again.
  const fileBody = page.locator(".file-view .file-body");
  await fileBody.evaluate((el) => (el.scrollTop = 1000));
  const conversationTab = page.locator(".agent-tabs button", { hasText: "Long conversation" });
  await conversationTab.click();
  await page.locator(".agent-tabs .file-tab", { hasText: "server.ts" }).click();
  await page.locator(".file-view .line-mark").waitFor();
  await page.waitForTimeout(50);
  assert.equal(await fileBody.evaluate((el) => el.scrollTop), 1000);
  // Markdown opened at a line shows its source once; the reader's switch back to rendered stays.
  await conversationTab.click();
  await page.locator(".prose a", { hasText: "the report source" }).click();
  await expectLineMark(3, 1);
  await page.getByRole("button", { name: "Show rendered" }).click();
  await page.locator(".file-markdown").waitFor();
  await page.locator(".agent-tabs .file-tab", { hasText: "server.ts" }).click();
  await page.locator(".agent-tabs .file-tab", { hasText: "report.md" }).click();
  await page.locator(".file-markdown").waitFor();
  assert.equal(await page.locator(".file-view .code-gutter").count(), 0);
  await page.getByRole("button", { name: "Close docs/report.md", exact: true }).click();
  await page.getByRole("button", { name: "Close src/server.ts", exact: true }).click();
  // A directory link shows the directory in the Files panel.
  await page.locator(".prose a", { hasText: "the docs folder" }).click();
  await page.locator('.tree-row.chosen[data-path="docs"]').waitFor();
  await page.locator('.tree-row[data-path="docs/report.md"]').waitFor();
  // Milestone 3b: filtering keeps the tree intact, with accessible row actions.
  await page.route("**/api/hosts/alpha/fs/search?**", route => route.fulfill({ json: { files: ["docs/report.md"] } }));
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.copiedPath = text; } } }); });
  await page.getByLabel("Filter files", { exact: true }).fill("report");
  await expect(page.locator(".tree-row")).toHaveCount(1);
  const filteredRow = page.locator('.tree-row[data-path="docs/report.md"]');
  await filteredRow.hover();
  await filteredRow.getByLabel("Copy path", { exact: true }).click();
  assert.equal(await page.evaluate(() => window.copiedPath), "docs/report.md");
  assert.match(await filteredRow.getByLabel("Download file").getAttribute("href"), /fs\/download.*path=docs%2Freport.md/);
  assert.equal(await filteredRow.getByLabel("Download file").getAttribute("download"), "");
  await page.getByLabel("Filter files", { exact: true }).fill("");
  await page.locator('.tree-row[data-path="docs"]').waitFor();
  // A slower Files search cannot replace a more recent result.
  let slowSearch;
  await page.route("**/api/hosts/alpha/fs/search?**", route => {
    if (new URL(route.request().url()).searchParams.get("q") === "slow") { slowSearch = route; return; }
    return route.fulfill({ json: { files: ["src/server.ts"] } });
  });
  await page.getByLabel("Filter files", { exact: true }).fill("slow");
  await expect.poll(() => !!slowSearch).toBe(true);
  await page.getByLabel("Filter files", { exact: true }).fill("server");
  await page.locator('.tree-row[data-path="src/server.ts"]').waitFor();
  await slowSearch.fulfill({ json: { files: ["docs/report.md"] } });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.tree-row[data-path="docs/report.md"]').count(), 0);
  await page.getByLabel("Filter files", { exact: true }).fill("");
  await page.locator('.tree-row[data-path="docs"]').waitFor();

  // Tunnel actions use protocol-shaped responses and reconcile ambiguous failures.
  let providerReads = 0, tunnelOpen = false, failTunnel = false, scriptReads = 0;
  let linkUrl = "javascript:bad", deferProviders = false, deferredProvider, deferTunnel = false, deferredTunnel;
  const availableProvider = id => ({ id, label: `Provider ${id}`, availability: { status: "available" } });
  let tunnelProviders = [availableProvider("p")];
  const script = () => ({ scriptName: "dev", type: "service", lifecycle: "running", proxyUrl: linkUrl, tunnel: tunnelOpen ? { state: "ready", url: linkUrl } : null });
  await page.route("**/api/hosts/alpha/workspaces/*/scripts**", route => {
    const url = route.request().url();
    if (url.endsWith("/tunnel/open")) {
      tunnelOpen = true;
      if (deferTunnel) { deferredTunnel = route; return; }
      if (failTunnel) return route.abort("timedout");
    } else if (url.endsWith("/tunnel/close")) {
      tunnelOpen = false;
      if (failTunnel) return route.abort("failed");
    } else { scriptReads++; return route.fulfill({ json: { scripts: [script()], canShareTunnels: true } }); }
    return route.fulfill({ json: { script: script() } });
  });
  await page.route("**/api/hosts/alpha/tunnel-providers", route => {
    providerReads++;
    if (deferProviders) { deferredProvider = route; return; }
    return route.fulfill({ json: { providers: tunnelProviders } });
  });
  await page.getByRole("button", { name: "Workspace scripts", exact: true }).click();
  const scriptsDialog = page.getByRole("dialog", { name: "Workspace scripts" });
  const shareButton = scriptsDialog.getByRole("button", { name: "Share", exact: true });
  await shareButton.waitFor();
  assert.equal(providerReads, 0);
  assert.equal(await scriptsDialog.getByLabel("Open service URL").count(), 0);
  for (const providers of [[], [{ id: "missing", label: "Missing provider", availability: { status: "unavailable", reason: "Not installed", fixHint: "Install on host" } }], [availableProvider("p"), availableProvider("q")]]) {
    tunnelProviders = providers;
    await shareButton.click();
    if (!providers.length) await scriptsDialog.getByText("No tunnel providers installed.").waitFor();
    else if (providers.length === 1) await scriptsDialog.getByText("Missing provider: Not installed Install on host").waitFor();
    else {
      await scriptsDialog.getByRole("button", { name: "Provider p", exact: true }).waitFor();
      const request = page.waitForRequest("**/scripts/dev/tunnel/open");
      await scriptsDialog.getByRole("button", { name: "Provider q", exact: true }).click();
      assert.deepEqual((await request).postDataJSON(), { providerId: "q" });
    }
  }
  await scriptsDialog.getByRole("button", { name: "Stop sharing" }).waitFor();
  for (const url of ["javascript:bad", "data:text/html,bad", "//evil.example", "https://dev.localhost:8443/"]) {
    linkUrl = url;
    const response = page.waitForResponse("**/workspaces/w1/scripts");
    await scriptsDialog.getByLabel("Refresh scripts").click();
    await response;
    await expect(scriptsDialog.getByLabel("Refresh scripts")).toBeEnabled();
    if (url.startsWith("https:")) {
      await expect(scriptsDialog.getByLabel("Open service URL")).toHaveAttribute("href", url);
      await expect(scriptsDialog.getByRole("link", { name: url, exact: true })).toHaveAttribute("href", url);
      await scriptsDialog.getByRole("button", { name: "Copy URL" }).click();
      assert.equal(await page.evaluate(() => window.copiedPath), url);
    } else assert.equal(await scriptsDialog.getByRole("link").count(), 0);
  }
  await scriptsDialog.getByRole("button", { name: "Stop sharing" }).click();
  await shareButton.waitFor();
  tunnelProviders = [availableProvider("p")];
  failTunnel = true;
  await page.evaluate(() => {
    window.tunnelTimeouts = [];
    window.originalAbortTimeout = AbortSignal.timeout;
    AbortSignal.timeout = ms => { window.tunnelTimeouts.push(ms); return window.originalAbortTimeout(ms); };
  });
  const readsBeforeFailure = scriptReads;
  await shareButton.click();
  await scriptsDialog.getByRole("button", { name: "Stop sharing" }).waitFor();
  await expect(scriptsDialog.getByRole("alert")).toContainText("Sharing status refreshed from the host");
  assert.ok(scriptReads > readsBeforeFailure);
  assert.ok((await page.evaluate(() => window.tunnelTimeouts)).includes(45_000), "open timeout exceeds the SDK's 35-second deadline");
  await page.evaluate(() => { AbortSignal.timeout = window.originalAbortTimeout; });
  await scriptsDialog.getByRole("button", { name: "Stop sharing" }).click();
  await shareButton.waitFor();
  await expect(scriptsDialog.getByRole("alert")).toContainText("Could not confirm tunnel closing");
  failTunnel = false;

  // Pending provider and tunnel responses belong to the original workspace only.
  secondAgent = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("button.session", { hasText: "Other conversation" }).waitFor();
  for (const phase of ["providers", "open"]) {
    deferProviders = phase === "providers";
    deferTunnel = phase === "open";
    await shareButton.click();
    await expect.poll(() => phase === "providers" ? !!deferredProvider : !!deferredTunnel).toBe(true);
    await page.locator("button.session", { hasText: "Other conversation" }).click();
    await expect(scriptsDialog).toHaveCount(0);
    await expect(page.locator(".turn-footer").last()).toContainText("Extra model · low");
    await expect(page.locator(".turn-footer", { hasText: "Claude Opus 5.5" })).toHaveCount(0);
    const readsBeforeReply = scriptReads;
    if (phase === "providers") await deferredProvider.fulfill({ json: { providers: [availableProvider("stale")] } });
    else await deferredTunnel.abort("timedout");
    await page.waitForTimeout(100);
    assert.equal(scriptReads, readsBeforeReply, "stale failure must not refresh the new workspace");
    assert.equal(await scriptsDialog.count(), 0);
    tunnelOpen = false;
    await page.locator("button.session", { hasText: "Long conversation" }).click();
    await page.getByRole("button", { name: "Workspace scripts", exact: true }).click();
    await shareButton.waitFor();
    assert.equal(await scriptsDialog.getByRole("alert").count(), 0);
  }
  deferProviders = false; deferTunnel = false;
  await scriptsDialog.getByLabel("Close", { exact: true }).click();
  await page.locator('.head-tool[aria-label="Files"]').click();
  await page.locator(".prose a", { hasText: "the spec" }).click();
  await page.locator(".composer-notice", { hasText: "/tmp/spec.md" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");

  assert.equal(await agentImage.getAttribute("src"), "/api/hosts/alpha/agents/a1/image?path=%2Fcode%2Fapp%2Fdocs%2Fdiagram.png");
  // SVG never renders inline (it opens in a tab); raster images anywhere on the host's machine,
  // even outside the workspace, load through the host.
  assert.equal(await page.locator(".prose a", { hasText: "Flow" }).getAttribute("href"), "/?session=alpha%3Aa1&file=docs%2Fflow.svg");
  assert.equal(await page.locator('.prose img[alt="Lost"]').getAttribute("src"), "/api/hosts/alpha/agents/a1/image?path=%2Ftmp%2Flost.png");
  assert.equal(await page.locator(".prose img").count(), 2);

  const attachedImage = page.locator(".user-images img");
  await attachedImage.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector(".user-images img")?.naturalWidth > 0);
  await attachedImage.click();
  const attachedPreview = page.getByRole("dialog", { name: "Image", exact: true });
  await attachedPreview.waitFor();
  for (const [name, presses, limit] of [["Zoom in", 10, "800%"], ["Zoom out", 7, "25%"]]) {
    await page.keyboard.press("0");
    const button = attachedPreview.getByRole("button", { name });
    await button.focus();
    for (let i = 0; i < presses; i++) await page.keyboard.press("Enter");
    assert.equal(await attachedPreview.locator("output").textContent(), limit);
    assert.ok(await button.isDisabled(), `${name} is unavailable at the zoom limit`);
    assert.ok(await button.evaluate((el) => el === document.activeElement), `${name} keeps focus at the zoom limit`);
    await page.keyboard.press("n");
    assert.equal(await page.locator("section.new-session").count(), 0, "zoom bounds do not leak background shortcuts");
    await page.keyboard.press("Tab");
    assert.ok(await attachedPreview.evaluate((el) => el.contains(document.activeElement)), "Tab stays inside the dialog at the zoom limit");
  }
  await page.keyboard.press("Escape");

  // Square, tall and wide previews fit the stage before zoom on desktop and both mobile orientations.
  for (const [width, height, shape, dimensions] of [[1280, 720, "square", "1600 × 1600"], [390, 844, "tall", "600 × 2400"], [844, 390, "square", "1600 × 1600"], [390, 844, "wide", "2400 × 400"]]) {
    await page.setViewportSize({ width, height });
    await attachedImage.evaluate(async (img, shape) => { img.src = '/fixture-image.png?shape=' + shape; await img.decode(); }, shape);
    await attachedImage.click();
    const preview = page.getByRole("dialog", { name: "Image", exact: true });
    const image = preview.locator("img");
    await preview.getByText(dimensions, { exact: true }).waitFor();
    const before = await image.boundingBox();
    assert.ok(before.x >= 0 && before.y >= 0 && before.x + before.width <= width && before.y + before.height <= height, "fit makes every edge reachable");
    const center = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
    const zoom = () => page.locator(".lightbox output").evaluate((el) => parseInt(el.textContent, 10));
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, -250);
    await page.waitForFunction(() => parseInt(document.querySelector('.lightbox output').textContent, 10) > 100);
    const zoomed = await zoom();
    await page.mouse.wheel(0, 125);
    await page.waitForFunction((zoomed) => parseInt(document.querySelector('.lightbox output').textContent, 10) < zoomed, zoomed);
    await page.mouse.dblclick(center.x, center.y);
    assert.equal(await zoom(), 100);
    await page.keyboard.press("+");
    assert.equal(await zoom(), 125);
    await page.keyboard.press("0");
    assert.equal(await zoom(), 100);
    await preview.getByRole("button", { name: "Zoom in" }).click();
    await preview.getByRole("button", { name: "Reset zoom" }).click();
    assert.equal(await zoom(), 100);
    await page.mouse.click(center.x, center.y);
    assert.equal(await preview.count(), 1, "clicking the image does not dismiss the preview");
    const close = preview.getByRole("button", { name: "Close image" });
    const box = await close.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, "close stays on screen");
    await page.keyboard.press("n");
    assert.equal(await page.locator("section.new-session").count(), 0, "preview does not trigger background shortcuts");
    await preview.getByRole("button", { name: "Next image" }).focus();
    await page.keyboard.press("Tab");
    assert.ok(await preview.getByRole("button", { name: "Zoom out" }).evaluate((el) => document.activeElement === el), "Tab wraps within the dialog");
    await page.keyboard.press("Shift+Tab");
    assert.ok(await preview.getByRole("button", { name: "Next image" }).evaluate((el) => document.activeElement === el));
    await preview.getByText("1 / 3", { exact: true }).waitFor();
    await page.keyboard.press("+");
    await page.keyboard.press("ArrowRight");
    await preview.getByText("2 / 3", { exact: true }).waitFor();
    assert.equal(await image.getAttribute("alt"), "Agent diagram");
    assert.equal(await zoom(), 100, "gallery navigation resets zoom");
    await preview.getByRole("button", { name: "Previous image" }).click();
    await preview.getByText("1 / 3", { exact: true }).waitFor();
    if (shape === "tall") {
      const cdp = await page.context().newCDPSession(page);
      let timestamp = Date.now() / 1000;
      const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", {
        type, timestamp: timestamp += 0.05,
        touchPoints: points.map(([dx, dy], id) => ({ x: center.x + dx, y: center.y + dy, id })),
      });
      await touch("touchStart", [-15, 0], [15, 0]);
      await touch("touchMove", [-45, 0], [45, 0]);
      await touch("touchEnd");
      assert.ok(await zoom() > 100, "two fingers pinch to zoom");
      const beforePan = await image.boundingBox();
      await touch("touchStart", [0, 0]);
      await touch("touchMove", [0, 70]);
      await touch("touchEnd");
      assert.ok((await image.boundingBox()).y > beforePan.y, "one finger pans when zoomed");
      await touch("touchStart", [0, 0]);
      await touch("touchEnd");
      await touch("touchStart", [0, 0]);
      await touch("touchEnd");
      assert.equal(await zoom(), 100, "double-tap returns to fit");
      await touch("touchStart", [0, 0]);
      await touch("touchMove", [0, 150]);
      await touch("touchEnd");
      await cdp.detach();
    } else if (shape === "wide") await page.keyboard.press("Escape");
    else await close.click();
    await preview.waitFor({ state: "hidden" });
  }
  await page.setViewportSize({width:1280,height:900});

  // 1b. A single long line of thinking is cut off on screen, so it opens to show all of it.
  const thought = page.locator(".row-reasoning").last();
  assert.ok(await thought.locator(".line-text").evaluate((el) => el.scrollWidth > el.clientWidth), "the headline is clipped");
  await thought.locator("summary").click();
  await thought.locator(".reasoning-text", { hasText: "END_OF_THOUGHT" }).waitFor();
  await thought.locator("summary").click();
  await thought.locator(".reasoning-text").waitFor({ state: "detached" });

  const rowHover = page.locator(".row-hover-card");
  await page.mouse.move(1, 1);
  await page.setViewportSize({ width: 1280, height: 2400 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await thought.locator("summary .line-text").hover();
  await rowHover.getByText(/Considering whether/).waitFor();
  // Trigger the other preview without pointerout so both directions must dismiss their peer.
  const linkCard = page.getByRole("group", { name: "Link preview" });
  const mouseOver = { pointerType: "mouse", bubbles: true };
  await expect(reportLink).toBeInViewport();
  await reportLink.dispatchEvent("pointerover", mouseOver);
  await linkCard.waitFor();
  await rowHover.waitFor({ state: "detached" });
  await thought.locator("summary").dispatchEvent("pointerover", mouseOver);
  await page.getByRole("group", { name: "Block preview" }).waitFor();
  await linkCard.waitFor({ state: "hidden" });
  await reportLink.evaluate(el => el.click());
  await page.locator(".file-view").waitFor();
  await rowHover.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Close docs/report.md", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });

  // 2. Queue mode while running: the message waits above the composer, not in the conversation.
  const textarea = page.locator(".composer textarea");
  const deliveryMode = page.getByRole("combobox", { name: "Message delivery mode" });
  await deliveryMode.waitFor();
  assert.equal(await deliveryMode.inputValue(), "steer", "native steering is the default");
  // Search spans collapsed catalogues and providers; a different provider stays a draft until send.
  const modelTrigger = page.getByRole("button", { name: "Model", exact: true });
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const openModels = async () => { await modelTrigger.click(); await picker.waitFor(); };
  await expect(page.locator('select[aria-label="Model"]')).toHaveCount(0);
  await modelTrigger.press("Space");
  await expect(picker.getByLabel("Search models")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(modelTrigger).toBeFocused();
  await page.keyboard.press("Control+/");
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  const profileRequests = [];
  let releaseProfileSave;
  await page.route("**/api/hosts/alpha/profiles", async route => {
    const body = route.request().postDataJSON(); profileRequests.push(body);
    if (body.name === "Delayed profile") await new Promise(resolve => { releaseProfileSave = resolve; });
    return route.fulfill(profileRequests.length === 1 ? { status: 409, json: { error: "A profile with this name already exists." } } : { status: 201, json: { profile: { id: "saved", ...body } } });
  });
  await openModels();
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await page.getByLabel("Profile name", { exact: true }).fill("My profile");
  const profileName = page.getByLabel("Profile name", { exact: true });
  const selectedModel = await picker.locator('[role="option"][aria-selected="true"]').getAttribute("id");
  for (const key of ["ArrowDown", "ArrowUp", "Escape"]) {
    await profileName.press(key);
    assert.equal(await picker.isVisible(), true);
    assert.equal(await profileName.inputValue(), "My profile");
    assert.equal(await picker.locator('[role="option"][aria-selected="true"]').getAttribute("id"), selectedModel);
  }
  await profileName.press("Enter");
  await page.getByRole("alert").filter({ hasText: "A profile with this name already exists." }).waitFor();
  assert.equal(await page.getByLabel("Profile name", { exact: true }).inputValue(), "My profile");
  await page.getByLabel("Profile name", { exact: true }).fill("New profile");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved profile “New profile”", { exact: true }).waitFor();
  assert.equal(profileRequests.at(-1).provider, "claude");
  assert.equal(profileRequests.at(-1).model, "claude-opus-5-5");
  await page.getByLabel("Search models").focus();
  for (const key of ["Escape", "ArrowDown", "ArrowUp", "Enter"]) {
    await page.getByLabel("Search models").dispatchEvent("keydown", { key, isComposing: true });
    assert.equal(await picker.isVisible(), true);
    assert.equal(await picker.locator('[role="option"][aria-selected="true"]').getAttribute("id"), selectedModel);
  }
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await profileName.fill("Delayed profile");
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Profile name"]').disabled);
  const enabledControls = picker.locator("input:not(:disabled), button:not(:disabled)");
  await enabledControls.first().focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await enabledControls.last().evaluate(el => el === document.activeElement), true);
  await page.keyboard.press("Tab");
  assert.equal(await enabledControls.first().evaluate(el => el === document.activeElement), true);
  assert.equal(await picker.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
  assert.equal(await picker.getByRole("button", { name: "Cancel", exact: true }).isDisabled(), true);
  await page.getByLabel("Close model picker", { exact: true }).click();
  await openModels();
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await profileName.fill("Fresh draft");
  await expect.poll(() => typeof releaseProfileSave).toBe("function");
  const delayedResponse = page.waitForResponse(response => response.url().endsWith("/profiles"));
  releaseProfileSave();
  await delayedResponse;
  assert.equal(await picker.isVisible(), true);
  assert.equal(await profileName.inputValue(), "Fresh draft", "old save cannot clear a reopened picker draft");
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();

  // A profile save completing after navigation cannot alter the destination picker or draft.
  releaseProfileSave = undefined;
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await profileName.fill("Delayed profile");
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => typeof releaseProfileSave).toBe("function");
  await page.getByLabel("Close model picker", { exact: true }).click();
  await page.locator("button.session", { hasText: "Other conversation" }).click();
  await expect(picker).toBeHidden();
  await textarea.fill("Destination conversation draft");
  await openModels();
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await profileName.fill("Destination profile draft");
  const destinationModel = await picker.locator('[role="option"][aria-selected="true"]').getAttribute("id");
  const destinationNotices = await page.locator(".composer-notice").allTextContents();
  const navigatedProfileResponse = page.waitForResponse(response => response.url().endsWith("/profiles") && response.request().method() === "POST");
  releaseProfileSave();
  await (await navigatedProfileResponse).finished();
  await page.waitForTimeout(150);
  await expect(picker).toBeVisible();
  await expect(profileName).toHaveValue("Destination profile draft");
  await expect(profileName).toBeEnabled();
  await expect(picker.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(picker.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
  assert.equal(await picker.locator('[role="option"][aria-selected="true"]').getAttribute("id"), destinationModel);
  await expect(picker.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Saved profile “Delayed profile”", { exact: true })).toHaveCount(0);
  assert.deepEqual(await page.locator(".composer-notice").allTextContents(), destinationNotices, "late profile save cannot leak a composer notice");
  await expect(textarea).toHaveValue("Destination conversation draft");
  await page.getByLabel("Close model picker", { exact: true }).click();
  await textarea.fill("");
  await page.locator("button.session", { hasText: "Long conversation" }).click();
  await openModels();
  assert.equal(await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /Legacy Claude/ }).count(), 0);
  await page.getByRole("button", { name: "Legacy models", exact: true }).click();
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /Legacy Claude/ }).waitFor();
  await page.getByLabel("Search models").fill("extra");
  await page.getByLabel("Search models").press("ArrowDown");
  await page.getByLabel("Search models").press("Enter");
  await page.waitForTimeout(500);
  await expect(page.locator(".turn-footer").last()).toContainText("Claude Opus 5.5");
  assert.deepEqual(configChanges.at(-1), { model: "extra", expectedProvider: "claude" });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);
  await expect(modelTrigger, "stale running directory ticks cannot undo optimistic model").toHaveText("Extra model");
  await openModels();
  await expect(picker.getByRole("option", { selected: true })).toContainText("Extra model");
  await picker.getByRole("button", { name: "Recent", exact: true }).click();
  await expect(picker.getByRole("option").first()).toContainText("Extra model");
  await page.getByLabel("Search models").fill("legacy");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /Legacy Claude/ }).waitFor();
  await page.getByLabel("Search models").fill("gpt");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /GPT Switch/ }).waitFor();
  await page.getByLabel("Search models").press("Enter");
  await page.getByText("Next message switches to Codex · GPT Switch").waitFor();
  await page.getByLabel("Thinking", { exact: true }).selectOption("high");
  await page.getByLabel("Mode", { exact: true }).selectOption("full");
  assert.equal(configChanges.length, 1, "target thinking and mode are draft-only");
  await openModels();
  await expect(picker.getByRole("button", { name: "Codex", pressed: true })).toBeVisible();
  await expect(picker.getByRole("option", { selected: true })).toContainText("GPT Switch");
  await picker.getByRole("option", { selected: true }).click();
  await openModels();
  await page.getByRole("button", { name: "Save as profile…", exact: true }).click();
  await page.getByLabel("Profile name", { exact: true }).fill("Staged profile");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved profile “Staged profile”", { exact: true }).waitFor();
  assert.deepEqual(profileRequests.at(-1), { name: "Staged profile", provider: "codex", model: "gpt-switch", modeId: "full", thinkingOptionId: "high" });
  await page.getByLabel("Close model picker", { exact: true }).click();
  await textarea.fill("Switch next turn");
  await textarea.press("Enter");
  await page.getByText(/Provider switches cannot steer or interrupt/).waitFor();
  assert.equal(await textarea.inputValue(), "Switch next turn");
  assert.equal(providerSwitches.length, 0);
  await deliveryMode.selectOption("queue");
  rejectSwitch = true;
  await textarea.press("Enter");
  await page.getByText("Model unavailable", { exact: true }).waitFor();
  assert.equal(await textarea.inputValue(), "Switch next turn");
  await page.getByText("Next message switches to Codex · GPT Switch").waitFor();
  await textarea.press("Enter");
  await page.getByText("Provider switch queued for after this turn").waitFor();
  assert.equal(await page.locator(".row-optimistic").count(), 0, "queued switch never shows a sent bubble");
  assert.equal(providerSwitches.at(-1).activeTurnBehavior, "queue");
  assert.equal(providerSwitches.at(-1).thinkingOptionId, "high");
  assert.equal(providerSwitches.at(-1).modeId, "full");
  assert.equal(await page.getByText("Next message switches to Codex · GPT Switch").count(), 0);
  assert.equal(await textarea.inputValue(), "");
  await deliveryMode.selectOption("queue");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);
  assert.equal(await deliveryMode.inputValue(), "queue", "refresh preserves the explicit choice");
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const mode of ["queue", "steer", "interrupt"]) {
      await deliveryMode.selectOption(mode);
      await textarea.fill("layout check");
      const boxes = await page.locator(".composer").evaluate(form => {
        const box = el => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, width: r.width }; };
        return { form: box(form), mode: box(form.querySelector('.chip-behavior')), buttons: [...form.querySelectorAll('.composer-actions button')].map(box) };
      });
      assert.ok(boxes.mode.width < 110, `${width}/${mode}: compact mode control`);
      for (const button of boxes.buttons) {
        assert.ok(button.x >= boxes.form.x && button.right <= boxes.form.right, `${width}/${mode}: button stays inside composer`);
        assert.ok(button.width >= 28, `${width}/${mode}: button is not squeezed`);
      }
    }
    await textarea.fill("");
    await deliveryMode.selectOption("queue");
    if (width !== 768) await page.locator(".composer").screenshot({ path: `/tmp/litepaseo-composer-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Stress the action row with voice/cancel-sized controls, long labels and zoom.
  await page.locator('.composer-actions').evaluate(actions => {
    for (let i = 0; i < 3; i++) {
      const button = document.createElement('button');
      button.className = 'disc layout-fixture';
      button.type = 'button';
      button.textContent = '●';
      actions.append(button);
    }
  });
  for (const width of [1280, 320, 280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const zoom of [1, 1.5, 2]) {
      await page.evaluate(zoom => { document.body.style.zoom = String(zoom); }, zoom);
      await textarea.fill('a very long unbroken input '.repeat(100));
      await page.locator('.chip-behavior > span').evaluate(el => { el.textContent = 'A very long translated delivery mode label'; });
      const overflow = await page.locator('.composer').evaluate(form => {
        const bounds = form.getBoundingClientRect();
        const controls = form.querySelectorAll('.composer-actions > *, .composer-tool, .agent-controls, textarea');
        return [...controls].filter(el => {
          const r = el.getBoundingClientRect();
          return r.left < bounds.left - 1 || r.right > bounds.right + 1 || r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1;
        }).map(el => el.className);
      });
      assert.deepEqual(overflow, [], `${width}px at ${zoom} zoom: all controls stay inside composer`);
    }
  }
  await page.evaluate(() => { document.body.style.zoom = ''; document.querySelectorAll('.layout-fixture').forEach(el => el.remove()); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await deliveryMode.selectOption('interrupt');
  await deliveryMode.selectOption('queue');

  await textarea.fill("first queued");
  await textarea.press("Enter");
  await page.locator(".queue-item", { hasText: "first queued" }).waitFor();
  assert.equal(await textarea.inputValue(), "");
  assert.equal(await page.locator(".row-user", { hasText: "first queued" }).count(), 0);
  await textarea.fill("second queued");
  await textarea.press("Enter");
  await page.locator(".queue-item", { hasText: "second queued" }).waitFor();
  await textarea.fill("third queued");
  await textarea.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".queue-item").length === 3);
  await page.waitForTimeout(300);
  assert.equal(messages.length, 0, "nothing is sent while the turn runs");
  // Remove, edit back into the composer, and interrupt with one.
  await page.locator(".queue-item", { hasText: "second queued" }).getByRole("button", { name: "Remove queued message" }).click();
  await page.locator(".queue-item", { hasText: "third queued" }).getByRole("button", { name: "Edit queued message" }).click();
  await page.getByRole("textbox", { name: "Queued message text" }).fill("after the turn");
  await page.locator(".queue-item").getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".queue-item", { hasText: "after the turn" }).waitFor();
  await page.locator(".queue-item", { hasText: "first queued" }).getByRole("button", { name: "Interrupt" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".queue-item").length === 1);
  assert.deepEqual(messages.map((m) => [m.text, m.behavior]), [["first queued", "interrupt"]]);
  // Explicit Interrupt bypasses the queue and preserves its remaining message.
  for (const mode of ["steer", "interrupt"]) {
    await deliveryMode.selectOption(mode);
    await textarea.fill(`direct ${mode}`);
    const sent = page.waitForResponse(response => response.url().endsWith("/messages") && response.request().method() === "POST");
    await textarea.press("Enter");
    await sent;
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === "" && !document.querySelector('.composer textarea')?.disabled);
    assert.equal(messages.at(-1).text, `direct ${mode}`);
    assert.equal(messages.at(-1).behavior, mode);
    assert.equal(queue.length, 1);
    assert.equal(await page.locator(".queue-item").count(), 1);
  }
  await deliveryMode.selectOption("steer");
  assert.match(await page.locator(".chip-behavior").getAttribute("title"), /Paseo may interrupt/);
  provider = "cursor";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(() => !document.querySelector('select[aria-label="Message delivery mode"] option[value="steer"]'));
  assert.equal(await deliveryMode.inputValue(), "queue");
  provider = "claude";
  await deliveryMode.selectOption("queue");
  // The turn ends: the remaining message goes by itself.
  status = "idle";
  messages.push({ ...queue.shift(), behavior: "steer" }); // BFF owns dispatch; browser only reads the result.
  // Mocked streams end after their events; reconnect now, as a tab that becomes visible does.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(() => !document.querySelector(".queue-item"), null, { timeout: 10000 });
  assert.deepEqual(messages.map((m) => m.text), ["first queued", "direct steer", "direct interrupt", "after the turn"]);

  // Host-native queue: no local controls, withdrawal preserves an already-typed draft.
  queue.push({ id: "host-edit", text: "host edit text", source: "host", held: true, attachmentNames: [], providerSwitch: { provider: "pi" } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator(".queue-item", { hasText: "host edit text" }).waitFor();
  assert.equal(await page.getByText("Switch → pi", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Held on host", { exact: true }).count(), 1);
  assert.equal(await page.locator(".queue-item").getByRole("button", { name: "Pause", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Move queued message up" }).count(), 0);
  await textarea.fill("existing unsent draft");
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(queue.length, 1, "declining edit must not withdraw");
  assert.equal(await textarea.inputValue(), "existing unsent draft");
  await page.getByRole("button", { name: "Edit queued message" }).click();
  await page.getByRole("button", { name: "Withdraw and edit", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('textarea[placeholder]')?.value.includes("host edit text"));
  assert.equal(await textarea.inputValue(), "existing unsent draft\n\nhost edit text");
  await page.getByText("Select the provider switch to pi again before sending.", { exact: false }).waitFor();
  assert.equal(queue.length, 0);
  queue.push({ id: "host-promote", text: "host promote text", source: "host", attachmentNames: [] });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator(".queue-item", { hasText: "host promote text" }).waitFor();
  await page.getByRole("button", { name: "Send now", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".queue-item"));
  assert.equal(messages.at(-1).behavior, "steer");
  messages.pop();
  queue.push({ id: "host-remove", text: "host remove text", source: "host", attachmentNames: [] });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator(".queue-item", { hasText: "host remove text" }).waitFor();
  const protectedDraft = await textarea.inputValue();
  await page.getByRole("button", { name: "Remove queued message" }).click();
  await page.waitForFunction(() => !document.querySelector(".queue-item"));
  assert.equal(await textarea.inputValue(), protectedDraft);
  await textarea.fill("");


  // Delayed plain-text withdrawals stay scoped to their original draft, without a dialog.
  secondAgent = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("button.session", { hasText: "Other conversation" }).waitFor();
  for (const signout of [false, true]) {
    const text = signout ? "withdrawn before signout" : "withdrawn original draft";
    queue.push({ id: "delayed-edit", text, source: "host", attachmentNames: [] });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(".queue-item", { hasText: text }).waitFor();
    deferWithdrawal = true;
    await page.getByRole("button", { name: "Edit queued message" }).click();
    await expect.poll(() => deferredWithdrawals.length).toBeGreaterThan(0);
    await page.locator("button.session", { hasText: "Other conversation" }).click();
    await textarea.fill("other draft");
    await textarea.blur();
    if (signout) await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", {
      key: "litepaseo-composer-signout", newValue: "withdrawal-signout", storageArea: localStorage,
    })));
    await deferredWithdrawals.shift()();
    deferWithdrawal = false;
    await page.waitForTimeout(150);
    assert.equal(await textarea.inputValue(), signout ? "" : "other draft");
    assert.equal(await textarea.evaluate(el => el === document.activeElement), false, "late withdrawal must not steal focus");
    assert.equal(await page.getByText("Queued message moved to the composer.", { exact: true }).count(), 0);
    await page.locator("button.session", { hasText: "Long conversation" }).click();
    assert.equal(await textarea.inputValue(), signout ? "" : text);
    await textarea.fill("");
    if (signout) assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("withdrawn before signout")), false);
  }

  // Latest failed request falls back to the directory, never another unacknowledged value.
  deferConfig = true;
  for (const name of ["Extra model", "Legacy Claude"]) {
    await openModels();
    await picker.getByLabel("Search models").fill(name);
    await picker.getByRole("option", { name: new RegExp(name) }).click();
  }
  await expect.poll(() => deferredConfig.length).toBe(2);
  await deferredConfig[1].fulfill({ status: 409, json: { error: "B failed" } });
  await expect(modelTrigger).toHaveText("Claude Opus 5.5");
  await deferredConfig[0].fulfill({ status: 409, json: { error: "A failed" } });
  await page.waitForTimeout(100);
  await expect(modelTrigger).toHaveText("Claude Opus 5.5");
  deferConfig = false;

  // Per-conversation switch drafts survive navigation. A provider change off-screen
  // must invalidate the old catalogue even when the new provider refresh fails.
  secondAgent = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("button.session", { hasText: "Other conversation" }).waitFor();
  await openModels();
  await page.getByLabel("Search models").fill("gpt");
  await page.getByRole("option", { name: /GPT Switch/ }).click();
  await page.locator("button.session", { hasText: "Other conversation" }).click();
  assert.equal(await page.getByText("Next message switches to Codex · GPT Switch").count(), 0);
  await page.locator("button.session", { hasText: "Long conversation" }).click();
  await page.getByText("Next message switches to Codex · GPT Switch").waitFor();
  await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "litepaseo-composer-signout", newValue: "test-signout", storageArea: localStorage })));
  await page.getByText("Next message switches to Codex · GPT Switch").waitFor({ state: "hidden" });
  await page.locator("button.session", { hasText: "Other conversation" }).click();
  provider = "cursor";
  failConfigRead = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);
  const failedRead = page.waitForResponse(r => r.url().endsWith("/a1/config") && r.status() === 502);
  await page.locator("button.session", { hasText: "Long conversation" }).click();
  await failedRead;
  await page.waitForTimeout(100);
  assert.ok(await page.getByLabel("Model", { exact: true }).isDisabled(), "failed refresh cannot restore a different provider's cached options");

  // A late config response from the previous provider cannot overwrite new options.
  failConfigRead = false;
  deferConfigRead = true;
  provider = "claude";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => deferredConfigReads.length).toBeGreaterThan(0);
  deferConfigRead = false;
  provider = "cursor";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(modelTrigger).toBeEnabled();
  await deferredConfigReads[0].fulfill({ json: { models: [{ id: "stale", label: "Stale provider catalogue" }], modes: [], features: [] } });
  await page.waitForTimeout(100);
  await openModels();
  await picker.getByLabel("Search models").fill("stale");
  await expect(picker.getByRole("option", { name: /Stale provider catalogue/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  provider = "claude";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(300);

  // Incompatibility is not an upload failure; cancellation restores readiness.
  await page.getByLabel("Choose attachments").setInputFiles({ name: "tiny.png", mimeType: "image/png", buffer: tinyPng });
  await page.locator('.attachment-item[data-state="ready"]').waitFor();
  await openModels();
  await page.getByLabel("Search models").fill("gpt");
  await page.getByRole("option", { name: /GPT Switch/ }).click();
  await page.getByText(/Target provider does not support images/).waitFor();
  assert.equal(await page.getByLabel("Retry upload").count(), 0);
  assert.ok(await page.getByRole("button", { name: "Send", exact: true }).isDisabled());
  await page.locator(".composer-notice", { hasText: "Next message switches" }).getByRole("button", { name: "Cancel" }).click();
  await page.locator('.attachment-item[data-state="ready"]').waitFor();
  assert.ok(await page.getByRole("button", { name: "Send", exact: true }).isEnabled());
  await page.getByLabel("Remove attachment").click();

  // Idle switches omit queue behavior; cancellation leaves the ordinary draft untouched.
  await openModels();
  await page.getByLabel("Search models").fill("gpt");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /GPT Switch/ }).click();
  await textarea.fill("Keep this draft");
  await page.locator(".composer-notice", { hasText: "Next message switches" }).getByRole("button", { name: "Cancel" }).click();
  assert.equal(await textarea.inputValue(), "Keep this draft");
  await openModels();
  await page.getByLabel("Search models").fill("gpt");
  await page.getByRole("dialog", { name: "Choose model" }).getByRole("option", { name: /GPT Switch/ }).click();
  uncertainSwitch = true;
  const checksBefore = deliveryChecks;
  await textarea.press("Enter");
  await page.locator(".uncertain").waitFor();
  assert.equal(await textarea.inputValue(), "Keep this draft");
  await expect.poll(() => deliveryChecks).toBeGreaterThan(checksBefore);
  await page.getByRole("button", { name: "I checked", exact: true }).click();
  queueIdleSwitch = true;
  await textarea.press("Enter");
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === "" && !document.querySelector('.composer-notice')?.textContent?.includes('Next message switches'));
  await page.getByText("Provider switch queued for after this turn", { exact: true }).waitFor();
  queueIdleSwitch = false;
  assert.equal(await page.locator(".row-optimistic").filter({ hasText: "Keep this draft" }).count(), 0);
  assert.equal(providerSwitches.at(-1).text, "Keep this draft");
  assert.equal(providerSwitches.at(-1).activeTurnBehavior, undefined);

  // A definite rejection restores the draft and never retries in another mode.
  rejectNextSend = true;
  await textarea.fill("keep my instruction");
  const rejected = page.waitForResponse(response => response.url().endsWith("/messages") && response.status() === 409);
  await textarea.press("Enter");
  await rejected;
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === "keep my instruction");
  await page.getByText("Message not sent. Choose Queue or Interrupt.", { exact: false }).waitFor();
  assert.equal(messages.length, 4);
  assert.equal(queue.length, 0);
  assert.equal(await page.locator(".uncertain").count(), 0);
  await page.locator(".toast button").click();
  await textarea.fill("");

  await page.getByRole("button", { name: "Changes", exact: true }).first().click();
  assert.equal(await page.locator('.changes-panel pre').count(), 0, 'collapsed diffs do not render their hunks');
  await page.locator('.changes-panel summary').click();
  await page.getByText('const changed = true;', { exact: false }).waitFor();
  const hunk = page.locator(".changes-panel .diff-hunk-block");
  await hunk.getByRole("button", { name: "Add review comment" }).click();
  await expect(hunk.locator(".review-form button")).toHaveCount(2);
  for (const right of [false, true]) {
    assert.ok(await hunk.evaluate((el, right) => {
      el.scrollLeft = right ? el.scrollWidth : 0;
      const viewport = el.getBoundingClientRect();
      return el.scrollWidth > 3000 && (!right || el.scrollLeft > 0) && [...el.querySelectorAll(".review-form button")].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.left >= viewport.left && rect.right <= viewport.right;
      });
    }, right), "both review buttons stay within the diff scrollport");
  }
  await hunk.getByText("Cancel").click();
  diffFailure = true;
  await page.getByRole('button', {name: 'Refresh changes'}).click();
  await page.locator('.changes-panel [role=alert]').waitFor();
  assert.equal(await page.locator('.changes-panel details').count(), 0, 'failed refresh does not present stale diffs');
  diffFailure = false;
  await page.getByRole('button', { name: 'Search conversation', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search conversation content' }).fill('question');
  await page.locator('.conversation-search').getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.conversation-search .search-result').waitFor();
  await page.getByRole('button', { name: 'Close panel', exact: true }).click();

  // 3. Scrolling up loads earlier pages by itself; scrolling down pages forward and back to live.
  const timeline = page.locator(".timeline");
  const firstSeq = () => page.locator(".timeline [data-seq-start]").first().getAttribute("data-seq-start").then(Number);
  const liveFirst = await firstSeq();
  /**
   * Reads through the timeline as a person scrolls (wheel + scroll, one step per frame), inside
   * the page so no step waits on a test round trip. Returns every row rendered on the way.
   */
  const readThrough = (direction, touch = false) => timeline.evaluate(async (el, { direction, touch }) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const inHistory = () => [...document.querySelectorAll(".older button")].some((b) => b.textContent.includes("Back to latest"));
    const done = () => !document.querySelector(".older-loading") &&
      (direction === "up" ? el.querySelector("[data-seq-start]")?.dataset.seqStart === "1" : !inHistory());
    const seen = new Set();
    const record = () => el.querySelectorAll("[data-seq-start]").forEach((r) => seen.add(Number(r.dataset.seqStart)));
    const dy = direction === "up" ? -1500 : 1500;
    for (let i = 0; i < 3000 && !done(); i++) {
      record();
      if (touch) {
        const finger = y => new Touch({identifier:1,target:el,clientX:100,clientY:y});
        el.dispatchEvent(new TouchEvent('touchstart',{touches:[finger(200)],bubbles:true}));
        el.dispatchEvent(new TouchEvent('touchmove',{touches:[finger(direction === 'up' ? 260 : 140)],bubbles:true}));
        el.dispatchEvent(new TouchEvent('touchend',{touches:[],bubbles:true}));
      } else el.dispatchEvent(new WheelEvent("wheel", { deltaY: dy, bubbles: true }));
      el.scrollBy(0, dy);
      await frame();
    }
    record();
    return [...seen];
  }, { direction, touch });
  await readThrough("up");
  assert.ok((await firstSeq()) === 1, `paged back to the start (first row ${await firstSeq()}, live started at ${liveFirst})`);
  assert.ok(pages.length >= 3, "several earlier pages were fetched");
  assert.ok(await page.locator(".timeline [data-seq-start]").count() <= 150, "the window stays bounded");
  assert.equal(await page.getByRole("button", { name: "Show newer messages" }).count(), 0);
  const shownOnTheWayDown = new Set(await readThrough("down"));
  assert.equal(await page.getByRole("button", { name: "Back to latest" }).count(), 0, "returned to the live tail");
  assert.equal(shownOnTheWayDown.size, TOTAL, "paging forward shows every row once from the start to the tail");
  await page.setViewportSize({width:390,height:844});
  await readThrough("up", true);
  assert.equal(await firstSeq(),1,"touch-only paging reaches the beginning without clicking load more");
  await readThrough("down", true);
  assert.equal(await page.getByRole("button", {name:"Back to latest"}).count(),0);
  await page.setViewportSize({width:1280,height:900});
  await timeline.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await page.locator(`.timeline [data-seq-start="${TOTAL}"]`).waitFor();

  // 4. Turn footer, as in Paseo: Copy · model · finish time · duration.
  const footer = page.locator(".turn-footer").last();
  await footer.getByText("Claude Opus 5.5").waitFor();
  assert.equal(await footer.getByRole("button", { name: "Copy turn" }).textContent(), "Copy");
  assert.match(await footer.textContent(), /\d{1,2}:\d{2}/);
  assert.match(await footer.textContent(), /1m 15s/, "turn duration from the question to the answer");
  assert.equal(await footer.locator(".provider-icon").count(), 1);

  // 5. Rewind from a user message: a menu of the provider's modes; the prompt returns to the composer.
  const question = page.locator(".row-user", { hasText: `question ${TOTAL - 1}` });
  await question.hover();
  await question.getByRole("button", { name: "Rewind to this message" }).click();
  const menu = question.locator(".rewind-menu");
  await menu.getByText("This action cannot be undone").waitFor();
  assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["Rewind conversation", "Rewind files", "Rewind conversation and files"]);
  await menu.getByRole("menuitem", { name: "Rewind conversation", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".composer textarea").value === "question 399");
  assert.deepEqual(rewinds, [{ messageId: `msg-${TOTAL - 1}`, mode: "conversation" }]);
  await textarea.fill("");

  // 6. Outline rail: a tick per prompt; resting on it previews the prompt; clicking jumps there.
  const rail = page.getByRole("navigation", { name: "Prompts in this conversation" });
  await rail.waitFor();
  assert.equal(await rail.locator(".outline-slot").count(), TOTAL / 2);
  const tick = rail.getByRole("button", { name: /^11 of 200: question 21$/ });
  await tick.hover();
  await rail.locator(".outline-preview", { hasText: "question 21" }).waitFor();
  await tick.click();
  await page.locator('.timeline [data-seq-start="21"]').waitFor();
  const offset = await page.locator('.timeline [data-seq-start="21"]').evaluate((row) =>
    row.getBoundingClientRect().top - row.closest(".timeline").getBoundingClientRect().top);
  assert.ok(offset >= 0 && offset < 90, `the prompt is at the top of the view (${offset}px)`);
  await page.mouse.move(900, 400);
  await page.waitForFunction(() => !document.querySelector(".outline-preview"));
  // From there, scrolling down pages forward through the later turns back to the live tail.
  // One real wheel event first: the edge of a short window is reached by wheel, not scroll.
  await page.mouse.move(790, 400);
  await page.mouse.wheel(0, 1500);
  const seen = new Set(await readThrough("down"));
  const missing = [];
  for (let s = 21; s <= TOTAL; s++) if (!seen.has(s)) missing.push(s);
  assert.deepEqual(missing, [], "every row from the prompt to the tail was shown on the way down");
  assert.equal(await page.getByRole("button", { name: "Back to latest" }).count(), 0, "paged forward to the live tail");
  const seqs = await page.locator(".timeline [data-seq-start]").evaluateAll((rows) => rows.map((r) => Number(r.dataset.seqStart)));
  assert.ok(seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1), "no rows skipped or repeated");

  await page.getByRole('button', { name: 'Search conversation', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search conversation content' }).fill('question');
  await page.locator('.conversation-search').getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'More results', exact: true }).click();
  await page.getByRole("button", { name: "Previous match" }).click();
  await expect(page.locator('.conversation-search [aria-current=true]')).toContainText('#21 ');
  await page.getByRole('button', { name: 'Close panel', exact: true }).click();
  await page.locator('.timeline [data-seq-start="21"]').waitFor();
  await page.getByRole('button', {name: 'Search conversation', exact: true}).click();
  await page.getByRole('searchbox', {name: 'Search conversation content'}).fill('question');
  await page.locator('.conversation-search').getByRole('button', {name: 'Search', exact: true}).click();
  await page.locator('.conversation-search .search-result').waitFor();
  await page.getByRole('searchbox', {name: 'Search conversation content'}).fill('merged');
  assert.equal(await page.locator('.conversation-search .search-result').count(), 0);
  await page.locator('.conversation-search').getByRole('button', {name: 'Search', exact: true}).click();
  await page.locator('.conversation-search .search-result').click();
  await page.getByRole('button', {name: 'Close panel', exact: true}).click();
  await page.locator('.timeline [data-seq-start="400"]').waitFor();
  assert.equal(await page.locator('.timeline [data-seq-start="401"]').count(), 0, 'search hit within merged reply opens the containing row');
  await page.keyboard.press("Control+k");
  const cc = page.getByRole("dialog", { name: "Command center" });
  await cc.getByRole("tab", { name: "Messages" }).click();
  await cc.getByLabel("Command center search").fill("question");
  await cc.getByRole("option", { name: /Search all \d+ active session/ }).click();
  await cc.getByRole("option", { name: /Long conversation.*#301/ }).first().click();
  await page.locator('.timeline [data-seq-start="301"]').waitFor();
  // A file link opened in a new tab loads the app, selects the session and opens the file.
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1&file=src%2Fserver.ts&line=250`);
  await page.locator(".file-view .file-bar-path", { hasText: "src/server.ts" }).waitFor();
  await expectLineMark(250, 1);
  // Lines in a Markdown file show in its numbered source view.
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1&file=docs%2Freport.md&line=3`);
  await expectLineMark(3, 1);
  assert.equal(await page.locator(".file-markdown").count(), 0);
  // A slow open is reported with the browser's side of the timing.
  timelineDelay = 5000;
  const slowReport = page.waitForRequest((r) => r.url().endsWith("/api/diagnostics/timeline-slow"));
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  // Past 3 s the spinner says what it waits for: here the stream has not even connected.
  // Its headers come only with the whole snapshot, so it cannot say which layer waits.
  await page.locator(".timeline-empty", { hasText: "Still loading this conversation" }).waitFor();
  const report = (await slowReport).postDataJSON();
  timelineDelay = 0;
  assert.equal(typeof report.pageAgeMs, "number");
  assert.match(report.version, /^\d+\.\d+\.\d+/);
  assert.equal(report.hostId, "alpha");
  assert.equal(report.agentId, "a1");
  assert.ok(report.totalMs >= 3000 && report.connectedMs >= 3000 && report.firstByteMs >= report.connectedMs && report.rowsMs >= report.firstByteMs, JSON.stringify(report));
  assert.equal(report.via, "latest", "the first rows came through the plain request");
  // The kind of browser and how the body arrived, for telling held-back responses apart.
  assert.deepEqual([report.engine, report.os, report.standalone], ["blink", "linux", false]);
  assert.ok(report.chunks >= 1 && report.characters > 1000 && report.arrivals.length >= 1, JSON.stringify(report));
  assert.ok(report.lastChunkMs >= report.firstByteMs && report.lastChunkMs <= report.rowsMs, JSON.stringify(report));
  assert.ok(!("userAgent" in report));
  // A page built for another version than the server offers a reload.
  assert.equal(await page.locator(".update-toast").count(), 0);
  serverVersion = "99.0.0";
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  await page.locator(".update-toast", { hasText: "LitePaseo 99.0.0 is installed. Reload to use it." }).waitFor();
  serverVersion = null;
  await Promise.all([page.waitForEvent("load"), page.locator(".update-toast").getByRole("button", { name: "Reload" }).click()]);
  await page.locator(".side-section").waitFor();
  assert.equal(await page.locator(".update-toast").count(), 0);
  // A directory deep link reveals it in the Files panel, on a phone too.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1&dir=docs`);
  await page.locator('.tree-row.chosen[data-path="docs"]').waitFor();
  assert.ok(await page.locator('.tree-row[data-path="docs/report.md"]').isVisible());
  await page.locator('.tree-row[data-path="docs/report.md"]').click();
  await page.locator(".file-view .file-bar-path", { hasText: "docs/report.md" }).waitFor();
  assert.equal(new URL(page.url()).search, "");
  // Wave 3 fixture is isolated so history coverage still checks all 400 unmerged rows.
  waveFixture = true;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("litepaseo-prefs-v1") ?? "{}");
    localStorage.setItem("litepaseo-prefs-v1", JSON.stringify({ ...prefs, autoExpandFailedTools: true, touchOpenBlockDetails: true }));
  });
  const waveRequests = [];
  page.on("request", (request) => waveRequests.push(request.url()));
  const setHover = enabled => page.evaluate(value => {
    const key = "litepaseo-prefs-v1";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), linkHoverPreviews: value }));
  }, enabled);
  await setHover(false);
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  await page.locator(".row-reasoning summary").hover();
  await page.waitForTimeout(520);
  assert.equal(await rowHover.count(), 0);
  assert.ok(!waveRequests.some(url => url.includes("row-hover-preview-")));
  await setHover(true);
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  const group = page.locator('.row-tool[data-seq-start="5"]');
  await group.locator(".line-count", { hasText: "×2" }).waitFor();
  await expect.poll(() => waveRequests.some(url => url.includes("row-hover-preview-"))).toBe(true);
  await group.locator(".line-meta", { hasText: "+3 −2" }).waitFor();
  assert.equal(await page.locator('.row-tool[data-seq-start="6"]').count(), 0);
  assert.ok(await group.evaluate((el) => el.classList.contains("is-failed") && el.open), "group failure auto-opens");
  await group.locator("summary .line-text").hover();
  await page.waitForTimeout(550);
  assert.equal(await rowHover.count(), 0);
  await group.locator(".tool-error", { hasText: "fixture edit failed" }).waitFor();
  await group.getByRole("button", { name: "Next step" }).click();
  await group.locator(".tool-diff", { hasText: "+third" }).waitFor();
  assert.ok(await group.locator(".tool-diff").evaluate(pre => {
    pre.scrollLeft = pre.scrollWidth;
    return pre.scrollLeft > 0 && [...pre.querySelectorAll(".diff-add,.diff-del")].every(line =>
      Math.round(line.getBoundingClientRect().width) >= pre.scrollWidth);
  }), "all diff backgrounds reach the end of the longest line");
  assert.equal(await group.evaluate((el) => el.nextElementSibling.classList.contains("turn-footer")), true);
  await group.locator("summary .line-text").click();
  await group.locator(".tool-body").waitFor({ state: "detached" });

  const structured = page.locator('.row-reasoning[data-seq-start="2"]');
  await structured.locator("summary .line-text").click();
  await structured.locator(".reasoning-title", { hasText: "Confirm layout" }).waitFor();
  assert.ok(!(await structured.locator(".reasoning-text").textContent()).includes("END_OF_SECTION"));
  await structured.getByRole("button", { name: "Show more" }).click();
  await structured.getByText("END_OF_SECTION", { exact: false }).waitFor();
  await structured.locator("summary .line-text").click();
  await structured.locator(".reasoning-text").waitFor({ state: "detached" });

  const readImage = page.locator('.row-tool[data-seq-start="4"]');
  assert.equal(await readImage.locator("img").count(), 0);
  assert.ok(!waveRequests.some((url) => url.includes("wave.png")), "collapsed Read has no image request");
  assert.ok(!waveRequests.some((url) => /BlockDetailsPanel-.*\.js$/.test(url)), "panel chunk loads on demand");
  await page.mouse.move(1, 1);
  await structured.locator(".line-text").hover();
  await rowHover.getByText(/Check output/).waitFor();
  await page.keyboard.press("Escape");
  await rowHover.waitFor({ state: "detached" });
  await group.locator(".line-text").hover();
  await rowHover.locator(".diff-add").first().waitFor();
  await rowHover.locator("pre").evaluate(el => el.dispatchEvent(new Event("scroll")));
  await expect(rowHover).toBeVisible();
  await group.evaluate(el => el.closest(".timeline").dispatchEvent(new Event("scroll")));
  await rowHover.waitFor({ state: "detached" });
  await page.mouse.move(1, 1);
  await group.locator(".line-text").hover();
  await rowHover.getByRole("button", { name: "Open in details" }).click();
  const panel = page.getByRole("dialog", { name: "Block details" });
  await panel.getByText("4 / 4", { exact: true }).waitFor();
  await panel.getByText("2 / 2", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Copy", exact: true }).click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\+third/);
  assert.ok(await panel.locator(".block-details-body").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "wrapped diff fits");
  await page.keyboard.press("w");
  assert.equal(await panel.getByRole("button", { name: "Wrap" }).getAttribute("aria-pressed"), "false");
  const resize = panel.getByRole("separator", { name: "Resize block details" });
  const originalWidth = (await panel.boundingBox()).width;
  await resize.focus();
  await page.keyboard.press("ArrowLeft");
  assert.ok((await panel.boundingBox()).width > originalWidth);
  await panel.getByRole("button", { name: "Previous block" }).click();
  await panel.getByText("3 / 4", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector(".block-details img")?.naturalWidth > 0);
  assert.equal(await readImage.locator("img").count(), 0);
  await panel.getByRole("link", { name: "Open image preview" }).click();
  const gallery = page.getByRole("dialog", { name: "Image", exact: true });
  await gallery.waitFor();
  await page.keyboard.press("Escape");
  await gallery.waitFor({ state: "hidden" });
  await page.keyboard.press("ArrowLeft");
  await panel.getByText("2 / 4", { exact: true }).waitFor();
  await panel.getByText("Awaiting review", { exact: false }).waitFor();
  await page.keyboard.press("ArrowRight");
  await panel.getByText("3 / 4", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.equal(await group.locator(".tool-body").count(), 0, "details do not change the inline override");

  const todoRow = page.locator('.row-todo[data-seq-start="3"]');
  await todoRow.getByRole("button", { name: "Pin checklist", exact: true }).click();
  const pin = page.getByRole("complementary", { name: "Pinned checklist" });
  await pin.getByText("1 / 2", { exact: true }).waitFor();
  await pin.getByRole("button", { name: "Collapse checklist" }).click();
  await pin.getByText("Awaiting review", { exact: false }).waitFor({ state: "detached" });
  await pin.getByRole("button", { name: "Expand checklist" }).click();
  waveOps.push({ type: "upsert", row: waveRow(9, { type: "todo", items: [{ text: "New checkpoint", status: "completed" }] }, "wave-second"), seq: 9 });
  await pin.getByText("New checkpoint", { exact: true }).waitFor();
  await pin.locator(".todo-complete").waitFor();
  await pin.getByRole("button", { name: "Unpin checklist" }).click();
  await pin.waitFor({ state: "detached" });

  const shell = page.locator('.row-tool[data-seq-start="8"]');
  await shell.getByRole("button", { name: "Open in details" }).click();
  const output = panel.getByRole("region", { name: "Block content" });
  const atBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  await page.waitForFunction(() => {
    const el = document.querySelector(".block-details-body");
    return el && el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  });
  waveOps.push({ type: "upsert", row: waveShell("following output\n".repeat(40), 10), seq: 10 });
  await output.getByText("following output", { exact: false }).waitFor();
  assert.ok(await output.evaluate(atBottom));
  await output.evaluate((el) => { el.scrollTop = 0; });
  const back = panel.getByRole("button", { name: "Back to latest" });
  await back.waitFor();
  waveOps.push({ type: "upsert", row: waveShell("new output\n".repeat(60), 11), seq: 11 });
  await output.getByText("new output", { exact: false }).waitFor();
  assert.equal(await output.evaluate((el) => el.scrollTop), 0);
  await back.click();
  assert.ok(await output.evaluate(atBottom));
  await panel.getByRole("button", { name: "Increase font size" }).click();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  const failed = waveShell("failed", 12);
  failed.item.status = "failed";
  failed.item.detail.exit_code = 17;
  waveOps.push({ type: "upsert", row: failed, seq: 12 });
  await shell.locator(".line-meta", { hasText: "exit 17" }).waitFor();
  if (await shell.evaluate(el => el.open)) await shell.locator(".line-icon").click();
  await shell.locator("summary .line-text").hover();
  await rowHover.getByText(/failed · exit 17/).waitFor();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const tap = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await tap(group.locator(".line-text"));
  await panel.waitFor();
  assert.equal(await panel.getAttribute("aria-modal"), "true");
  assert.ok(await panel.getByRole("button", { name: "Reset font size" }).isEnabled(), "zoom survives reopening");
  await page.setViewportSize({ width: 768, height: 844 });
  const floating = await panel.boundingBox();
  assert.ok(floating.x > 0 && floating.y > 0 && floating.width <= 720 && floating.height <= 693);
  assert.ok(Math.abs(floating.x * 2 + floating.width - 768) < 2);
  const expandDetails = panel.getByRole("button", { name: "Expand block details" });
  assert.ok((await expandDetails.boundingBox()).height >= 44);
  await expandDetails.click();
  const expandedTablet = await panel.boundingBox();
  assert.ok(expandedTablet.height > 844 * 0.82 && expandedTablet.width > floating.width);
  await panel.getByRole("button", { name: "Fit block details" }).click();
  await page.setViewportSize({ width: 420, height: 844 });
  const bottom = await panel.boundingBox();
  assert.equal(bottom.width, 420);
  assert.ok(Math.abs(bottom.y + bottom.height - 844) < 2);
  const drawerHeight = (await panel.boundingBox()).height;
  await panel.getByRole("button", { name: "Expand block details" }).click();
  assert.ok((await panel.boundingBox()).height > drawerHeight);
  const pinchBox = await output.boundingBox();
  const mid = { x: pinchBox.x + pinchBox.width / 2, y: pinchBox.y + pinchBox.height / 2 };
  const fontOffset = (el) => parseInt(el.style.getPropertyValue("--details-font-offset"), 10);
  const originalOffset = await output.evaluate(fontOffset);
  const pinch = (type, offsets) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: offsets.map((dx, id) => ({ x: mid.x + dx, y: mid.y, id })),
  });
  await pinch("touchStart", [-20, 20]);
  await pinch("touchMove", [-55, 55]);
  await pinch("touchEnd", []);
  assert.ok((await output.evaluate(fontOffset)) > originalOffset, "drawer pinches to zoom");
  await panel.getByRole("button", { name: "Close block details" }).click();
  await panel.waitFor({ state: "detached" });
  await tap(group.locator(".line-icon"));
  await group.locator(".tool-body").waitFor();
  assert.equal(await panel.count(), 0, "leading icon always opens inline");

  waveRows[0].item.text = "Long prompt ".repeat(90) + "last line\n\n<system-notice>Fixture notice</system-notice>";
  waveRows[3] = waveRow(4, waveRows[5].item);
  waveRows[5] = waveRow(6, { type: "tool_call", name: "Edit", callId: "outside", status: "completed",
    detail: { type: "edit", filePath: "/tmp/outside.ts", oldString: "before", newString: "external change" } });
  waveRows[7] = waveRow(8, { type: "user_message", text: "Plain prompt\n".repeat(12) + "plain end" }, "wave-second");
  waveRows[6] = waveRow(7, { type: "assistant_message", text: [
    "<details><summary>More data</summary>", "", "| A | B |", "| --- | --- |", "| first | second |",
    "", "<script>window.injected=true</script>", "</details>",
  ].join("\n") });
  const setDensity = (chatDensity) => page.evaluate((chatDensity) => {
    const key = "litepaseo-prefs-v1";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || "{}"), chatDensity }));
  }, chatDensity);
  await setDensity("collapse-tools");
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  const card = page.locator(".turn-work").first();
  await card.locator(".work-summary").click();
  const headerIcon = panel.locator(".block-details-header > .icon");
  const workIcon = await headerIcon.innerHTML();
  await panel.locator(".work-step").first().click();
  await expect(panel.locator(".reasoning-title")).toHaveText(["Check output", "Confirm layout"]);
  await panel.getByRole("button", { name: "Files", exact: true }).click();
  await expect(panel.locator(".work-step")).toHaveCount(2);
  await panel.locator(".work-step").first().click();
  await expect(panel).toContainText("third");
  assert.equal(await headerIcon.innerHTML(), workIcon);
  await expect(panel.locator(".block-details-title")).not.toHaveClass(/mono/);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await card.getByRole("button", { name: "View changes" }).click();
  await expect(panel).toContainText("third");
  await panel.getByRole("button", { name: "/tmp/outside.ts" }).click();
  await expect(panel).toContainText("external change");
  await panel.getByRole("button", { name: "All steps" }).click();
  await expect(panel.locator(".work-step")).toHaveCount(3);
  await panel.getByRole("button", { name: "Close block details" }).click();
  await expect(card.locator(".work-file")).toHaveCount(0);
  await card.getByText(/Edited 2 files/).click();
  await card.getByRole("button", { name: "+2 −1, view changes to src/wave.ts" }).click();
  await expect(panel).toContainText("third");
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  const segmented = page.locator('.row-user[data-seq-start="1"]');
  const plain = page.locator('.row-user[data-seq-start="8"]');
  for (const [prompt, expected] of [[segmented, waveRows[0].item.text.split("\n\n")[0]], [plain, waveRows[7].item.text]]) {
    await prompt.locator(".bubble > .prompt-folded").waitFor();
    await prompt.getByRole("button", { name: "Copy message" }).click();
    await prompt.getByRole("button", { name: "Copied", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  }
  await segmented.getByRole("button", { name: "Show more", exact: true }).click();
  await expect(segmented.locator(".prompt-folded")).toHaveCount(0);
  await segmented.getByRole("button", { name: "Show less", exact: true }).click();
  const disclosure = page.locator(".markdown-disclosure");
  await disclosure.locator("summary").click();
  const wide = disclosure.locator(".table-wrap");
  await wide.locator("table").evaluate(el => { el.style.minWidth = "2000px"; });
  await expect(wide).toHaveAttribute("data-scroll-right", "");
  await expect(wide).toHaveAttribute("tabindex", "0");
  await wide.focus();
  await page.keyboard.press("ArrowRight");
  await expect(wide).toHaveAttribute("data-scroll-left", "");
  await wide.evaluate(el => { el.scrollLeft = 500; });
  const toolbar = wide.locator(".table-actions");
  const copyWidePng = async () => {
    await toolbar.getByRole("button", { name: "More table actions" }).click();
    await toolbar.getByRole("button", { name: "Copy PNG" }).click();
    await toolbar.getByRole("button", { name: "Copied", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    return page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const png = await item.getType("image/png");
      return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await png.arrayBuffer())));
    });
  };
  await expect(wide).toHaveAttribute("data-scroll-right", "");
  const maskedPng = await copyWidePng();
  await expect(wide).toHaveAttribute("data-scroll-left", "");
  await expect(wide).toHaveAttribute("data-scroll-right", "");
  assert.match(await wide.evaluate(el => getComputedStyle(el).maskImage), /linear-gradient/);
  // Keep the same compositing layers: removing the mask changes Chromium's corner antialiasing.
  await toolbar.getByRole("button", { name: "More table actions" }).blur();
  const maskedToolbar = await toolbar.screenshot();
  await wide.evaluate(el => { el.style.maskImage = "linear-gradient(black, black), linear-gradient(black, black)"; });
  assert.ok(maskedToolbar.equals(await toolbar.screenshot()), "scroll fades leave sticky toolbar pixels unchanged");
  await wide.evaluate(el => { el.style.maskImage = "none"; });
  assert.deepEqual(await copyWidePng(), maskedPng, "Copy PNG ignores scroll fades");
  await wide.evaluate(el => { el.style.removeProperty("mask-image"); el.scrollLeft = el.scrollWidth; });
  await expect(wide).toHaveAttribute("data-scroll-left", "");
  await expect(wide).not.toHaveAttribute("data-scroll-right", "");
  assert.equal(await disclosure.locator("script").count(), 0);
  await disclosure.locator("summary").click();
  await expect(wide).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Search conversation", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search conversation content" }).fill("last line");
  await page.locator(".conversation-search").getByRole("button", { name: "Search", exact: true }).click();
  await page.locator(".conversation-search .search-result").click();
  await expect(segmented.locator(".prompt-toggle")).toHaveText("Show less");
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
  await card.locator(".work-file a", { hasText: "/tmp/outside.ts" }).click();
  await page.getByText("Copied path: /tmp/outside.ts", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "/tmp/outside.ts");
  const originalDocument = await page.evaluateHandle(() => document);
  await card.locator(".work-file a", { hasText: "src/wave.ts" }).click();
  await page.locator(".file-view .file-bar-path", { hasText: "src/wave.ts" }).waitFor();
  await page.locator(".agent-tabs .file-tab", { hasText: "wave.ts" }).waitFor();
  assert.ok(await originalDocument.evaluate(doc => doc === document), "file opens in the same document");
  await originalDocument.dispose();
  await page.getByRole("button", { name: "Close src/wave.ts", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await setDensity("full");

  extensionFixture = true;
  waveFixture = false;
  const previewsBefore = previewRequests.length;
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  await page.locator(".assistant-segments .markdown-body").first().waitFor({ state: "attached" });
  const hoverReportLink = page.locator(".assistant-segments .prose a", { hasText: /^local report$/ });
  await hoverReportLink.waitFor();
  assert.equal(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches), false);
  await hoverReportLink.dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
  await page.waitForTimeout(410); // exceeds the hover threshold; touch must not attach delegated listeners
  assert.equal(previewRequests.length, previewsBefore);
  assert.equal(await page.locator(".link-hover-card").count(), 0);
  const external = page.locator('.row-assistant a[href="https://example.org/preview"]').first();
  await external.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const moveTouch = async distance => {
    const touch = { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 };
    await external.dispatchEvent("pointerdown", touch);
    await external.dispatchEvent("pointermove", { ...touch, clientX: 50 + distance });
  };
  await page.evaluate(() => navigator.clipboard.writeText("unchanged"));
  await moveTouch(20);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "unchanged");
  await external.dispatchEvent("pointerup", { pointerType: "touch" });
  await moveTouch(3);
  await expect(page.locator(".link-notice")).toHaveText("Link copied");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://example.org/preview");
  assert.ok(await external.evaluate(link => !link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }))));
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.detach();
  await page.setViewportSize({ width: 1280, height: 900 });
  // Chromium restores its desktop pointer capabilities on the next navigation.
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  assert.equal(await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches), true);

  const providerSwitch = page.locator(".row-provider-switch").filter({ hasText: "old-model" });
  await providerSwitch.getByText("Provider switched", { exact: true }).waitFor();
  assert.match(await providerSwitch.innerText(), /claude \/ old-model → codex \/ new-model/);
  assert.match(await providerSwitch.innerText(), /12 context items carried over/);
  await providerSwitch.getByText("Truncated", { exact: true }).waitFor();

  const hostileSwitch = page.locator(".row-provider-switch").filter({ hasText: hostileProvider });
  assert.equal(await hostileSwitch.locator("span").innerText(), `${hostileProvider} → <script>hostile</script>`);
  assert.equal(await hostileSwitch.locator("img, script, small").count(), 0);
  assert.equal(await page.evaluate(() => window.injected), undefined);

  const notice = page.locator(".system-notice-card");
  await notice.getByText("Review ready", { exact: true }).waitFor();
  await notice.getByText("Worker", { exact: true }).waitFor();
  await notice.locator("summary").click();
  await notice.locator("strong", { hasText: "review is complete" }).waitFor();

  const dispatchRow = page.locator(".row-user.is-dispatch");
  const dispatchCard = dispatchRow.locator(".dispatch-card");
  await dispatchCard.getByText("retaiko5dx", { exact: true }).first().waitFor();
  await dispatchCard.getByText("Historical / Unverified", { exact: true }).waitFor();
  await expect(dispatchCard.locator(".dispatch-status, .dispatch-open-btn")).toHaveCount(0);
  await dispatchCard.getByText("+42", { exact: true }).waitFor();
  await dispatchCard.getByText("main", { exact: true }).waitFor();
  await dispatchCard.locator(".dispatch-prose strong", { hasText: "Dispatch summary" }).waitFor();
  await expect(dispatchCard.locator(".dispatch-prose.is-folded")).toHaveAttribute("inert", "");
  assert.equal(await dispatchCard.locator(".dispatch-prose a, .dispatch-prose img").count(), 0);
  await dispatchCard.getByRole("button", { name: /Show full report/ }).click();
  await expect(dispatchCard.locator(".dispatch-prose.is-folded")).toHaveCount(0);
  await expect(dispatchCard.locator(".dispatch-prose")).not.toHaveAttribute("inert", "");
  assert.equal(await dispatchCard.locator(".dispatch-prose img").count(), 0);
  await expect(dispatchCard.locator(".dispatch-prose a")).toHaveCount(1);
  await expect(dispatchCard.locator('.dispatch-prose a[href="https://example.org/final"]')).toHaveCount(1);
  await dispatchCard.getByRole("button", { name: /Show less/ }).click();
  await expect(dispatchCard.locator(".dispatch-prose.is-folded")).toHaveAttribute("inert", "");
  await dispatchCard.locator(".dispatch-id").click();
  await dispatchCard.locator(".dispatch-id", { hasText: "Copied" }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "0ae74b9f-3e76-4e1f-9574-60f5a71b2640");
  await dispatchRow.getByRole("button", { name: "Copy message" }).click();
  await dispatchRow.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /<system-notice title="Literal">Kept verbatim<\/system-notice>/);
  await dispatchCard.locator(".dispatch-siblings", { hasText: "mac-mini" }).waitFor();
  const writing = page.locator(".codex-writing");
  await expect(writing.getByRole("link", { name: "Open in Mail" })).toHaveAttribute("href", /^mailto:\?subject=Project%20update&body=Hello/);
  await expect(page.locator(".codex-file .codex-file-link")).toHaveAttribute("href", /file=docs%2Fsummary.txt/);
  await writing.getByText("Email", { exact: true }).waitFor();
  await writing.getByRole("button", { name: "Short" }).click();
  await writing.getByText("Hello Team", { exact: true }).waitFor();
  await writing.getByText("2 words", { exact: true }).waitFor();
  await writing.getByRole("button", { name: "Copy", exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Hello Team");
  await draft.fill("");
  await page.getByRole("button", { name: "Check rollout" }).click();
  assert.equal(await draft.inputValue(), "Verify the rollout checklist.");
  const citation = page.locator(".assistant-segments .prose a", { hasText: /^server\.ts:7$/ });
  assert.match(await citation.getAttribute("href"), /[?&]file=src%2Fserver\.ts&line=7/);

  const markdownCode = page.locator(".chat-code", { hasText: "Preview heading" });
  const markdownSource = markdownCode.locator("pre.code[data-language=markdown]");
  await markdownSource.waitFor();
  await markdownCode.getByRole("button", { name: "Wrap", exact: true }).click();
  assert.equal(await markdownSource.locator("code").evaluate((el) => getComputedStyle(el).whiteSpace), "pre-wrap");
  await markdownCode.getByRole("button", { name: "Copy", exact: true }).click();
  await markdownCode.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trimEnd(), "# Preview heading\n\n**Bold draft**");
  await markdownCode.getByRole("button", { name: "Preview", exact: true }).click();
  await markdownCode.getByRole("heading", { name: "Preview heading" }).waitFor();
  await markdownCode.locator(".chat-code-preview strong", { hasText: "Bold draft" }).waitFor();
  await markdownCode.getByRole("button", { name: "Raw", exact: true }).click();
  await markdownSource.waitFor();

  assert.equal(previewRequests.length, previewsBefore, "nothing is prefetched");
  await hoverReportLink.scrollIntoViewIfNeeded();
  // Hover previews intentionally dismiss on scroll. Let the raw/preview layout and scroll settle.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await hoverReportLink.hover();
  const hover = page.getByRole("group", { name: "Link preview" });
  await hover.getByText("report.md", { exact: true }).waitFor();
  await hover.getByText("2.0 KiB", { exact: true }).waitFor();
  assert.equal(new URL(previewRequests.at(-1)).searchParams.get("path"), "docs/report.md");
  const copyPath = hover.getByRole("button", { name: "Copy path" });
  await copyPath.hover();
  await copyPath.click();
  await hover.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "/code/app/docs/report.md");
  await hoverReportLink.hover();
  await hover.waitFor();
  await page.keyboard.press("Escape");
  await hover.waitFor({ state: "hidden" });
  const webLink = page.locator(".assistant-segments .prose a", { hasText: /^the example website$/ });
  await webLink.hover();
  await hover.getByText("example.org", { exact: true }).waitFor();
  await hover.getByText("Docs <example>", { exact: true }).waitFor();
  assert.equal(await hover.locator("example").count(), 0, "titles are text, not HTML");
  await page.mouse.move(1, 1);
  await hover.waitFor({ state: "hidden" });
  await hoverReportLink.hover();
  await hover.getByRole("button", { name: "Open", exact: true }).click();
  await page.locator(".file-view .file-bar-path", { hasText: "docs/report.md" }).waitFor();
  await hover.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Close docs/report.md" }).click();

  for (const [tag, selector] of [["html", "#probe-html"], ["svg", "#probe-svg"]]) {
    const block = page.locator(".chat-code").filter({ has: page.locator(".chat-code-header span", { hasText: new RegExp("^" + tag + "$") }) });
    assert.equal(await block.locator("iframe").count(), 0);
    await block.getByText("Preview", { exact: true }).click();
    await block.frameLocator("iframe").locator(selector).waitFor();
    if (tag === "html") {
      await page.locator(".assistant-segments .prose a", { hasText: /^example\.html$/ }).click();
      await page.locator(".file-view iframe").waitFor();
      await expect(block.locator("iframe")).toHaveCount(0);
      await page.getByRole("button", { name: "Close example.html", exact: true }).click();
      await block.frameLocator("iframe").locator(selector).waitFor();
    }
    await block.getByText("Raw", { exact: true }).click();
    await block.locator("pre.code").waitFor();
  }
  const openProbe = name => page.locator(".assistant-segments .prose a", { hasText: new RegExp("^" + name + "$") }).click();
  const closeProbe = async name => page.getByRole("button", { name: "Close " + name, exact: true }).click();
  const viewer = page.locator(".file-view");
  for (const name of ["example.html", "example.svg", "fixed.svg"]) {
    const ext = name.split(".")[1];
    await openProbe(name);
    const frame = viewer.frameLocator("iframe");
    const probe = frame.locator("#probe-" + ext);
    await probe.waitFor();
    if (ext === "html") {
      await expect(probe).toHaveCSS("color", "rgb(1, 2, 3)");
      assert.equal(await probe.evaluate(() => document.title), "Probe");
      await probe.click();
      await expect(probe).toHaveText("false,false");
      await viewer.getByLabel("Zoom in").click();
      await expect(frame.locator("html")).toHaveCSS("zoom", "1.25");
    } else {
      const svg = frame.locator("main > svg");
      const width = () => svg.evaluate(el => el.getBoundingClientRect().width);
      const initial = await width();
      assert.ok(initial > 0);
      for (const [label, clicks, ratio] of [["Zoom in", 4, 2], ["Zoom out", 2, 0.5]]) {
        for (let i = 0; i < clicks; i++) await viewer.getByLabel(label).click();
        await expect.poll(async () => (await width()) / initial).toBeCloseTo(ratio, 1);
        await viewer.getByLabel("Reset zoom (100%)").click();
        await expect.poll(width).toBeCloseTo(initial, 0);
      }
    }
    await viewer.getByText("Source", { exact: true }).click();
    await viewer.locator(".code-gutter").waitFor();
    await viewer.getByText("Preview", { exact: true }).click();
    await frame.locator("#probe-" + ext).waitFor();
    await closeProbe(name);
  }
  await openProbe("jump HTML");
  await expectLineMark(2, 1);
  await closeProbe("example.html");
  await openProbe("blocks.ts:42-43");
  await expectLineMark(42, 2);
  await closeProbe("src/blocks.ts");
  await openProbe("shared.ts");
  await viewer.getByText("lib/shared.ts").click();
  await expectLineMark(7, 1);
  await closeProbe("lib/shared.ts");
  for (const [name, message] of [["fake.pdf", "Expected a PDF file"], ["big.pdf", "16 MB"], ["big.html", "5 MB"]]) {
    await openProbe(name);
    await expect(viewer.locator(".file-error")).toContainText(message);
    assert.equal(await viewer.locator("iframe, .file-bar-meta, .file-action").count(), 0);
    await closeProbe(name);
  }
  await openProbe("sample.pdf");
  await viewer.getByText("Open in new tab").waitFor();
  await viewer.getByLabel("Download file").waitFor();
  // Full Chromium hosts the PDF plugin under its built-in viewer extension.
  const pdfFrame = viewer.locator('iframe[title="sample.pdf"]');
  await pdfFrame.waitFor();
  const pdfUrl = new URL(await pdfFrame.getAttribute("src"), page.url()).href;
  if (fullChromium) await expect.poll(() => page.frames().some(f => f.url() === pdfUrl &&
    f.parentFrame()?.url().startsWith("chrome-extension://") && f.parentFrame()?.parentFrame()?.url() === pdfUrl)).toBe(true);
  assert.ok(!fileReads.includes("sample.pdf"));
  await closeProbe("sample.pdf");

  // Sandboxed ```app GenUI card: opaque origin, user-activation gate, draft & confirmed send.
  const genuiCard = page.locator(".genui-card").filter({ hasText: "Sandbox Probe" });
  await genuiCard.scrollIntoViewIfNeeded();
  const genuiFrameEl = genuiCard.locator("iframe.genui-frame");
  await genuiFrameEl.waitFor();
  assert.equal(await genuiFrameEl.getAttribute("sandbox"), "allow-scripts");
  const genuiFrame = genuiCard.frameLocator("iframe.genui-frame");
  await genuiFrame.locator("#origin-status", { hasText: "opaque-isolated" }).waitFor();
  await genuiFrame.locator("#dcl-status", { hasText: "dcl-ok" }).waitFor();
  await genuiFrame.locator("#tpl-status", { hasText: "tpl-preserved" }).waitFor();
  assert.equal(await page.getByRole("alertdialog").count(), 0, "direct postMessage & tampered userActivation auto-sends are blocked");
  await expect(genuiFrame.locator(".card")).toHaveCSS("display", "flex");
  await expect(genuiFrame.locator(".primary")).toHaveCSS("border-radius", "1px");
  // A viewport-sized body must not pin the iframe at its largest measured height.
  const root = genuiFrame.locator("#lp-genui-root");
  await root.evaluate(el => { document.body.style.minHeight = "100vh"; el.style.minHeight = "480px"; });
  await expect(genuiFrameEl).toHaveCSS("height", "480px");
  await root.evaluate(el => { el.style.minHeight = ""; });
  await expect.poll(() => genuiFrameEl.evaluate(el => el.clientHeight)).toBeLessThan(480);
  const cover = genuiFrame.locator("#cover");
  const loadedCover = () => cover.evaluate(async img => { await img.decode(); return img.src; });
  const firstCover = await loadedCover();
  assert.match(firstCover, /^blob:/);
  await expect(genuiFrame.locator("#missing")).toHaveAttribute("src", "data:,");
  await genuiFrame.locator("#inc-btn").click();
  const secondCover = await loadedCover();
  assert.match(secondCover, /^blob:/);
  assert.notEqual(secondCover, firstCover);
  await expect(genuiCard.locator(".genui-diag")).toHaveCount(0);
  await genuiFrame.locator("#count-val", { hasText: "1" }).waitFor();
  await genuiCard.getByRole("button", { name: "Code", exact: true }).click();
  await genuiCard.locator(".genui-code").waitFor();
  await genuiCard.getByRole("button", { name: "Preview", exact: true }).click();
  await genuiFrame.locator("#count-val", { hasText: "1" }).waitFor();
  await draft.fill("");
  await genuiFrame.locator("#draft-btn").click();
  await expect(draft).toHaveValue("Draft from sandbox");
  await page.waitForTimeout(400);
  await genuiFrame.locator("#send-btn").click();
  const sendConfirm = page.getByRole("alertdialog");
  await sendConfirm.getByText("Send message from interactive view?").waitFor();
  await sendConfirm.getByText("Send from sandbox").waitFor();
  await expect(sendConfirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await sendConfirm.getByRole("button", { name: "Cancel" }).click();
  await sendConfirm.waitFor({ state: "detached" });
  await genuiCard.getByRole("button", { name: "Reset" }).click();
  await expect(cover).not.toHaveAttribute("src", secondCover);
  assert.notEqual(await loadedCover(), firstCover);

  // Native presets share the frame's composer policy but never run supplied HTML.
  {
    const preset = (name, body, title = name) => ['```app template="' + name + '" title="' + title + '"', typeof body === "string" ? body : JSON.stringify(body), '```'].join("\n");
    const items = [{ label: "First", src: "lp-image:///tmp/cover.png", pixelated: true }, { label: "Second", src: "lp-image://docs/second%20cover.png", caption: "Updated" }];
    const original = extensionRows[1];
    extensionRows[1] = waveRow(2, { type: "assistant_message", text: [
      preset("gallery", { items }, "Covers"),
      preset("gallery", { mode: "compare", items }, "Pair"),
      preset("choices", { prompt: "Approve", mode: "multi", options: [
        { id: "a", label: "Blue", selected: true, src: items[0].src }, { label: "Green", tags: ["Fast"] },
      ] }),
      preset("metrics", { kpis: [{ label: "Uptime", value: "98%" }], bars: [{ label: "Jobs", value: 2, max: 4 }],
        table: { columns: ["Name", "Count", "Notes", "Status"], rows: [["A", 10, "", "ok"], ["B", 2, "", "ok"]], sortable: true } }),
      preset("steps", { steps: [{ title: "Review", status: "active", details: "Read first", refs: ["doc.txt"], action: { label: "Proceed", send: "Start review", tone: "warn" } }],
        actions: [{ label: "Wait", draft: "Wait for me" }] }),
      preset("unknown", "<script>throw Error('must not run')</script>"),
      preset("metrics", "{bad", "Broken"),
    ].join("\n\n") });
    await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
    const card = title => page.locator(".genui-card").filter({ has: page.locator(".extension-title", { hasText: title }) });
    const gallery = card("Covers");
    await gallery.scrollIntoViewIfNeeded();
    const first = gallery.getByRole("img", { name: "First" });
    await expect(first).toHaveCSS("image-rendering", "pixelated");
    assert.match(await first.evaluate(async img => { await img.decode(); return img.src; }), /^blob:/);
    const zoom = gallery.getByRole("button", { name: "Zoom 2×: First" });
    await expect(zoom).toHaveAttribute("aria-pressed", "false");
    await first.click();
    await expect(zoom).toHaveAttribute("aria-pressed", "true");
    assert.ok(await gallery.locator(".pan").first().evaluate(el => el.scrollWidth > el.clientWidth));
    await gallery.getByRole("button", { name: "Second", exact: true }).click();
    await expect(gallery.getByText("Updated")).toBeVisible();
    await expect(card("Pair").getByRole("img")).toHaveCount(2);
    const choices = card("choices");
    await expect(choices.locator("img")).toHaveAttribute("src", /^blob:/);
    const green = choices.getByRole("checkbox", { name: /Green/ });
    await choices.getByRole("checkbox", { name: /Blue/ }).press("Tab");
    await expect(green).toBeFocused();
    await expect(green).toHaveCSS("outline-style", "solid");
    await green.press("Space");
    await draft.fill("");
    await choices.getByRole("button", { name: "Add to composer" }).click();
    await expect(draft).toHaveValue("Approve: Blue (a), Green");
    await choices.getByRole("button", { name: "Reset" }).click();
    await expect(choices.getByRole("checkbox", { name: /Green/ })).not.toBeChecked();
    const metrics = card("metrics");
    await expect(metrics).toContainText("98%");
    assert.equal(await metrics.locator(".track > div").evaluate(el => el.style.width), "50%");
    await metrics.getByRole("button", { name: "Count" }).click();
    await expect(metrics.locator("tbody td").first()).toHaveText("B");
    await expect(metrics.locator("th[aria-sort]")).toHaveAttribute("aria-sort", "ascending");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(metrics.locator(".scroll")).toBeVisible();
    assert.ok(await metrics.locator(".scroll").evaluate(el => el.scrollWidth > el.clientWidth));
    assert.ok(await page.locator(".genui-template").evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth)));
    const steps = card("steps");
    await steps.locator("summary").click();
    await expect(steps.getByText("doc.txt")).toBeVisible();
    await expect(steps.getByText("Proceed")).toHaveAttribute("data-tone", "warn");
    await steps.getByText("Proceed").click();
    await expect(sendConfirm).toContainText("Start review");
    await expect(sendConfirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await sendConfirm.getByRole("button", { name: "Cancel" }).click();
    await draft.fill("");
    await page.waitForTimeout(400);
    await steps.getByText("Wait", { exact: true }).click();
    await expect(draft).toHaveValue("Wait for me");
    await expect(card("unknown")).toContainText("Unknown interactive template");
    await expect(card("Broken")).toContainText("Invalid template JSON");
    await card("Broken").getByText("View code").click();
    await expect(card("Broken").locator(".genui-code")).toHaveText("{bad");
    await expect(page.locator(".genui-card iframe")).toHaveCount(0);
    const sendPolicy = value => page.evaluate(value => {
      const key = "litepaseo-prefs-v1";
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), genUiSendPolicy: value }));
    }, value);
    await sendPolicy("draft-only");
    extensionRows[1] = waveRow(2, { type: "assistant_message", text: [
      preset("gallery", { mode: "grid", items: [...items, { src: "https://example.org/a.jpg" }] }),
      preset("choices", { options: [{ label: "Red" }, { label: "Blue" }], submitMode: "send", submitLabel: "Pick" }),
    ].join("\n\n") });
    await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
    await card("gallery").scrollIntoViewIfNeeded();
    await expect(card("gallery").locator("img")).toHaveCount(2);
    await expect(card("gallery")).toContainText("Image unavailable");
    const pick = choices.getByRole("button", { name: "Pick" });
    await expect(pick).toBeDisabled();
    await choices.getByText("Red").click();
    await choices.getByText("Blue").click();
    await draft.fill("");
    await pick.click();
    await expect(draft).toHaveValue("Selected: Blue");
    await expect(sendConfirm).toHaveCount(0);
    await sendPolicy("confirm");
    extensionRows[1] = original;
  }

  // Provider cards in expanded and compact views.
  extensionRows.splice(2, Infinity,
    waveRow(3, { type: "tool_call", name: "ask_question", status: "completed", detail: { type: "unknown", input: { questions: [
      { question: "Select fruit", options: ["Pear", "Apple"], answer: "Pear" }, { title: "Notes?", answer: "Fresh" },
    ] } } }),
    waveRow(4, { type: "tool_call", name: "update_steps", status: "completed", detail: { type: "unknown", input: { steps: [{ title: "Ship", status: "done" }] } } }),
    waveRow(5, { type: "tool_call", name: "call_mcp_tool", status: "completed", detail: { type: "shell", command: "MCP Tool docs.search" } }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  await expect(page.locator(".kind-mcp")).toContainText("docs / search");
  await page.locator(".kind-steps .line-name").click();
  await expect(page.locator(".kind-steps")).toContainText("Ship");
  await setDensity("collapse-tools");
  await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
  const questionCard = page.locator(".kind-question");
  await questionCard.locator(".line-name").click();
  await expect(questionCard.locator(".chosen")).toContainText("Pear");
  await questionCard.getByText("Next", { exact: true }).click();
  await expect(questionCard).toContainText("Fresh");
  await questionCard.getByText("Raw", { exact: true }).click();
  await expect(questionCard.locator("pre")).toContainText("ask_question");
  await setDensity("full");
  // An in-progress final row must never mount a partial HTML or SVG preview.
  extensionRows.length = 2;
  status = "running";
  for (const tag of ["html", "svg"]) {
    for (const closed of [false, true]) {
      extensionRows[1] = waveRow(2, { type: "assistant_message", text: "```" + tag + "\n<svg></svg>\n" + (closed ? "```" : "") });
      await page.goto(`http://127.0.0.1:${port}/?session=alpha%3Aa1`);
      const fence = page.locator(".chat-code");
      await fence.locator("pre.code").waitFor();
      await expect(fence.getByText("Preview", { exact: true })).toHaveCount(closed ? 1 : 0);
      assert.equal(await fence.locator("iframe").count(), 0);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS browser conversation: history, queue, rewind, outline, local links, grouped tools, block details, structured cards, code actions and link previews; no page errors");
} finally {
  await browser?.close();
  run("stop"); // returns once the instance has exited
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
