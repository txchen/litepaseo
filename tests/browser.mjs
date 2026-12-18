import { chromium, expect } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { checkBrowserTickets } from "./browser-local-ticket.mjs";
import { findFreePort, isolatedCliEnv } from "./test-env.ts";

// RFC 6238 TOTP, independent of the server implementation.
const base32 = (text) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of text.replace(/\s/g, "")) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
};
const totp = (secret, step) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = mac[19] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const directory = mkdtempSync(join(tmpdir(), "lp-ui-"));
const port = await findFreePort();
const env = isolatedCliEnv(directory, { port });
env.LITEPASEO_LOCAL_LOGIN = "1";
const run = (c) =>
  execFileSync(process.execPath, [resolve("dist/server/cli.mjs"), c], {
    env,
    encoding: "utf8",
    timeout: 15000,
  });
let browser;
try {
  run("start");
  browser = await chromium.launch({ headless: true });
  await checkBrowserTickets(browser, `http://127.0.0.1:${port}`, directory);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The inline theme boot script must pass the server's CSP (it is admitted by its hash).
  page.on("console", (m) => m.type() === "error" && /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  let markdownOverride = null;
  let finishMessage = null;
  let messageFailure = false;
  let confirmDelivery = false;
  const uploads = [];
  const configChanges = [];
  const messages = [],
    permissions = [];
  // Each mocked stream response ends after its events; the client reconnects with its cursor,
  // which exercises resume. The directory answers resumes with only what changed.
  const sse = (...events) => ({
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
  });
  const summary = (host, pending) => ({
    key: `${host}:shared-id`,
    hostId: host,
    id: "shared-id",
    workspaceId: "w-" + host,
    title: host + " conversation",
    status: "idle",
    provider: "codex",
    cwd: "/",
    project: host === "alpha" ? "litepaseo" : "infra",
    projectKey: null,
    activityAt: 1,
    attention: pending.length > 0,
    state: pending.length ? "needs_input" : host === "alpha" ? "unread" : "done",
    unread: !pending.length && host === "alpha",
    lastError: null,
    pendingPermissions: pending,
    model: "gpt-5",
    thinking: "high",
    contextUsed: 250_000,
    contextMax: 1_000_000,
  });
  // Threads (Paseo workspaces) are what the sidebar lists.
  const thread = (host, extra = {}) => ({
    key: `${host}:w-${host}`,
    hostId: host,
    id: "w-" + host,
    name: host + " conversation",
    title: null,
    project: host === "alpha" ? "litepaseo" : "infra",
    projectKey: host === "alpha" ? "litepaseo" : "infra",
    projectId: "proj-" + host,
    rootPath: "/code/" + host,
    directory: "/code/" + host,
    kind: "local_checkout",
    branch: "main",
    pinnedAt: 0,
    activityAt: 1,
    state: host === "alpha" ? "unread" : "needs_input",
    attention: host === "beta",
    unread: host === "alpha",
    ...extra,
  });
  const workspacesEvent = { type: "workspaces-snapshot", generation: "wgen-1", seq: 1, workspaces: [
    thread("alpha", { branch: "board-feature", labels: ["Board Ready"], diffStat: { additions: 12, deletions: 3 } }), thread("beta"),
  ] };
  // A second agent in beta's thread, to switch between.
  const helper = { ...summary("beta", []), key: "beta:helper", id: "helper", title: "beta helper", activityAt: 0, state: "done", unread: false };
  const hostsEvent = {
    type: "hosts",
    hosts: [
      { id: "alpha", label: "Alpha", state: "connected", version: "0.21.1", customIcons: true, toolPolicyEvaluation: true, archivedAgentsFilter: true },
      { id: "beta", label: "Beta", state: "connected" },
    ],
  };
  const resumes = [];
  let boardFixtures = [];
  const boardReplies = [], boardStops = [];
  await page.route("**/api/stream**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("generation") !== "gen-1")
      return route.fulfill(
        sse(hostsEvent, workspacesEvent, {
          type: "snapshot",
          generation: "gen-1",
          seq: 1,
          agents: [
            summary("alpha", []),
            summary("beta", [{ id: "p-1", name: "request_user_input", kind: "question", input: { questions: [
              { header: "Strategy", question: "Choose the strategy", options: [{ label: "Incremental" }, { label: "Rewrite" }] },
              { header: "Checks", question: "Select checks", multiSelect: true, options: [{ label: "Unit tests" }, { label: "Browser tests" }] },
              { header: "Notes", question: "Any notes?" },
            ] } }]),
            helper,
            ...boardFixtures,
          ],
        }),
      );
    resumes.push(url.searchParams.get("since"));
    const changes = [];
    if (permissions.length) changes.push({ key: "beta:shared-id", value: summary("beta", []) });
    if (creations.length)
      changes.push({
        key: "alpha:new-1",
        value: { ...summary("alpha", []), key: "alpha:new-1", id: "new-1", workspaceId: "w-new", title: "Brand new session", activityAt: 9 },
      });
    for (const a of archivedAgents) changes.push({ key: `${a.host}:${a.agentId}`, value: null });
    if (boardFixtures.length) {
      const seq = 100 + boardReplies.length;
      if (Number(url.searchParams.get("since")) >= seq) return route.fulfill(sse(hostsEvent));
      for (const a of boardFixtures) changes.push({ key: a.key, value: boardReplies.some(({ agentId }) => agentId === a.id)
        ? { ...a, state: "done", attention: false, pendingPermissions: [] } : a });
      return route.fulfill(sse(hostsEvent, { type: "changes", generation: "gen-1", seq, changes }));
    }
    return route.fulfill(
      changes.length
        ? sse(hostsEvent, { type: "changes", generation: "gen-1", seq: 2 + changes.length, changes })
        : sse(hostsEvent),
    );
  });
  const threadActions = [];
  /** Hosts whose timeline stream was requested, in order (each conversation reconnects while open). */
  const timelineOpens = [];
  let failCreation = false;
  let failedCreation;
  const creations = [],
    archivedAgents = [],
    renamedAgents = [],
    predictions = [],
    reads = [];
  await page.route("**/api/usage**", (route) =>
    route.fulfill({
      json: {
        fetchedAt: new Date().toISOString(),
        unavailableHosts: [],
        accounts: [
          {
            key: "codex",
            providerId: "codex",
            name: "Codex",
            plan: "Pro",
            source: null,
            status: "available",
            error: null,
            hosts: ["Alpha", "Beta"],
            windows: [
              { id: "5h", label: "5-hour", shortLabel: "5h", remainingPct: 91, resetsAt: new Date(Date.now() + 3 * 3600e3).toISOString(), tone: null },
              { id: "wk", label: "Weekly", shortLabel: "wk", remainingPct: 8, resetsAt: new Date(Date.now() + 3 * 86400e3).toISOString(), tone: null },
            ],
          },
        ],
      },
    }),
  );
  let hostConfig = { relay: { enabled: true }, appendSystemPrompt: "Original host instructions", mcp: { injectIntoAgents: true }, browserTools: { enabled: false }, agentProfiles: [], terminalProfiles: [], metadataGeneration: { providers: [] }, providers: { codex: { enabled: true } } };
  const hostSettingsWrites = [];
  const providerRefreshes = [];
  /** What a conversation holds (the plain request and the stream send the same). */
  const timelineReset = (host) => ({
    type: "reset",
    epoch: host,
    hasOlder: false,
    startCursor: null,
    rows: [
      {
        seqStart: 1,
        seqEnd: 1,
        timestamp: "t",
        provider: "codex",
        item: { type: "assistant_message", text: markdownOverride ?? `Hello from ${host}\n\nHeading ${host}\n===\n\n[reference][dest]\n\n[dest]: https://example.com/${host}\n\n<script>window.markdownUnsafe = true</script>\n\n\`\`\`ts\nconst safe = "English";\n\`\`\`` },
      },
      {
        seqStart: 2,
        seqEnd: 2,
        timestamp: "t",
        provider: "codex",
        item: { type: "plugin", pluginId: "turn-speed", id: "turn-1", kind: "turn-speed", version: 1, data: { provider: "codex", outputTokens: 12345, generationMs: 41200, requests: 6, tokensPerSecond: 87.2 } },
      },
      {
        seqStart: 3,
        seqEnd: 3,
        timestamp: "t",
        provider: "codex",
        item: { type: "plugin", pluginId: "next-input", id: "suggestion-tok", kind: "next-input", version: 1, data: { agentId: "shared-id", workspaceId: "w", token: "tok-" + host, status: "idle", text: "" } },
      },
    ].filter(row => markdownOverride === null || row.seqStart === 1),
  });
  const generated = [];
  let previousTitle = "Board runner";
  const titleToast = page.locator(".undo-toast", { hasText: "Verify build" });
  async function dismissTitle(agentId) {
    await titleToast.getByRole("button", { name: "Dismiss" }).click();
    assert.ok(generated.at(-1).endsWith("/" + agentId + "/generate-title"));
    await expect(titleToast).toHaveCount(0);
  }
  await page.route("**/api/next-suggestion", route => route.fulfill({ json: { configured: true, baseUrl: "https://example.test/v1", model: "mock", keyHint: "test" } }));
  const latestOpens = [];
  await page.route("**/api/hosts**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const host = p.split("/")[3];
    if (p.endsWith("/settings")) {
      if (route.request().method() === 'PATCH') { const body = route.request().postDataJSON(); hostSettingsWrites.push(body); hostConfig = { ...hostConfig, ...body.patch }; }
      return route.fulfill({json: {config: hostConfig, revision: 'r' + hostSettingsWrites.length, features: {agentProfiles:true,daemonStatusRpc:true,connectedClients:true,relayConfig:true,relayProtectedSecurity:true,daemonToolsConfig:true,tailscale:true}, version:'0.15.3'}});
    }
    if (/^\/api\/hosts\/[^/]+\/status$/.test(p)) return route.fulfill({ json: { tailscale: { state: "off" } } });
    if (p.endsWith('/lifecycle')) return route.fulfill({json:null});
    if (p.endsWith('/settings/providers') || p.endsWith('/settings/providers/refresh')) {
      const refresh = p.endsWith('/refresh');
      if (refresh) providerRefreshes.push(route.request().postDataJSON());
      const models = [{ id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', isDefault: true, thinking: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }], defaultThinkingId: 'high' }];
      if (providerRefreshes.length) models.unshift({ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', isDefault: false, thinking: [{ id: 'high', label: 'High' }], defaultThinkingId: 'high' });
      return route.fulfill({json: [
        { id: 'codex', label: 'Codex', source: 'builtin', enabled: true, status: 'ready', fetchedAt: refresh ? new Date().toISOString() : new Date(Date.now() - 3 * 86400e3).toISOString(), defaultModeId: null, modes: [{ id: 'full-access', label: 'Full access' }], models },
        { id: 'claude', label: 'Claude', source: 'builtin', enabled: false, status: 'unavailable', fetchedAt: null, defaultModeId: null, modes: [], models: [] },
      ]});
    }
    if (p.endsWith("/attachments/capabilities")) return route.fulfill({ json: { images: true, files: true, maxBytes: 8 * 1024 * 1024 } });
    if (p.endsWith("/attachments") && route.request().method() === "POST") {
      const id = crypto.randomUUID();
      uploads.push({ id, name: route.request().headers()["x-file-name"], text: route.request().postDataBuffer().toString() });
      return route.fulfill({ status: 201, json: { id } });
    }
    if (p.endsWith("/config") && route.request().method() === "GET")
      return route.fulfill({ json: { models: [{ id: "gpt-5", label: "GPT-5", thinking: [{ id: "low", label: "Low" }, { id: "high", label: "High" }], defaultThinkingId: "high" }], modes: [], features: [] } });
    if (p.endsWith("/config") && route.request().method() === "POST") {
      configChanges.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, notice: null } });
    }
    if (p.endsWith("/messages/status")) return route.fulfill({ json: { confirmed: confirmDelivery ? route.request().postDataJSON().messageIds : [] } });

    if (p.endsWith("/providers"))
      return route.fulfill({
        json: [
          {
            id: "codex",
            label: "Codex",
            status: "ready",
            defaultModeId: null,
            modes: [],
            models: [
              { id: "gpt-5", label: "GPT-5", isDefault: false, thinking: [], defaultThinkingId: null },
              { id: "gpt-5-codex", label: "GPT-5 Codex", isDefault: true, thinking: [{ id: "low", label: "Low" }, { id: "high", label: "High" }], defaultThinkingId: "high" },
            ],
          },
          { id: "pi", label: "Pi", status: "ready", defaultModeId: null, modes: [], models: [
            { id: "pi-default", label: "Pi default", isDefault: true, thinking: [] },
            { id: "pi-other", label: "Pi other", isDefault: false, thinking: [] },
          ] },
        ],
      });
    if (p.endsWith("/projects"))
      return route.fulfill({ json: [{ key: "k", name: "litepaseo", rootPath: "/code/litepaseo", kind: "git" }] });
    if (p.endsWith("/agents") && route.request().method() === "POST") {
      if (failCreation) {
        failCreation = false;
        failedCreation = route.request().postDataJSON();
        return route.fulfill({ status: 409, json: { error: "Creation rejected for retry test" } });
      }
      creations.push({ host, ...route.request().postDataJSON() });
      return route.fulfill({ status: 201, json: { id: "new-1", key: `${host}:new-1` } });
    }
    // alpha opens through the plain request; beta has none (an older server), so its stream
    // carries the rows as before.
    if (p.endsWith("/timeline/latest") && host === "alpha") {
      latestOpens.push(host);
      return route.fulfill({ json: timelineReset(host) });
    }
    if (p.endsWith("/timeline/stream")) {
      timelineOpens.push(host);
      return route.fulfill(sse({ type: "ops", ops: [timelineReset(host)] }));
    }
    if (p.includes("/agents/") && p.endsWith("/title")) {
      renamedAgents.push({ host, agentId: p.split("/")[5], ...(route.request().postDataJSON() ?? {}) });
      return route.fulfill({ json: { ok: true } });
    }
    if (p.includes("/agents/") && p.endsWith("/archive")) {
      archivedAgents.push({ host, agentId: p.split("/")[5] });
      return route.fulfill({ json: { ok: true } });
    }
    if (p.includes("/workspaces/")) {
      threadActions.push({ host, action: p.split("/").pop(), ...(route.request().postDataJSON() ?? {}) });
      return route.fulfill({ json: { ok: true } });
    }
    if (p.endsWith("/suggestion")) {
      predictions.push({ host, ...route.request().postDataJSON() });
      return route.fulfill({ json: { status: "ready", text: "Now add tests for the board" } });
    }
    if (p.endsWith("/read")) {
      reads.push(host);
      return route.fulfill({ json: { ok: true } });
    }
    if (p.endsWith("/messages")) {
      messages.push({ host, ...route.request().postDataJSON() });
      await new Promise(resolve => { finishMessage = resolve; });
      return route.fulfill({ status: messageFailure ? 502 : 200, json: messageFailure ? { error: "Delivery outcome unknown" } : { status: "acknowledged" } });
    }
    if (p.includes("/permissions/")) {
      const agentId = p.split("/")[5], body = route.request().postDataJSON();
      if (agentId.startsWith("board-")) boardReplies.push({ host, agentId, permissionId: decodeURIComponent(p.split("/").at(-1)), ...body });
      else permissions.push({ host, ...body });
      return route.fulfill({ json: { status: "acknowledged" } });
    }
    if (p.endsWith("/stop") && p.split("/")[5] === "board-run") {
      boardStops.push(host);
      return route.fulfill({ json: { ok: true } });
    }
    return route.continue();
  });
  // Mocked streams end after their events and the client reconnects a second later. After
  // changing what the mocks serve, reconnect at once the way a tab that becomes visible does.
  const resync = (target = page) => target.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.route("**/api/hosts/*/agents/*/generate-title", route => {
    generated.push(route.request().url());
    return route.fulfill({ json: { title: "Verify build", previousTitle } });
  });
  await page.goto(`http://127.0.0.1:${port}`);
  await page.getByLabel("Server access token").fill(readFileSync(join(directory, "token"), "utf8"));
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  // A collapsed project keeps showing what it holds: litepaseo has a finished, unseen session.
  const litepaseoGroup = page.locator(".group-row", { hasText: "litepaseo" });
  await litepaseoGroup.locator(".group-toggle").click();
  assert.equal(await page.locator("button.session", { hasText: "alpha conversation" }).count(), 0, "collapsed");
  assert.equal(await litepaseoGroup.locator(".status-dot.is-unread").count(), 1);
  assert.match(await litepaseoGroup.locator(".group-marks").getAttribute("title"), /1 finished, not viewed/);
  await litepaseoGroup.locator(".group-toggle").click();
  // The lead slot shows the project icon; hovering swaps in the fold chevron.
  await page.mouse.move(1000, 10);
  assert.equal(await litepaseoGroup.locator(".group-chevron").evaluate((el) => getComputedStyle(el).opacity), "0");
  let pinnedProjects = {};
  await page.route('**/api/project-pins', async route => {
    const input = route.request().postDataJSON();
    const key = JSON.stringify([input.hostId, input.projectIds[0]]);
    if (input.pinned) pinnedProjects[key] = 1; else delete pinnedProjects[key];
    return route.fulfill({json: pinnedProjects});
  });
  await page.getByRole('button', {name: 'View options', exact: true}).click();
  await page.getByRole("radio", { name: "Status", exact: true }).click();
  await expect(page.locator(".group-row", { hasText: "Needs you" })).toBeVisible();
  await expect(page.locator(".group-row", { hasText: "Unread" })).toBeVisible();
  await page.getByLabel("Hide done").check();
  await page.getByLabel("Hide done").uncheck();
  await page.getByRole("radio", { name: "By project" }).click();
  // The sidebar count and the host chips count the same thing: workspaces.
  const listCount = () => page.locator('.side-section .list-summary').textContent();
  const hostChips = page.getByRole('radiogroup', {name: 'Filter by host'});
  assert.equal(await listCount(), await hostChips.getByRole('radio', {name: /^All/}).locator('.chip-count').textContent());
  assert.match(await page.locator('.side-section .list-summary').getAttribute('title'), /^\d+ workspaces? in \d+ projects?$/);
  await hostChips.getByRole('radio', {name: /Alpha/}).click();
  assert.equal(await listCount(), await hostChips.getByRole('radio', {name: /Alpha/}).locator('.chip-count').textContent());
  await page.getByRole('button', {name: 'View options', exact: true}).click();
  const activeHostFilter = page.getByRole('group', {name: 'Active host filter', exact: true});
  assert.match(await activeHostFilter.textContent(), /Host: Alpha/);
  assert.equal(await page.locator('.view-menu').count(), 0);
  assert.equal(await page.locator('button.session', {hasText: 'beta conversation'}).count(), 0);
  await activeHostFilter.getByRole('button', {name: 'Clear host filter'}).click();
  await page.locator('button.session', {hasText: 'beta conversation'}).waitFor();
  assert.equal(await activeHostFilter.count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('litepaseo-host-filter')), null);
  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole('button', {name: 'Actions for project litepaseo'}).click();
  await page.getByRole('menuitem', {name: 'Pin project', exact: true}).click();
  await litepaseoGroup.locator('[title="Pinned project"]').waitFor();
  const pinLayout = await litepaseoGroup.locator('.group-name').evaluate(el => {
    const name = el.querySelector('.group-name-text').getBoundingClientRect();
    const pin = el.querySelector('.project-pin').getBoundingClientRect();
    return {gap: pin.left - name.right, centerOffset: Math.abs((pin.top + pin.bottom - name.top - name.bottom) / 2)};
  });
  assert.ok(pinLayout.gap >= 4 && pinLayout.gap <= 6 && pinLayout.centerOffset < 1, JSON.stringify(pinLayout));

  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole('button', {name: 'Actions for project litepaseo'}).click();
  await page.getByRole('menuitem', {name: 'Unpin project', exact: true}).click();
  await litepaseoGroup.locator('[title="Pinned project"]').waitFor({state: 'detached'});
  await litepaseoGroup.hover();
  for (let i = 0; i < 50 && (await litepaseoGroup.locator(".group-chevron").evaluate((el) => getComputedStyle(el).opacity)) !== "1"; i++)
    await page.waitForTimeout(20);
  assert.equal(await litepaseoGroup.locator(".group-chevron").evaluate((el) => getComputedStyle(el).opacity), "1");
  assert.equal(await litepaseoGroup.locator(".group-icon").evaluate((el) => getComputedStyle(el).visibility), "hidden");
  // Project menu: paseo.json settings with a revision guard, and removal.
  const configWrites = [];
  const removals = [];
  await page.route("**/api/hosts/alpha/project-config**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      const body = request.postDataJSON();
      configWrites.push(body);
      return route.fulfill({ json: { rootPath: body.root, config: body.config, revision: { mtimeMs: 2, size: 20 } } });
    }
    return route.fulfill({ json: { rootPath: "/code/alpha", config: { worktree: { setup: "npm ci" } }, revision: { mtimeMs: 1, size: 10 } } });
  });
  const projectEdits = [];
  await page.route("**/api/hosts/alpha/projects/**", (route) => {
    if (route.request().url().endsWith("/edit")) {
      projectEdits.push(route.request().postDataJSON());
      return route.fulfill(projectEdits.length === 1 ? { status: 422, json: { error: "Download failed (404)", scope: "icon" } } : { json: { ok: true } });
    }
    removals.push(route.request().method() + " " + new URL(route.request().url()).pathname);
    return route.fulfill({ json: { ok: true, removedWorkspaceIds: [] } });
  });
  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole("button", { name: "Actions for project litepaseo" }).click();
  await page.getByRole("menuitem", { name: "Project settings…" }).click();
  const settings = page.getByRole("dialog", { name: "Project settings" });
  const setup = settings.getByLabel("Worktree setup commands");
  await page.waitForFunction(() => document.querySelector("#ps-setup")?.value === "npm ci");
  assert.equal(await settings.getByRole("button", { name: "Save" }).isDisabled(), true, "nothing to save yet");
  await setup.fill("npm ci\nnpm run build");
  await settings.getByLabel("Commit messages").fill("Conventional Commits");
  // A script is edited in its own dialog; name and command are required.
  await settings.getByRole("button", { name: "Add script" }).click();
  await page.getByRole("dialog", { name: "New script" }).waitFor();
  const scriptDialog = page.locator(".ps-script-overlay [role=dialog]");
  await scriptDialog.getByRole("button", { name: "Save" }).click();
  await scriptDialog.getByText("Name is required").waitFor();
  await scriptDialog.getByText("Command is required").waitFor();
  await scriptDialog.getByLabel("Script name").fill("dev");
  await scriptDialog.getByLabel("Script command").fill("npm run dev");
  await page.getByRole("dialog", { name: "Edit dev" }).waitFor();
  await scriptDialog.getByLabel("Run as a service").check();
  await scriptDialog.getByRole("button", { name: "Save" }).click();
  await settings.getByText("service · npm run dev").waitFor();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await settings.getByText("Project saved").waitFor();
  assert.deepEqual(configWrites, [
    {
      root: "/code/alpha",
      config: {
        worktree: { setup: "npm ci\nnpm run build" },
        scripts: { dev: { command: "npm run dev", type: "service" } },
        metadataGeneration: { commitMessage: { instructions: "Conventional Commits" } },
      },
      revision: { mtimeMs: 1, size: 10 },
    },
  ]);
  // Name and icon: Paseo's "Edit project" sheet behind the pencil next to the title.
  await settings.getByRole("button", { name: "Edit project" }).click();
  const editSheet = page.getByRole("dialog", { name: "Edit project" });
  assert.equal(await editSheet.getByRole("button", { name: "Save changes" }).isDisabled(), true, "nothing changed yet");
  assert.equal(await editSheet.getByRole("button", { name: "Use automatic" }).count(), 0, "the icon is automatic already");
  await editSheet.getByLabel("Project name").fill("  Lite  ");
  await editSheet.getByLabel("Image or website URL").fill("https://example.com/");
  await editSheet.getByRole("button", { name: "Save changes" }).click();
  await editSheet.getByText("Download failed (404)").waitFor();
  await editSheet.getByLabel("Image or website URL").fill("");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await editSheet.locator("input[type=file]").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await editSheet.getByText("logo.png").waitFor();
  assert.match(await editSheet.locator(".group-icon img").getAttribute("src"), /^data:image\/png;base64,/);
  await editSheet.getByRole("button", { name: "Use automatic" }).click();
  assert.equal(await editSheet.locator(".group-icon img").count(), 0, "automatic shows the letter until the daemon finds an icon");
  await editSheet.locator("input[type=file]").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await editSheet.getByRole("button", { name: "Save changes" }).click();
  await editSheet.waitFor({ state: "detached" });
  await settings.getByText("Project updated").waitFor();
  assert.deepEqual(projectEdits, [
    { rename: { customName: "Lite" }, icon: { type: "url", url: "https://example.com/" } },
    { rename: { customName: "Lite" }, icon: { type: "upload", data: png } },
  ]);
  await page.locator(".project-settings").getByRole("button", { name: "Close", exact: true }).last().click();
  await page.locator(".project-settings").waitFor({ state: "detached" });
  // Destructive actions ask in an in-app dialog; Escape and Cancel answer no.
  const confirmation = page.getByRole("alertdialog");
  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole("button", { name: "Actions for project litepaseo" }).click();
  await page.getByRole("menuitem", { name: "Remove project…" }).click();
  await confirmation.getByText("Files on disk are not touched", { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Cancel", "a destructive confirmation starts on Cancel");
  await page.keyboard.press("Escape");
  await confirmation.waitFor({ state: "detached" });
  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole("button", { name: "Actions for project litepaseo" }).click();
  await page.getByRole("menuitem", { name: "Remove project…" }).click();
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirmation.waitFor({ state: "detached" });
  assert.deepEqual(removals, [], "dismissing the confirmation removes nothing");
  await litepaseoGroup.hover();
  await litepaseoGroup.getByRole("button", { name: "Actions for project litepaseo" }).click();
  await page.getByRole("menuitem", { name: "Remove project…" }).click();
  await confirmation.getByRole("button", { name: "Remove project", exact: true }).click();
  for (let i = 0; i < 50 && !removals.length; i++) await page.waitForTimeout(20);
  assert.deepEqual(removals, ["DELETE /api/hosts/alpha/projects/proj-alpha"]);
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  await page.getByText("Hello from beta", { exact: true }).waitFor();
  await page.locator('.markstream-vue h1').filter({ hasText: 'Heading beta' }).waitFor();
  assert.equal(await page.locator('.markstream-vue a').getAttribute('href'), 'https://example.com/beta');
  assert.match(await page.locator('.markstream-vue pre').textContent(), /const safe = "English";/);
  assert.equal(await page.evaluate(() => window.markdownUnsafe), undefined);
  assert.equal(await page.locator('.markstream-vue script').count(), 0);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('.markstream-vue.dark').waitFor();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('.markstream-vue:not(.dark)').waitFor();

  // Terminal lives in the center and loads its renderer only when opened.
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(r => /\/xterm-/.test(r.name))), false);
  const terminalInput = [];
  await page.route('**/api/hosts/*/terminals**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/stream')) return route.fulfill(sse({ t: 'o', d: Buffer.from('English 😀 e\u0301 ┌──┐ \ue0b0\r\nready> ').toString('base64') }));
    if (path.endsWith('/input')) {
      terminalInput.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: [{ id: 'term-test', name: 'Shell', title: null }] });
  });
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('.chat > .terminals .xterm').waitFor();
  assert.equal(await page.locator('.side-panel .terminals').count(), 0);
  assert.equal(await page.locator('.timeline-wrap').isVisible(), false);
  const terminalBox = await page.locator('.terminals').boundingBox();
  const chatBox = await page.locator('.chat').boundingBox();
  assert.ok(terminalBox.width >= chatBox.width - 2 && terminalBox.height > 300);
  await page.locator('.xterm-helper-textarea').fill('echo hello');
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(r => /addon-unicode11/.test(r.name)));
  await page.waitForTimeout(150);
  assert.ok(terminalInput.some(input => input.data?.includes('echo hello')));
  await page.locator('.agent-tabs .agent-tab .file-tab-open').first().click();
  assert.equal(await page.locator('.terminals').isVisible(), false);
  await page.locator('.agent-tabs .file-tab-open').filter({ hasText: 'Terminal' }).click();
  assert.equal(await page.locator('.terminals').isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.ok((await page.locator('.terminals').boundingBox()).width <= 390);
  await page.getByLabel('Close terminal tab').click();
  assert.equal(await page.locator('.terminals').count(), 0);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Appends retain settled paragraph DOM; full-source replacements invalidate it.
  markdownOverride = 'Stable paragraph\n\nstream-tail-one';
  await resync();
  await page.getByText('stream-tail-one', { exact: true }).waitFor();
  await page.evaluate(() => { window.stableParagraph = [...document.querySelectorAll('.markstream-vue p')].find(p => p.textContent === 'Stable paragraph'); });
  markdownOverride += '-English-two';
  await resync();
  await page.getByText('stream-tail-one-English-two', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.stableParagraph === [...document.querySelectorAll('.markstream-vue p')].find(p => p.textContent === 'Stable paragraph')), true);
  markdownOverride += '\n\n```ts\n' + 'const line = 1;\n'.repeat(300) + '```';
  await resync();
  await page.waitForFunction(() => {
    const el = document.querySelector('.timeline');
    return el.querySelector('pre')?.textContent?.includes('const line = 1;')
      && el.scrollHeight > el.clientHeight + 200 && el.scrollHeight - el.scrollTop - el.clientHeight < 5;
  });
  // Even a small upward mouse-wheel tick (< 120px from the bottom) must unfollow the live tail
  // so tail updates/resizes (such as next-message suggestion loading/ready) do not yank it back.
  const timelineBox = await page.locator('.timeline').boundingBox();
  await page.mouse.move(timelineBox.x + timelineBox.width / 2, timelineBox.y + timelineBox.height / 2);
  await page.mouse.wheel(0, -60);
  await page.waitForFunction(() => {
    const el = document.querySelector('.timeline');
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    return dist >= 40 && dist < 120;
  });
  const topAfterSmallWheelUp = await page.locator('.timeline').evaluate(el => el.scrollTop);
  markdownOverride += '\n\nTail growth while scrolled slightly up\n\nSecond tail line';
  await resync();
  await page.getByText('Second tail line', { exact: true }).waitFor();
  await page.waitForTimeout(100);
  assert.ok(
    Math.abs(await page.locator('.timeline').evaluate(el => el.scrollTop) - topAfterSmallWheelUp) < 2,
    'Small upward wheel scroll near the bottom must not be pulled back to the tail',
  );
  // Scrolling back down to the bottom edge re-attaches live tail following.
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(() => {
    const el = document.querySelector('.timeline');
    return el.scrollHeight - el.scrollTop - el.clientHeight < 5;
  });
  markdownOverride += '\n\nReattached tail line';
  await resync();
  await page.getByText('Reattached tail line', { exact: true }).waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('.timeline');
    return el.scrollHeight - el.scrollTop - el.clientHeight < 5;
  });
  await page.locator('.timeline').evaluate(el => { el.scrollTop = 0; });
  await page.waitForTimeout(100);
  markdownOverride += '\n\nMore output';
  await resync();
  await page.getByText('More output', { exact: true }).waitFor();
  assert.equal(await page.locator('.timeline').evaluate(el => el.scrollTop), 0, 'Output must not steal the reader scroll');
  markdownOverride = 'Replacement';
  await resync();
  await page.getByText('Replacement', { exact: true }).waitFor();
  assert.equal(await page.getByText('Stable paragraph', { exact: true }).count(), 0);
  markdownOverride = null;


  await page.getByLabel("Choose attachments").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("ATTACHMENT_CONTENT") });
  await page.locator(".attachment-item[data-state=ready]").waitFor();
  assert.equal(await page.getByRole("button", { name: "Voice input" }).count(), 0, "no microphone until voice input is set up");
  await page.locator(".composer textarea").fill("Hello beta");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".composer textarea").value === "");
  await page.locator(".composer textarea").fill("Next beta draft");
  while (!finishMessage) await new Promise(r => setTimeout(r, 10));
  finishMessage();
  finishMessage = null;
  await page.waitForFunction(() => !document.querySelector('.disc-send').disabled);
  assert.equal(await page.locator(".composer textarea").inputValue(), "Next beta draft");
  messageFailure = true;
  await page.getByRole("button", { name: "Send", exact: true }).click();
  while (!finishMessage) await new Promise(r => setTimeout(r, 10));
  await page.locator("button.session", { hasText: "alpha conversation" }).click();
  await page.locator(".composer textarea").fill("Alpha draft");
  finishMessage();
  await page.getByText("Delivery outcome unknown", { exact: true }).waitFor();
  assert.equal(await page.locator(".uncertain").count(), 0);
  assert.equal(await page.locator(".composer textarea").inputValue(), "Alpha draft");
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  await page.locator(".uncertain").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Next beta draft");
  const sendsBeforeReload = messages.length;
  await page.reload();
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  await page.locator(".uncertain").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Next beta draft");
  assert.equal(messages.length, sendsBeforeReload, "reload never replays an uncertain send");
  await page.locator("button.session", { hasText: "alpha conversation" }).click();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Alpha draft");
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  confirmDelivery = true;
  await page.getByRole("button", { name: "Check delivery", exact: true }).click();
  await page.locator(".uncertain").waitFor({ state: "detached" });
  assert.equal(messages.length, sendsBeforeReload, "history confirmation never sends a message");
  assert.equal(await page.locator(".composer textarea").inputValue(), "", "confirmed recovered draft is cleared");
  await page.locator(".composer textarea").fill("");
  assert.equal(messages[0].host, "beta");
  assert.deepEqual(messages[0].attachmentIds, [uploads[0].id]);
  assert.equal(uploads[0].text, "ATTACHMENT_CONTENT");
  assert.equal(await page.locator(".attachment-item").count(), 0);
  assert.equal(messages[0].behavior, "send");
  // Composer: a pasted screenshot becomes an attachment; model controls switch the agent.
  await page.locator(".composer textarea").evaluate((el) => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([png], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.locator(".attachment-item[data-state=ready]").waitFor();
  assert.match(uploads.at(-1).name, /^pasted-\d{8}-\d{6}-\w+\.png$/);
  await page.getByRole("button", { name: "Remove attachment" }).click();
  assert.equal(await page.locator(".attachment-item").count(), 0);
  await expect(page.getByRole("button", { name: "Model", exact: true })).toHaveText("GPT-5");
  await page.getByRole("img", { name: /Context window: 250k of 1M/ }).waitFor();
  await page.getByLabel("Thinking").selectOption("low");
  await page.waitForFunction(() => document.querySelector(".chip[title^='Thinking']")?.textContent?.includes("Low"));
  assert.deepEqual(configChanges, [{ thinkingOptionId: "low", expectedProvider: "codex" }]);
  await page.getByRole("button", { name: "Allow / submit" }).click();
  await page.getByRole("alert").filter({ hasText: "Answer Strategy" }).waitFor();
  assert.equal(permissions.length, 0, "incomplete question forms are not submitted");
  await page.getByRole("radio", { name: "Incremental" }).check();
  await page.getByRole("checkbox", { name: "Unit tests" }).check();
  await page.getByRole("checkbox", { name: "Browser tests" }).check();
  await page.getByLabel("Notes: Your answer").fill("Keep changes small");
  await page.getByRole("button", { name: "Allow / submit" }).click();
  // The approval disappears through a resumed directory stream delivering the change.
  await page.waitForFunction(() => !document.querySelector(".permission"), null, { timeout: 15000 });
  assert.equal(permissions[0].host, "beta");
  assert.deepEqual(permissions[0].updatedInput, { answers: { Strategy: "Incremental", Checks: "Unit tests, Browser tests", Notes: "Keep changes small" } });
  assert.ok(resumes.length > 0 && resumes.every((since) => since === "1" || since === "2"));
  // New session from the litepaseo project's "+": opens a normal draft conversation view
  // (no modal dialog). Leaving without sending creates nothing; sending starts the session.
  await page.locator(".group-row", { hasText: "litepaseo" }).hover();
  hostConfig.agentProfiles = [{ id: "default-review", name: "Default review", provider: "codex", systemPrompt: "Review carefully" }];
  await page.getByRole("button", { name: "New session in litepaseo" }).click();
  const draft = page.locator("section.new-session");
  await draft.waitFor();
  assert.equal(await page.getByRole("dialog", { name: "New session" }).count(), 0, "new session is a conversation view, not a modal");
  await draft.getByLabel("First message").fill("Changed my mind");
  await draft.getByRole("button", { name: "Close new session" }).click();
  await draft.waitFor({ state: "detached" });
  assert.equal(creations.length, 0, "closing without sending does not create a workspace");

  await page.locator(".group-row", { hasText: "litepaseo" }).hover();
  await page.getByRole("button", { name: "New session in litepaseo" }).click();
  await draft.waitFor();
  await draft.getByLabel("Apply agent profile").selectOption("default-review");
  const draftModel = draft.getByRole("button", { name: "Model", exact: true });
  await expect(draftModel).toHaveText("GPT-5 Codex");
  await draftModel.click();
  const chooser = page.getByRole("dialog", { name: "Choose model" });
  await chooser.getByRole("button", { name: "Pi", exact: true }).click();
  await chooser.getByRole("option", { name: /Pi other/ }).click();
  await expect(draftModel).toHaveText("Pi other");
  await draftModel.press("Enter");
  await expect(chooser.getByRole("option", { selected: true })).toContainText("Pi other");
  await chooser.getByLabel("Search models").fill("gpt-5-codex");
  await chooser.getByLabel("Search models").press("Enter");
  await expect(draftModel).toHaveText("GPT-5 Codex");
  assert.equal(creations.length, 0);
  await expect(draft.getByLabel("Thinking")).toHaveValue("high");
  assert.equal(await draft.getByLabel("Project").inputValue(), "/code/litepaseo");
  await draft.locator("summary", { hasText: "Tool policy" }).click();
  await draft.getByLabel("Preapprove without asking", { exact: false }).fill("Read\nmcp:docs:search");
  await draft.getByLabel("Deny other permission requests", { exact: false }).check();
  await draft.getByLabel("First message").fill("Add a new session dialog");
  failCreation = true;
  await draft.getByRole("button", { name: "Start session" }).click();
  await draft.getByText("Creation rejected for retry test").waitFor();
  await draft.getByRole("button", { name: "Clear system prompt" }).click();
  await draft.getByText("Creation rejected for retry test").waitFor({ state: "detached" });
  await draft.getByRole("button", { name: "Start session" }).click();
  // First prompt appears optimistically right away, before the directory snapshot delivers the new agent.
  await page.locator(".row-user.row-optimistic .bubble", { hasText: "Add a new session dialog" }).waitFor({ timeout: 5000 });
  await resync();
  await page.getByRole("heading", { name: "Brand new session" }).waitFor({ timeout: 15000 });
  hostConfig.agentProfiles = [];
  assert.equal(creations.length, 1);
  assert.equal(failedCreation.systemPrompt, "Review carefully");
  assert.notEqual(creations[0].idempotencyKey, failedCreation.idempotencyKey, "editing only systemPrompt resets retry identity");
  assert.deepEqual(
    {
      ...creations[0],
      idempotencyKey: typeof creations[0].idempotencyKey,
      clientMessageId: typeof creations[0].clientMessageId,
    },
    {
      host: "alpha",
      idempotencyKey: "string",
      clientMessageId: "string",
      cwd: "/code/litepaseo",
      provider: "codex",
      model: "gpt-5-codex",
      thinkingOptionId: "high",
      prompt: "Add a new session dialog",
      toolPolicy: { preapproved: [{ kind: "tool", name: "Read" }, { kind: "mcp", server: "docs", tool: "search" }], unmatched: "deny" },
    },
  );
  assert.equal(await draft.count(), 0, "the draft view closes after creation");

  threadActions.length = 0; // Earlier conversation switching also marked alpha as read.
  // Thread actions from the row menu (right click on desktop): pin, rename, unread, archive.
  const betaRow = page.locator("button.session", { hasText: "beta conversation" });
  // The menu is keyboard driven: first item focused, arrows wrap, Home/End, Escape closes.
  await betaRow.click({ button: "right" });
  const focusedText = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Rename…");
  await page.keyboard.press("End");
  assert.equal(await focusedText(), "Archive…");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focusedText(), "Rename…");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focusedText(), "Archive…");
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  await betaRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin to top" }).click();
  await betaRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename thread" });
  await renameDialog.getByLabel("Name").fill("Beta, renamed");
  await renameDialog.getByRole("button", { name: "Save" }).click();
  await renameDialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Actions for alpha conversation" }).click();
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await betaRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Archive", exact: true }).click();
  for (let i = 0; i < 30 && threadActions.length < 4; i++) await page.waitForTimeout(100);
  assert.deepEqual(threadActions, [
    { host: "beta", action: "pin", pinned: true },
    { host: "beta", action: "title", title: "Beta, renamed" },
    { host: "alpha", action: "read" },
    { host: "beta", action: "archive" },
  ]);

  // A thread with two agents shows tabs to switch between them, rename, and close after confirming.
  await betaRow.click();
  await page.getByRole("navigation", { name: "Tabs" }).waitFor();
  await page.getByRole("button", { name: "beta helper", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".agent-tabs .chosen")?.textContent?.includes("beta helper"));
  await page.getByRole("button", { name: "Rename beta helper" }).click();
  const renameSessionDialog = page.getByRole("dialog", { name: "Rename session" });
  await renameSessionDialog.getByRole("textbox", { name: "Name" }).fill("Beta helper, renamed");
  await renameSessionDialog.getByRole("button", { name: "Save" }).click();
  await renameSessionDialog.waitFor({ state: "detached" });
  assert.deepEqual(renamedAgents, [{ host: "beta", agentId: "helper", title: "Beta helper, renamed" }]);
  await page.getByRole("button", { name: "beta helper", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename session…" }).click();
  await renameSessionDialog.getByRole("button", { name: "Cancel" }).click();
  await renameSessionDialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Rename session…" }).click();
  await renameSessionDialog.getByRole("button", { name: "Cancel" }).click();
  await renameSessionDialog.waitFor({ state: "detached" });
  const autoTitleItem = page.getByRole("menuitem", { name: "Auto title session" });
  await page.getByRole("button", { name: "beta helper", exact: true }).click({ button: "right" });
  await autoTitleItem.click();
  await dismissTitle("helper");
  previousTitle = "x".repeat(201);
  await page.getByRole("button", { name: "Thread actions" }).click();
  await autoTitleItem.click();
  await expect(titleToast).toBeVisible();
  await expect(titleToast.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await dismissTitle("helper");
  previousTitle = "Board runner";
  assert.equal(generated.length, 2);
  generated.length = 0;
  await page.getByRole("button", { name: "All 2 sessions" }).click();
  const sessionsPicker = page.getByRole("dialog", { name: "Workspace sessions" });
  await sessionsPicker.getByRole("option", { name: "beta conversation" }).click();
  await sessionsPicker.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector(".agent-tabs .chosen")?.textContent?.includes("beta conversation"));
  await page.getByRole("button", { name: "Close beta helper" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(archivedAgents.length, 0, "cancelling keeps the agent tab");
  await page.getByRole("button", { name: "Close beta helper" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Close session", exact: true }).click();
  for (let i = 0; i < 30 && archivedAgents.length < 1; i++) await page.waitForTimeout(100);
  assert.deepEqual(archivedAgents, [{ host: "beta", agentId: "helper" }]);
  await resync();
  await page.waitForFunction(() => !document.querySelector(".agent-tabs"));

  // Plugin rows: turn speed, and a next-input suggestion predicted on demand and taken with Tab.
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  await page.getByText("87.2 tok/s · 12.3k tokens · 41.2s · 6 requests").waitFor();
  await page.getByText("Now add tests for the board").waitFor();
  assert.deepEqual(predictions.at(-1), { host: "beta", token: "tok-beta" });
  await page.locator(".composer textarea").focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(".composer textarea").inputValue(), "Now add tests for the board");
  await page.locator(".composer textarea").fill("");

  // Opening an unread conversation marks it read.
  await page.locator("button.session", { hasText: "alpha conversation" }).click();
  await page.waitForFunction(() => true);
  for (let i = 0; i < 50 && !reads.includes("alpha"); i++) await page.waitForTimeout(100);
  assert.ok(reads.includes("alpha"), "viewing an unread session clears its unread state");

  // Switching back to a recently opened conversation shows the same rendered rows at once,
  // instead of rendering them again; out of view it is inert (no stream reconnects).
  await page.getByText("Hello from alpha").waitFor();
  await page.evaluate(() => { document.querySelector(".timeline [data-seq-start=\"1\"]").dataset.cachedMark = "kept"; });
  await page.locator("button.session", { hasText: "beta conversation" }).click();
  await page.getByText("Hello from beta").waitFor();
  assert.ok(latestOpens.includes("alpha"), "a conversation opens through the plain request");
  const alphaLatest = latestOpens.length;
  const alphaOpens = timelineOpens.filter((h) => h === "alpha").length;
  await page.waitForTimeout(2500); // the open conversation reconnects in this window; alpha must not
  assert.equal(timelineOpens.filter((h) => h === "alpha").length, alphaOpens, "a conversation out of view keeps no stream");
  assert.equal(await page.locator(".timeline [data-cached-mark]").count(), 0, "only the open conversation is in the page");
  await page.locator("button.session", { hasText: "alpha conversation" }).click();
  assert.equal(await page.locator(".timeline [data-seq-start=\"1\"]").getAttribute("data-cached-mark"), "kept", "the cached rows come back as they were");
  await page.getByText("Hello from alpha").waitFor();
  for (let i = 0; i < 50 && timelineOpens.filter((h) => h === "alpha").length === alphaOpens; i++) await page.waitForTimeout(50);
  assert.ok(timelineOpens.filter((h) => h === "alpha").length > alphaOpens, "back in view, it reconnects");
  assert.equal(await page.locator(".timeline [data-seq-start=\"1\"]").getAttribute("data-cached-mark"), "kept", "an unchanged reset keeps the rendered rows");
  assert.equal(latestOpens.length, alphaLatest, "a cached conversation is not fetched again");

  // Visits are independent of host activity. Alt release commits, Escape cancels.
  await page.keyboard.down("Alt");
  await page.keyboard.press("Backquote");
  await expect(page.getByRole("listbox", { name: "Recent sessions" }).getByRole("option", { selected: true })).toContainText("beta conversation");
  await page.keyboard.press("Escape");
  await page.keyboard.up("Alt");
  await expect(page.getByText("Hello from alpha")).toBeVisible();
  await page.keyboard.press("Alt+Backquote");
  await page.getByText("Hello from beta").waitFor();
  await page.keyboard.press("Alt+Backquote");
  await page.getByText("Hello from alpha").waitFor();
  await page.route("**/agents/*/result-preview", route => route.fulfill({ json: { reply: "Finished preview text" } }));
  // Clicking a row dismisses its card. Re-enter from outside even if the pointer stayed there during MRU switches.
  await page.mouse.move(1, 1);
  await page.locator("button.session", { hasText: "alpha conversation" }).hover();
  await expect(page.getByRole("group", { name: "Session preview" })).toContainText("Finished preview text");
  await page.mouse.move(1, 1);
  await page.route("**/archived-agents?q=*", route => route.fulfill({ json: [{
    hostId: "alpha", workspaceId: "w-alpha", id: "archived", name: "Archived research", project: "litepaseo", resumable: true,
  }] }));
  await page.keyboard.press("Control+k");
  const center = page.getByRole("dialog", { name: "Command center" });
  const commandInput = center.getByLabel("Command center search");
  await center.getByRole("tab", { name: "Sessions" }).click();
  const leaked = [];
  page.on("request", request => { if (request.url().includes("privateUnsubmitted")) leaked.push(request.url()); });
  await center.getByRole("tab", { name: "Messages" }).click();
  await commandInput.fill("privateUnsubmitted");
  await commandInput.press("Shift+Tab");
  await expect(commandInput).toHaveValue("");
  await commandInput.fill("beta conversation");
  await expect(center.getByRole("option", { name: /beta conversation/ }).first()).toBeVisible();
  await commandInput.fill("research");
  await expect(center.getByRole("option", { name: /Archived research/ })).toContainText("reopen");
  assert.deepEqual(leaked, []);
  await page.route("**/api/hosts/alpha/archived-agents?paged=1*", route => route.fulfill({ json: {
    items: [{
      hostId: "alpha", workspaceId: "w-alpha", id: "archived", name: "Archived research", project: "litepaseo", provider: "codex", archivedAt: "2026-12-01T00:00:00Z", resumable: true,
    }],
    nextCursor: null,
  } }));
  await page.route("**/api/hosts/alpha/agents/archived/search?*", route => route.fulfill({ json: {
    epoch: "arch-e", locations: [{ seq: 9, role: "assistant" }], nextCursor: null,
  } }));
  await center.getByRole("tab", { name: "Messages" }).click();
  await center.getByRole("radio", { name: "Archived" }).click();
  await commandInput.fill("archivedMatch");
  await center.getByRole("option", { name: "Search all archived sessions" }).click();
  await expect(center.getByRole("option", { name: /Archived research/ })).toContainText("reply #9 · reopen");
  await center.getByRole("tab", { name: "Actions" }).click();
  await commandInput.fill("theme");
  await commandInput.press("Enter");
  await expect(center.getByRole("option", { name: "Dark" })).toBeVisible();
  await commandInput.press("Backspace");
  await expect(commandInput).toHaveValue("theme");
  await commandInput.fill("Switch model");
  await commandInput.press("Enter");
  await expect(center.getByLabel("Search models")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(commandInput).toHaveValue("Switch model");
  await page.keyboard.press("Escape");
  await expect(center).toBeHidden();

  // Host settings: devices are loaded on demand, never on settings mount.
  let deviceReads = 0;
  await page.route("**/api/hosts/alpha/clients", route => {
    deviceReads++;
    return route.fulfill({ json: { sessions: [{ sessionId: "device", name: "Test browser", isCurrentSession: true, platform: "web", appVersion: "1", transport: "relay", permissions: ["daemon.read"], connectedAt: "2026-01-01", socketCount: 1 }] } });
  });
  // Host settings: real form, explicit host scope, sparse patches and profile creation.
  await page.getByRole('button', {name:/Hosts, /}).click();
  await page.locator('.card-row', {hasText:'Alpha'}).getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('heading',{name:'Alpha',exact:true}).waitFor();
  await expect(page.getByLabel("Require protected relay sessions", { exact: true })).toBeChecked();
  await page.getByLabel("Require protected relay sessions", { exact: true }).uncheck();
  await page.getByLabel("Require protected relay sessions", { exact: true }).check();
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
  await page.locator(".hs-nav").getByRole("button", { name: "Tailscale", exact: true }).click();
  await expect(page.locator("#hs-tailscale")).toBeInViewport();
  await page.locator(".hs-nav").getByRole("button", { name: "Connected devices", exact: true }).click();
  await expect(page.locator("#hs-devices")).toBeInViewport();
  await expect(page.getByText("Offer enabled Paseo tools to agents on this host.")).toBeVisible();
  await page.getByRole("button", { name: "Devices", exact: true }).waitFor();
  assert.equal(deviceReads, 0);
  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await page.getByText("Test browser").waitFor();
  await page.getByText("This client", { exact: true }).waitFor();
  assert.equal(deviceReads, 1);
  await page.locator("section.card", { hasText: "Connected devices" }).getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => deviceReads).toBe(2);
  // Every provider is listed, with how old its model list is; refreshing finds the new model.
  await page.getByText('1 model · updated 3 days ago').waitFor();
  await page.getByText('Not installed on this host').or(page.getByText('Disabled',{exact:true})).first().waitFor();
  await page.locator('.hs-head').getByRole('button',{name:'Refresh models'}).click();
  await page.getByText('Found 1 new model.').waitFor();
  assert.deepEqual(providerRefreshes.at(-1), {});
  await page.getByRole('button',{name:'Configure Codex'}).click();
  await page.locator('.hs-models').getByText('GPT-6.2-Sol').waitFor();
  await page.getByRole('button',{name:'Refresh Codex models'}).click();
  await page.getByText('Model list is up to date').waitFor();
  assert.deepEqual(providerRefreshes.at(-1), { providers: ['codex'] });
  // Opening a provider is not an edit.
  assert.equal(await page.getByText('Unsaved changes').count(), 0);
  await page.getByLabel('Additional system instructions').fill('New host instructions');
  await page.getByRole('button',{name:'Add agent profile',exact:true}).click();
  await page.getByText('Agent profile 1 needs a name.').waitFor();
  assert.equal(await page.getByRole('button',{name:'Save changes',exact:true}).isDisabled(), true);
  await page.locator('.host-settings').getByLabel('Name',{exact:true}).fill('Review');
  await page.locator('.hs-item-body').getByLabel('Model',{exact:true}).selectOption('gpt-6.2-sol');
  await page.locator('.hs-item-body').getByLabel('Thinking',{exact:true}).selectOption('high');
  // A new terminal profile's arguments accept newlines while typing.
  await page.getByRole('button',{name:'Add terminal profile',exact:true}).click();
  await page.locator('.hs-item-body').last().getByLabel('Name',{exact:true}).fill('Login shell');
  await page.getByPlaceholder('/bin/bash').fill('/bin/bash');
  const args = page.locator('.hs-item-body').last().getByLabel(/Arguments/);
  await args.click();
  await page.keyboard.type('-l');
  await page.keyboard.press('Enter');
  await page.keyboard.type('-i');
  assert.equal(await args.inputValue(), '-l\n-i');
  await page.getByRole('button',{name:'Save changes',exact:true}).click();
  await page.getByText('Saved. New agents',{exact:false}).waitFor();
  assert.equal(hostSettingsWrites.at(-1).patch.appendSystemPrompt,'New host instructions');
  assert.equal(hostSettingsWrites.at(-1).patch.agentProfiles[0].name,'Review');
  assert.equal(hostSettingsWrites.at(-1).patch.agentProfiles[0].model,'gpt-6.2-sol');
  assert.equal(hostSettingsWrites.at(-1).patch.agentProfiles[0].thinkingOptionId,'high');
  assert.equal(hostSettingsWrites.at(-1).patch.agentProfiles[0].modeId,undefined);
  assert.deepEqual(hostSettingsWrites.at(-1).patch.terminalProfiles[0].args,['-l','-i']);
  assert.equal(hostSettingsWrites.at(-1).patch.mcp,undefined);
  assert.equal(hostSettingsWrites.at(-1).patch.providers,undefined);
  assert.equal(await page.getByRole('button',{name:'Update & restart…'}).count(),0);
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:844});
    const overflow = await page.locator('.host-settings').evaluate(el => el.scrollWidth > el.clientWidth + 1);
    assert.equal(overflow,false,`host settings fit ${width}px`);
    assert.equal(await page.getByLabel('Additional system instructions').evaluate(el => getComputedStyle(el).fontSize),'16px');
  }
  await page.screenshot({path:'/tmp/litepaseo-0.6.0-host-settings-mobile.png',fullPage:true});
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole('button',{name:'Back to hosts'}).click();

  // Usage across hosts in the sidebar.
  await page.getByRole("button", { name: /Codex/ }).click();
  await page.getByText("Usage left").waitFor();
  await page.getByText("8% left").waitFor();
  await page.getByRole("button", { name: "Close" }).last().click();

  // Kanban: live agent lanes by default. Opening the board doesn't load any histories.
  const archiveGets = [];
  page.on("request", req => { if (req.url().includes("/archived-agents?")) archiveGets.push(req.url()); });
  const streamCountBeforeBoard = timelineOpens.length, latestCountBeforeBoard = latestOpens.length;
  const kanban = page.getByRole("tab", { name: "Board", exact: true });
  await kanban.click();
  await page.locator(".lane-review .task-card", { hasText: "alpha conversation" }).waitFor();
  assert.equal(await page.locator(".lane-needs_input .task-card").count(), 0);
  assert.equal(latestOpens.length, latestCountBeforeBoard);
  assert.equal(timelineOpens.length, streamCountBeforeBoard);

  await expect(kanban).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("e");
  await expect(page.locator(".lane-needs_input")).toHaveClass(/folded/);
  await page.keyboard.press("e");
  await page.getByLabel("Collapse Running").click();
  await expect(page.locator(".lane-running .task-card")).toHaveCount(0);
  await page.getByLabel("Expand Running").click();

  // Track the board's 1-second clock independently of the app's longer periodic work.
  await page.evaluate(() => {
    const start = window.setInterval, stop = window.clearInterval;
    window.boardClocks = new Set();
    window.setInterval = (fn, delay, ...args) => {
      const id = start(fn, delay, ...args);
      if (delay === 1000) window.boardClocks.add(id);
      return id;
    };
    window.clearInterval = (id) => { window.boardClocks.delete(id); stop(id); };
  });
  const activeClocks = () => page.evaluate(() => window.boardClocks.size);
  assert.equal(await activeClocks(), 0);
  const boardAgent = (host, id, title, patch, pending = []) => ({
    ...summary(host, pending), key: `${host}:board-${id}`, id: `board-${id}`, title,
    activityAt: Date.now(), unread: false, ...patch,
  });
  boardFixtures = [
    boardAgent("alpha", "allow", "Board allow", {}, [{ id: "p/allow", kind: "tool", name: "Bash", title: "Run unit tests" }]),
    boardAgent("beta", "deny", "Board deny", { provider: "claude" }, [{ id: "p-deny", kind: "tool", name: "Write", title: "Write notes" }]),
    boardAgent("beta", "question", "Board question", {}, [{ id: "p-question", kind: "question", name: "request_user_input", title: "Choose an option", input: {
      questions: [{ header: "Scope", question: "Choose scope", options: [{ label: "Small" }, { label: "Large" }] }],
    } }]),
    boardAgent("alpha", "run", "Board runner", { state: "running", status: "running", turnStartedAt: Date.now() - 84_000, parentAgentId: "shared-id", contextUsed: 950_000, sessionMetrics: [{ label: "Input", value: "300" }, { label: "Cached", value: "100" }, { label: "Output", value: "50" }] }),
    boardAgent("alpha", "waiting", "Waiting on build", { state: "waiting", waitingOn: 2, activityAt: 2 }),
    boardAgent("alpha", "settled", "Board settled child", { unread: true, state: "done", parentAgentId: "shared-id", activityAt: 1 }),
  ];
  const previewRequests = [];
  let holdPreview = false;
  let releasePreview;
  await page.route("**/api/hosts/*/agents/board-*/timeline/latest", async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[5];
    previewRequests.push(id);
    assert.equal(route.request().method(), "GET");
    if (id === "board-settled" && holdPreview) await new Promise(resolve => { releasePreview = resolve; });
    await route.fulfill({ json: {
      type: "reset", epoch: id, hasOlder: id === "board-run", startCursor: { epoch: id, seq: 4 },
      rows: [{ seqStart: 4, timestamp: "invalid", item: { type: "user_message", text: "Please check the board" } },
        { seqStart: 5, timestamp: "2026-12-01T10:01:00Z", item: { type: "assistant_message", text: "Earlier answer", imageUrls: ["/api/board-attachment"] } },
        { seqStart: 6, item: { type: "assistant_message", text: "**Preview ready**\n\n" + "Long reply. ".repeat(60) } }],
    } }).catch(error => { if (id !== "board-settled") throw error; });
  });
  await resync();
  const boardUI = page.locator(".board-view");
  const boardCard = (title) => boardUI.getByRole("article", { name: title, exact: true });
  const runner = boardCard("Board runner"), alphaBoardCard = boardCard("alpha conversation");
  await runner.waitFor();
  await expect(page.getByRole("tab", { name: "Projects" }).locator(".needs_input")).toHaveText("3");
  await expect(kanban).toHaveAccessibleDescription(/Needs you 3, running 2/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  await runner.locator(".board-model").click();
  await expect.poll(copied).toBe("gpt-5");
  await runner.focus();
  await page.keyboard.press("c");
  await expect.poll(copied).toBe("Board runner");
  await page.keyboard.press("i");
  await expect.poll(copied).toBe("board-run");
  for (const mod of ["Control", "Meta"]) {
    await page.keyboard.press(mod + "+]");
    await expect(page.locator(".board-detail")).toHaveCount(0);
  }
  await runner.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Only this project" }).click();
  await expect(boardCard("Board deny")).toHaveCount(0);
  await boardUI.getByText("Clear filters").click();
  const trigger = runner.getByRole("button", { name: "Actions for Board runner" });
  const boardMenu = page.getByRole("menu", { name: "Agent actions" });
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("/");
  await page.keyboard.press("n");
  await expect(boardMenu.getByRole("menuitem").first()).toBeFocused();
  await trigger.click();
  await expect(boardMenu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await boardMenu.getByRole("menuitem", { name: "Copy title", exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await boardUI.evaluate(el => el.dispatchEvent(new Event("scroll")));
  await expect(boardMenu).toHaveCount(0);
  await trigger.click();
  for (const viaMenu of [true, false]) {
    if (viaMenu) await boardMenu.getByRole("menuitem", { name: /Auto title/ }).click();
    else {
      await runner.focus();
      await page.keyboard.press("t");
    }
    const before = renamedAgents.length;
    await expect.poll(() => generated.length).toBe(viaMenu ? 1 : 2);
    await page.locator(".undo-toast", { hasText: "Verify build" }).getByText("Undo").click();
    await expect.poll(() => renamedAgents.length).toBe(before + 1);
    await expect(runner.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
    assert.equal(renamedAgents.at(-1).title, "Board runner");
    assert.ok(generated.at(-1).endsWith("/" + renamedAgents.at(-1).agentId + "/generate-title"));
  }
  assert.equal(generated.length, 2);
  await page.unroute("**/api/next-suggestion");
  await trigger.click();
  await page.getByRole("menuitem", { name: /Rename/ }).click();
  const boardRename = page.getByRole("dialog", { name: "Rename session" });
  await boardRename.getByLabel("Name", { exact: true }).fill("New board title");
  await boardRename.getByText("Save").focus();
  await page.keyboard.press("e");
  await expect(boardUI.locator(".folded")).toHaveCount(0);
  await boardRename.getByText("Save").click();
  await expect.poll(() => renamedAgents.at(-1)?.title).toBe("New board title");
  await boardRename.waitFor({ state: "hidden" });
  await alphaBoardCard.focus();
  await page.keyboard.press("a");
  await page.getByRole("alertdialog").getByText("Cancel").click();
  await expect(boardCard("Waiting on build").getByText("Waiting · 2")).toBeVisible();
  await expect(boardCard("Waiting on build").getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect(runner.getByRole("img", { name: "Context: 950000 / 1000000 (95%)" })).toHaveClass(/is-danger/);
  await expect(runner.getByText("Board Ready", { exact: true })).toBeVisible();
  await expect(runner.locator(".board-diff")).toHaveText("+12−3");
  await expect.poll(activeClocks).toBe(1);
  await boardUI.getByLabel("Collapse Running").click();
  await expect.poll(activeClocks).toBe(0);
  await boardUI.getByLabel("Expand Running").click();
  await expect.poll(activeClocks).toBe(1);
  const elapsed = await runner.locator(".board-elapsed").textContent();
  await expect(runner.locator(".board-elapsed")).not.toHaveText(elapsed);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.equal(await activeClocks(), 0, "no elapsed clock in a hidden tab");
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await expect.poll(activeClocks).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(boardUI.getByRole("tab", { name: "Needs you (3)" })).toHaveAttribute("aria-selected", "true");
  await expect(boardUI.locator(".lane")).toHaveCount(1);
  assert.equal(await activeClocks(), 0, "no elapsed clock for an inactive mobile lane");
  await boardUI.getByRole("tab", { name: "Running (2)" }).click();
  await expect(runner).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await boardUI.evaluate(el => el.scrollWidth > el.clientWidth + 1), false, `board fits ${width}px`);
    assert.ok(await boardUI.getByRole("tab", { name: "Running (2)" }).evaluate(el => el.getBoundingClientRect().height) >= 44);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(boardUI.locator(".lane")).toHaveCount(4);

  await page.keyboard.press("/");
  const boardSearch = boardUI.getByRole("searchbox", { name: "Search agents" });
  await expect(boardSearch).toBeFocused();
  await page.keyboard.press("]");
  await expect(boardSearch).toHaveValue("]");
  await expect(page.locator(".board-detail")).toHaveCount(0);
  await page.keyboard.press("t");
  await expect(boardSearch).toHaveValue("]t");
  await boardSearch.fill("");
  const density = boardUI.getByLabel("Density", { exact: true });
  const widthPreset = boardUI.getByLabel("Lane width", { exact: true });
  await density.selectOption("Compact");
  await expect(runner.locator(".board-diff")).toHaveCount(0);
  await widthPreset.selectOption("Wide");
  await expect(boardUI.locator(".agent-board")).toHaveAttribute("data-width", "Wide");
  await density.selectOption("Full");
  await expect(runner).toContainText("Input · 300");
  await widthPreset.selectOption("Default");
  await density.selectOption("Standard");
  await boardSearch.fill("BOARD-FEATURE");
  await expect(runner.locator("mark").first()).toHaveText("board-feature");
  await expect(runner).toBeVisible();
  await expect(boardCard("Board deny")).toHaveCount(0);
  await expect(boardUI.getByText(/\d+ hidden by filters/)).toBeVisible();
  await expect(boardUI.locator(".lane-needs_input").getByText("2 hidden", { exact: true })).toBeVisible();
  await boardUI.getByRole("button", { name: "Clear filters" }).click();
  await boardUI.getByLabel("Host", { exact: true }).selectOption("beta");
  await expect(runner).toHaveCount(0);
  await expect(boardCard("Board deny")).toBeVisible();
  await boardUI.getByRole("button", { name: "Clear filters" }).click();
  await boardUI.getByLabel("Label", { exact: true }).selectOption("Board Ready");
  await expect(runner).toBeVisible();
  await expect(boardCard("Board deny")).toHaveCount(0);
  await boardUI.getByRole("button", { name: "Clear filters" }).click();
  await boardUI.getByLabel("Provider", { exact: true }).selectOption("claude");
  await expect(boardCard("Board deny")).toBeVisible();
  await expect(runner).toHaveCount(0);
  assert.equal(await activeClocks(), 0);
  await page.keyboard.press("Escape");
  await boardUI.getByLabel("Done window").selectOption("24h");
  await expect(boardCard("Board settled child")).toHaveCount(0);
  await boardUI.getByRole("button", { name: "Clear filters" }).click();
  await boardUI.getByLabel("Nest settled subagents").check();
  await expect(boardCard("Board settled child")).toHaveCount(0);
  await expect(runner).toBeVisible();
  await alphaBoardCard.getByText("2 subagents", { exact: true }).click();
  await expect(alphaBoardCard.getByRole("button", { name: "Board settled child" })).toBeVisible();
  assert.equal(previewRequests.length, 0, "filters, nesting and expansion don't fetch previews");

  await boardCard("Board allow").getByRole("button", { name: "Allow", exact: true }).click();
  await boardCard("Board deny").getByRole("button", { name: "Deny", exact: true }).click();
  assert.deepEqual(boardReplies, [
    { host: "alpha", agentId: "board-allow", permissionId: "p/allow", behavior: "allow" },
    { host: "beta", agentId: "board-deny", permissionId: "p-deny", behavior: "deny" },
  ]);
  assert.equal(previewRequests.length, 0, "card permission actions don't open previews");
  await resync();
  await expect(boardUI.locator(".lane-needs_input .task-card")).toHaveCount(1);
  const drawer = page.locator(".board-detail");
  await boardCard("Board question").getByRole("button", { name: "Answer", exact: true }).click();
  await expect(drawer.getByRole("heading", { name: "Board question" })).toBeVisible();
  await expect(drawer.getByText("First prompt", { exact: true })).toBeVisible();
  await expect(drawer.locator(".markdown strong")).toHaveText("Preview ready");
  await drawer.getByRole("button", { name: "Show full text" }).click();
  await expect(drawer.getByRole("button", { name: "Show less" })).toBeVisible();
  await drawer.getByLabel("Small", { exact: true }).check();
  await drawer.getByRole("button", { name: "Allow / submit" }).click();
  assert.deepEqual(boardReplies.at(-1), { host: "beta", agentId: "board-question", permissionId: "p-question", behavior: "allow", updatedInput: { answers: { Scope: "Small" } } });

  // Select a nested child whose preview is still loading, then move to a different card.
  holdPreview = true;
  await alphaBoardCard.getByRole("button", { name: "Board settled child" }).click();
  await expect.poll(() => !!releasePreview).toBe(true);
  const aborted = page.waitForEvent("requestfailed", { predicate: request => request.url().includes("/board-settled/timeline/latest") });
  await runner.click();
  await aborted;
  releasePreview();
  await expect(drawer.locator(".token-breakdown i")).toHaveCount(3);
  await expect(drawer.getByRole("heading", { name: "Board runner" })).toBeVisible();
  await expect(drawer.locator(".markdown strong")).toHaveText("Preview ready");
  await page.keyboard.press("ArrowRight");
  await expect(drawer.getByRole("heading", { name: "Brand new session" })).toBeVisible();
  await page.keyboard.press("j");
  await expect(drawer.getByRole("heading", { name: "alpha conversation" })).toBeVisible();
  await page.keyboard.press("h");
  await expect(drawer.getByRole("heading", { name: "Waiting on build" })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await page.keyboard.press("k");
  await expect(drawer.getByRole("heading", { name: "Board runner" })).toBeVisible();
  assert.equal(previewRequests.filter(id => id === "board-run").length, 1, "reselecting a card in the same drawer uses the preview cache");
  // Older pages must also cancel after a cache hit.
  let releaseOlder;
  await page.route("**/board-run/timeline?*", async route => {
    await new Promise(resolve => { releaseOlder = resolve; });
    await route.abort().catch(() => {});
  }, { times: 1 });
  await drawer.getByRole("tab", { name: "Messages" }).click();
  await drawer.getByText("Load older messages").click();
  await expect.poll(() => !!releaseOlder).toBe(true);
  const olderCancelled = page.waitForEvent("requestfailed", { predicate: req => req.url().includes("/board-run/timeline?") });
  await page.keyboard.press("Escape");
  await olderCancelled;
  releaseOlder();
  await expect(drawer).toHaveCount(0);
  await runner.getByRole("button", { name: "Stop", exact: true }).click();
  const confirmStop = page.getByRole("alertdialog", { name: /Stop.*Board runner/ });
  await confirmStop.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(boardStops, []);
  await runner.getByRole("button", { name: "Stop", exact: true }).click();
  await confirmStop.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.poll(() => boardStops.length).toBe(1);

  await page.setViewportSize({ width: 320, height: 844 });
  await boardUI.getByRole("tab", { name: "Running (2)" }).click();
  await runner.click();
  const mobileDrawer = page.getByRole("dialog", { name: "Board runner" });
  await expect(mobileDrawer).toBeVisible();
  assert.equal(await mobileDrawer.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  assert.equal(await activeClocks(), 0, "a modal sheet covers the running card");
  await mobileDrawer.getByText("Next", { exact: true }).click();
  await expect(drawer.getByRole("heading", { name: "Waiting on build" })).toBeVisible();
  await expect(drawer.getByText("Last activity")).toHaveCount(0);
  await expect(drawer).toBeFocused();
  await drawer.getByText("Prev", { exact: true }).click();
  await expect(drawer).toBeFocused();
  await page.keyboard.press("i");
  await expect.poll(copied).toBe("board-run");
  await page.keyboard.press("]");
  await expect(mobileDrawer).toHaveCount(0);
  await page.keyboard.press("]");
  await expect(mobileDrawer).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(mobileDrawer).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(alphaBoardCard).toBeVisible();
  await alphaBoardCard.click();
  await expect(drawer.getByRole("heading", { name: "alpha conversation" })).toBeVisible();
  const childRead = page.waitForRequest(req => req.url().endsWith("/board-settled/read"));
  await drawer.locator(".board-children").getByText("Mark read").click();
  await childRead;
  await drawer.getByRole("heading", { name: "alpha conversation" }).click();
  assert.equal(timelineOpens.length, streamCountBeforeBoard, "board previews never open timeline streams");
  await page.keyboard.press("Enter");
  await expect(page.locator(".timeline").getByText("Hello from alpha", { exact: true })).toBeVisible();
  assert.equal(await activeClocks(), 0, "unmounting the board clears its elapsed clock");
  await kanban.click();
  await page.route("**/board-run/timeline?*", route => {
    assert.deepEqual(JSON.parse(new URL(route.request().url()).searchParams.get("cursor")), { epoch: "board-run", seq: 4 });
    return route.fulfill({ json: { epoch: "board-run", hasOlder: false, rows: [
      { seqStart: 2, item: { type: "user_message", text: "[Board source](/code/alpha/board.ts:2) [Outside](/tmp/elsewhere.ts)" } },
      { seqStart: 4, item: { type: "user_message", text: "Please check the board" } },
    ] } });
  });
  await page.route("**/fs/read?*", route => route.fulfill({ json: { size: 9, text: "one\ntwo" } }));
  await runner.focus();
  await page.keyboard.press("]");
  await expect(drawer.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await drawer.getByRole("button", { name: "Auto title" }).click();
  await dismissTitle("board-run");
  assert.equal(generated.length, 3);
  await drawer.getByRole("button", { name: "Rename" }).click();
  await boardRename.getByText("Cancel").focus();
  await page.keyboard.press("]");
  await expect(drawer).toBeVisible();
  await boardRename.getByText("Cancel").click();
  await boardSearch.focus();
  await page.keyboard.press("]");
  await expect(drawer).toBeVisible();
  await boardSearch.clear();
  await drawer.focus();
  await page.keyboard.press("]");
  await expect(drawer).toHaveCount(0);
  await page.keyboard.press("]");
  await drawer.getByRole("tab", { name: "Messages" }).click();
  const latestBeforeReset = previewRequests.length;
  await page.route("**/board-run/timeline?*", route => route.fulfill({ json: {
    epoch: "changed", hasOlder: false, rows: [],
  } }), { times: 1 });
  await drawer.getByText("Load older messages").click();
  await expect.poll(() => previewRequests.length).toBe(latestBeforeReset + 1);
  await drawer.getByText("Load older messages").click();
  await expect(drawer.locator("article")).toHaveCount(4);
  await expect(drawer.locator("article time")).toHaveCount(1);
  await expect(drawer.locator("article time")).toHaveAttribute("datetime", "2026-12-01T10:01:00Z");
  await expect(drawer.getByText(/Image — open session to view/)).toBeVisible();
  await expect(drawer.locator("article img")).toHaveCount(0);
  await drawer.getByRole("link", { name: "Outside" }).click();
  await expect.poll(copied).toBe("/tmp/elsewhere.ts");
  await drawer.getByRole("tab", { name: "Overview" }).click();
  await expect(drawer.getByText("Last sent message")).toBeVisible();
  const sourceLink = drawer.getByRole("link", { name: "Board source" });
  // Observe whether the board consumed the click, then suppress the browser's new tab in this test.
  assert.equal(await sourceLink.evaluate(link => {
    let handled;
    document.addEventListener("click", event => {
      handled = event.defaultPrevented;
      event.preventDefault();
    }, { once: true });
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    return handled;
  }), false);
  await sourceLink.click();
  await expect(page.locator(".file-tab", { hasText: "board.ts" })).toBeVisible();
  await expect(page.locator(".line-mark")).toBeVisible();
  await kanban.click();
  assert.deepEqual(archiveGets, []);
  const archiveToggle = boardUI.getByLabel("Show archived");
  const archivePattern = "**/api/hosts/alpha/archived-agents?paged=1";
  await page.route(archivePattern, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await archiveToggle.check();
  await expect(boardUI.getByRole("alert")).toContainText("Could not load");
  await boardUI.getByLabel("Collapse Archived").click();
  await archiveToggle.uncheck();
  await expect(boardUI.locator(".agent-board")).toHaveCSS("display", "grid");
  let releaseArchive;
  await page.route(archivePattern, async route => {
    await new Promise(resolve => { releaseArchive = resolve; });
    await route.abort().catch(() => {});
  }, { times: 1 });
  await archiveToggle.check();
  await boardUI.getByLabel("Expand Archived").click();
  await expect.poll(() => !!releaseArchive).toBe(true);
  const archiveAborted = page.waitForEvent("requestfailed", { predicate: req => req.url().includes("/archived-agents?") });
  await archiveToggle.uncheck();
  await archiveAborted;
  releaseArchive();
  assert.equal(archiveGets.length, 2);
  assert.ok(archiveGets.every(url => url.includes("/alpha/")), "unsupported beta never receives an archive request");
  archiveGets.length = 0;
  // This host has another page. Neither cursor navigation nor retries run in the background.
  await page.route("**/api/hosts/alpha/archived-agents?paged=1", route =>
    route.fulfill({ json: { items: [], nextCursor: "more" } }), { times: 1 });
  await boardUI.getByLabel("Show archived").check();
  await boardUI.getByRole("button", { name: "Load more", exact: true }).click();
  const oldCard = boardCard("Archived research");
  await oldCard.focus();
  await page.keyboard.press("t");
  await expect(page.locator(".undo-toast")).toHaveCount(0);
  await expect(oldCard).toBeVisible();
  assert.equal(new URL(archiveGets.at(-1)).searchParams.get("cursor"), "more");
  assert.equal(archiveGets.length, 2);
  await page.route("**/workspaces/w-alpha/archived-agents/archived/restore", route =>
    route.fulfill({ json: { key: "alpha:shared-id" } }));
  await page.setViewportSize({ width: 320, height: 844 });
  const laneTabs = boardUI.getByRole("tablist", { name: "Agent lanes" });
  await expect(laneTabs.getByRole("tab")).toHaveCount(5);
  await laneTabs.getByRole("tab", { name: "Archived (1)" }).click();
  await expect(oldCard).toBeVisible();
  assert.ok(await laneTabs.evaluate(el => el.scrollWidth > el.clientWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(generated.length, 3);
  await oldCard.getByText("Reopen").click();
  await expect(boardUI).toHaveCount(0);
  await kanban.click();
  await expect(boardUI.getByLabel("Show archived")).not.toBeChecked();
  assert.equal(archiveGets.length, 2);
  await page.getByRole("radio", { name: "Plan", exact: true }).click();
  await expect(page.locator(".column-head h3")).toHaveText(["Backlog", "Todo", "Doing", "Done"]);
  assert.equal(await page.locator(".column").evaluateAll(columns => new Set(columns.map(c => c.offsetTop)).size), 1);
  await page.getByPlaceholder("New task").fill("Validate two hosts");
  await page.getByLabel("New task column").selectOption("Backlog");
  await page.getByLabel("New task tags").fill("Host, host, QA");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByText("Validate two hosts", { exact: true }).waitFor();
  // A new task is not linked to whichever conversation happened to be open.
  const task = page.locator(".kanban-card", { hasText: "Validate two hosts" });
  await expect(task.getByLabel("Column")).toHaveValue("Backlog");
  await expect(task.locator(".plan-tag")).toHaveText(["Host", "QA"]);
  assert.equal(await task.locator(".card-link").count(), 0, "no implicit conversation link");
  await task.getByLabel("Link to conversation").selectOption({ label: "beta conversation (Beta)" });
  await task.locator(".card-link", { hasText: "beta conversation" }).waitFor();
  await task.getByRole("button", { name: "Unlink conversation" }).click();
  await task.getByLabel("Link to conversation").waitFor();
  // The task opens for editing: title, Markdown description, comments.
  await task.getByRole("button", { name: "Open task Validate two hosts" }).click();
  const firstDialog = page.getByRole("dialog", { name: "Task: Validate two hosts" });
  await firstDialog.getByLabel("New tag").fill("Release");
  await firstDialog.getByLabel("New tag").press("Enter");
  await expect(firstDialog.getByRole("button", { name: "Release" })).toHaveAttribute("aria-pressed", "true");
  await firstDialog.getByRole("button", { name: "QA", exact: true }).click();
  await expect(task.locator(".plan-tag")).toHaveText(["Host", "Release"]);
  await firstDialog.getByLabel("Title").fill("Validate both hosts");
  await firstDialog.getByLabel("Title").press("Enter");
  await page.getByRole("dialog", { name: "Task: Validate both hosts" }).waitFor();
  const taskDialog = page.getByRole("dialog", { name: "Task: Validate both hosts" });
  await taskDialog.getByRole("button", { name: "Add a description…" }).click();
  await taskDialog.getByLabel("Description").fill("Check **alpha** and beta\n\n- [ ] reconnect");
  await taskDialog.getByRole("button", { name: "Save", exact: true }).click();
  await taskDialog.locator(".task-description strong", { hasText: "alpha" }).waitFor();
  await taskDialog.getByLabel("New comment").fill("First note");
  await taskDialog.getByRole("button", { name: "Comment", exact: true }).click();
  await taskDialog.locator(".task-comment", { hasText: "First note" }).waitFor();
  await taskDialog.getByLabel("New comment").fill("Second `note`");
  await taskDialog.getByLabel("New comment").press("Control+Enter");
  await taskDialog.locator(".task-comment code", { hasText: "note" }).waitFor();
  await taskDialog.locator(".task-comment", { hasText: "First note" }).getByRole("button", { name: "Delete comment" }).click();
  await page.getByRole("alertdialog", { name: "Delete this comment?" }).getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".task-comment").length === 1);
  await taskDialog.getByRole("button", { name: "Close" }).click();
  await taskDialog.waitFor({ state: "detached" });
  const edited = page.locator(".kanban-card", { hasText: "Validate both hosts" });
  assert.match(await edited.locator(".kanban-excerpt").textContent(), /Check alpha and beta/);
  assert.equal((await edited.locator(".kanban-count").textContent()).trim(), "1");
  await page.locator(".card .kanban-actions select").selectOption("Doing");
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".column")]
      .find((e) => e.querySelector("h3").textContent === "Doing")
      .querySelector(".card"),
  );
  // A second browser uses the real directory SSE endpoint, both on first load and while editing.
  const livePlan = await browser.newPage({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
  livePlan.on("pageerror", e => errors.push(e.message));
  await livePlan.goto(`http://127.0.0.1:${port}`);
  await livePlan.getByRole("tab", { name: "Board", exact: true }).click();
  await expect(livePlan.locator(".kanban-card")).toContainText("Validate both hosts");
  await page.getByPlaceholder("New task").fill("Write notes");
  await page.getByLabel("New task tags").fill("Docs");
  await page.getByRole("button", { name: "Add task", exact: true }).click();
  await expect(livePlan.locator(".kanban-card")).toHaveCount(2);
  assert.ok(await livePlan.locator(".page").evaluate(el => el.scrollWidth <= el.clientWidth));
  await livePlan.getByRole("button", { name: "Back", exact: true }).click();
  await expect(livePlan.getByRole("tab", { name: "Projects" })).toHaveAttribute("aria-selected", "true");
  await livePlan.close();
  const filter = page.getByRole("group", { name: "Filter by tag" });
  await filter.getByRole("button", { name: "Docs" }).click();
  await expect(edited).toHaveCount(0);
  await filter.getByRole("button", { name: "All", exact: true }).click();
  await edited.getByRole("button", { name: "Host", exact: true }).click();
  await expect(page.locator(".kanban-card")).toHaveCount(1);
  await expect(edited).toBeVisible();
  await filter.getByRole("button", { name: "All", exact: true }).click();
  // Keyboard: "/" focuses search from anywhere outside a text field.
  await page.keyboard.press("/");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("type")), "search");
  assert.deepEqual(errors, []);

  // PWA: manifest, icons and a registered service worker.
  const manifest = await page.evaluate(async () => {
    const r = await fetch("/manifest.webmanifest");
    return { type: r.headers.get("content-type"), body: await r.json() };
  });
  assert.equal(manifest.type, "application/manifest+json");
  assert.equal(manifest.body.display, "standalone");
  for (const icon of manifest.body.icons)
    assert.equal((await page.request.get(`http://127.0.0.1:${port}${icon.src}`)).headers()["content-type"], "image/png");
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL.endsWith("/sw.js")), true);

  // Settings → authenticator: enroll with a real TOTP code, sign out, sign back in with a code.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByText("Push notifications").waitFor();
  const hostShortcut = page.locator(".card-row", { hasText: "Alpha" });
  await expect(hostShortcut).toContainText("Paseo 0.21.1");
  await hostShortcut.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("heading", { name: "Alpha", exact: true }).waitFor();
  await page.getByRole("button", { name: "Back to hosts", exact: true }).click();
  await page.getByRole("heading", { name: "Hosts", exact: true }).waitFor();
  await expect(page.locator(".card-row", { hasText: "Alpha" })).toContainText("Paseo 0.21.1");
  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByLabel('Instance name',{exact:true}).fill('Home · Build');
  await page.getByRole('button',{name:'Save instance name',exact:true}).click();
  await page.getByText('Instance name saved.',{exact:true}).waitFor();
  await expect(page).toHaveTitle(/Home · Build · LitePaseo$/);
  assert.equal(await page.locator('.instance-name').count(),0);
  const namedContext = await browser.newContext({ storageState: await page.context().storageState() });
  const namedInstance = await namedContext.newPage();
  await namedInstance.goto(`http://127.0.0.1:${port}`);
  await expect(namedInstance).toHaveTitle('Home · Build · LitePaseo');
  await page.getByLabel('Instance name',{exact:true}).fill('');
  await page.getByRole('button',{name:'Save instance name',exact:true}).click();
  await expect(namedInstance).toHaveTitle('LitePaseo'); // actual SSE updates another open tab
  await namedContext.close();
  await expect(page).toHaveTitle(/LitePaseo$/);

  // Voice input is configured once here; the key is kept server-side and only hinted at.
  await page.getByRole("button", { name: "Set up" }).first().click();
  await page.getByLabel("Base URL").fill("https://stt.example/v1");
  await page.getByLabel("API key").fill("sk-browser-test-4321");
  await page.getByLabel("Languages").fill("zh, en");
  await page.getByLabel("Vocabulary").fill("LitePaseo\nClaude Code");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("key …4321 · zh, en · 2 terms").waitFor();
  assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 1);
  await page.getByRole("button", { name: "Set up" }).click();
  await page.getByAltText("Authenticator QR code").waitFor();
  const secret = (await page.locator(".secret").textContent()).replace(/\s/g, "");
  const step = Math.floor(Date.now() / 30000);
  await page.getByLabel("Code from your app").fill(totp(secret, step));
  await page.getByRole("button", { name: "Turn on" }).last().click();
  await page.getByText("On. Sign in with your access token and a 6-digit").waitFor();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  const codeInput = page.getByLabel("Authenticator code");
  await codeInput.waitFor();
  // A notification delivered while signed out must survive the login form.
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
    data: { type: "open-session", key: "alpha:shared-id" },
  })));
  // The enrollment code is spent; the next step's code is accepted (±1 step window).
  await page.getByLabel("Server access token").fill(readFileSync(join(directory, "token"), "utf8"));
  await codeInput.fill(totp(secret, step + 1));
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.locator(".chat-title")).toHaveText("alpha conversation");
  await page.getByRole("button", { name: "Schedules" }).waitFor();
  assert.deepEqual(errors, []);

  // The real service is unconfigured after sign-in.
  await kanban.click();
  await page.getByRole("radio", { name: "Agents", exact: true }).click();
  await alphaBoardCard.focus();
  await page.keyboard.press("t");
  await alphaBoardCard.getByRole("button", { name: "Actions for alpha conversation" }).click();
  await expect(boardMenu).toBeVisible();
  await expect(boardMenu.getByText("Auto title")).toHaveCount(0);
  assert.equal(generated.length, 3);
  await page.keyboard.press("Escape");

  // An offline Bot still has durable threads and a visible worker on another host.
  const botPage = await browser.newPage({ storageState: await page.context().storageState(), viewport: { width: 1400, height: 900 } });
  botPage.on("pageerror", e => errors.push(e.message));
  const botThread = { workspaceId: "release", hostId: "coordinator", title: "Release checks", pinned: false, createdAt: 1 };
  const worker = summary("beta", [{ id: "p", name: "Approve", kind: "tool" }]);
  const dispatch = { id: "check", botWorkspaceId: "release", targetHostId: "beta", targetWorkspaceId: worker.workspaceId,
    targetAgentId: worker.id, targetProject: "infra", hostLabel: "Beta", platform: "darwin", workspaceTitle: "Build release",
    state: "needs_input", outcome: "running", connected: true, notifyOnFinish: true, callbackStatus: "none", createdAt: Date.now() };
  const ownStates = { running: "running", failed: "error", needs_input: "attention" };
  const ownThreads = Object.keys(ownStates).map(state => ({ ...botThread, workspaceId: state, title: `Bot ${state}` }));
  // Keep the mock directory live after its snapshot, like the server's SSE connection.
  await botPage.addInitScript(() => {
    localStorage.setItem("litepaseo-sidebar-width", "260");
    const request = window.fetch;
    window.fetch = async (url, options) => {
      const response = await request(url, options);
      if (!String(url).startsWith("/api/stream?")) return response;
      return new Response(response.body.pipeThrough(new TransformStream(), { preventClose: true, signal: options.signal }));
    };
  });
  let directoryGate;
  await botPage.route("**/api/stream**", async route => {
    await directoryGate;
    const plan = await (await botPage.request.get(`http://127.0.0.1:${port}/api/board`)).json();
    await route.fulfill(sse(hostsEvent, workspacesEvent, { type: "board", board: plan },
      { type: "board", board: { revision: 0, cards: [] } }, // stale event must not overwrite Plan
      { type: "bot-summary", enabled: true, counts: { running: 2, needs_input: 123, review: 1 }, dispatchedNeedsInput: 1, alerts: [] },
      { type: "snapshot", generation: "ordinary", seq: 1, agents: [worker, helper, summary("alpha", [])] }));
  });
  let botSchedule, archiveChoice, scheduleSeq = 0, stoppedSchedule = false;
  await botPage.route("**/api/next-suggestion", route => route.fulfill({ json: { configured: true, autoTitle: true, autoSuggestions: false } }));
  await botPage.route("**/api/hosts/coordinator/agents/*/commands", route => route.fulfill({ json: [{ name: "help", description: "Help" }] }));
  const forkAttachment = { type: "text", mimeType: "text/plain", text: "Captured context" };
  let forkRequest;
  await botPage.route("**/api/hosts/coordinator/agents/release/fork-context", route => route.fulfill({ json: { attachment: forkAttachment, itemCount: 12 } }));
  await botPage.route("**/api/bot/threads/release/auto-title", route => {
    assert.equal(route.request().postDataJSON().agentId, "release");
    const previousTitle = botThread.title;
    botThread.title = "Release automation";
    return route.fulfill({ json: { previousTitle, title: botThread.title } });
  });
  await botPage.route("**/api/bot/threads/release/title", route => {
    botThread.title = route.request().postDataJSON().title;
    return route.fulfill({ json: botThread });
  });
  const botRuns = [];
  await botPage.route("**/api/bot/schedules**", route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path.endsWith("/logs")) return route.fulfill({ json: botRuns });
    scheduleSeq++;
    if (path.endsWith("/run")) {
      const run = { id: `manual-${botRuns.length}`, startedAt: Date.now(), scheduledFor: null, outcome: botRuns.length ? "skipped_running" : "skipped_offline" };
      botRuns.unshift(run);
      return route.fulfill({ json: run });
    }
    if (path.endsWith("/schedules")) botSchedule = { id: "daily", ...req.postDataJSON(), status: "active", runCount: 0 };
    else if (req.method() === "PATCH") Object.assign(botSchedule, req.postDataJSON());
    else if (path.endsWith("/stop")) { stoppedSchedule = true; botSchedule.running = false; }
    else botSchedule.status = path.endsWith("/pause") ? "paused" : "active";
    return route.fulfill({ json: botSchedule });
  });
  const extraBotThreads = ["Review", "Discard", "Batch A", "Batch B", "Batch C"].map((title, i) => ({
    ...botThread, workspaceId: `extra-${i}`, title, labels: i ? [] : ["Urgent"], unread: !i,
  }));
  const botLabels = [{ name: "Urgent", color: "amber" }], botArchived = [], botMutations = [];
  const latestReply = { ...summary("coordinator", []), key: "coordinator:newest", id: "newest", workspaceId: "extra-0", activityAt: Date.now() - 300_000 };
  await botPage.route("**/api/hosts/coordinator/agents/newest/result-preview", route => route.fulfill({ json: { reply: "Latest Bot reply" } }));
  await botPage.route("**/api/bot/labels", route => route.fulfill({ json: { labels: botLabels } }));
  await botPage.route("**/api/bot/labels/*", route => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    assert.equal(route.request().method(), "DELETE");
    botLabels.splice(botLabels.findIndex(l => l.name === name), 1);
    for (const t of extraBotThreads) t.labels = t.labels.filter(l => l !== name);
    return route.fulfill({ json: {} });
  });
  await botPage.route("**/api/bot/threads/archived?*", route => route.fulfill({ json: { items: botArchived, nextOffset: null } }));
  await botPage.route("**/api/bot/threads/extra-**", route => {
    const req = route.request(), [, id, op] = new URL(req.url()).pathname.match(/threads\/(extra-\d+)(?:\/(\w+))?$/);
    const t = extraBotThreads.find(t => t.workspaceId === id), data = req.postDataJSON();
    botMutations.push([id, op ?? req.method(), data]);
    if (op === "pin" || op === "title") Object.assign(t, data);
    else if (op === "labels") {
      if (!botLabels.some(l => l.name === data.name)) botLabels.push({ name: data.name, color: data.color });
      t.labels = data.assigned ? [...t.labels, data.name] : t.labels.filter(l => l !== data.name);
    } else if (op === "read" || op === "unread") t.unread = op === "unread";
    else if (op === "archive" || req.method() === "DELETE") {
      extraBotThreads.splice(extraBotThreads.indexOf(t), 1);
      if (op === "archive") botArchived.push({ ...t, archivedAt: Date.now() });
    }
    return route.fulfill({ json: {} });
  });
  await botPage.route("**/api/bot/threads/release/archive", route => {
    archiveChoice = route.request().postDataJSON();
    return route.fulfill({ json: {} });
  });
  await botPage.route("**/api/bot/threads", route => {
    forkRequest = route.request().postDataJSON();
    extraBotThreads.push({ ...botThread, workspaceId: "from-fork", title: forkRequest.title, labels: [] });
    return route.fulfill({ json: { workspaceId: "from-fork" }, status: 201 });
  }, { times: 1 });
  let startedThread;
  await botPage.route("**/api/bot/stream**", route => route.fulfill(sse(
    { type: "schedules", generation: "schedules", seq: scheduleSeq, snapshot: botSchedule ? [botSchedule] : [] },
    { type: "state", state: { config: { enabled: true, hostId: "coordinator" }, hosts: [] } },
    { type: "threads", generation: "threads", seq: 1, snapshot: [{ ...botThread, workspaceId: "other", title: "Other thread" }, botThread, ...ownThreads, ...extraBotThreads] },
    { type: "agents", generation: "agents", seq: 0, snapshot: ["other", "release", ...Object.keys(ownStates), "extra-0", ...(forkRequest ? ["from-fork"] : []), ...(startedThread ? ["from-card"] : [])].map(id => ({
      ...summary("coordinator", []), key: `coordinator:${id}`, id, workspaceId: id, unread: id === "other", state: ownStates[id] ? id : "done",
    })).concat(latestReply) },
    { type: "dispatches", generation: "dispatches", seq: 1, snapshot: [dispatch,
      ...ownThreads.map(t => ({ ...dispatch, id: t.workspaceId, botWorkspaceId: t.workspaceId, state: "running" })),
      { ...dispatch, id: "offline", targetAgentId: "offline-agent", state: null, connected: false, targetProject: "offline worker" },
      { ...dispatch, id: "unavailable", targetAgentId: "unavailable-agent", state: "running", workspaceTitle: null, targetProject: "missing workspace" },
      { ...dispatch, id: "silent", botWorkspaceId: "other", notifyOnFinish: false, workspaceTitle: "Silent" },
      { ...dispatch, id: "detached", botWorkspaceId: "other", callbackStatus: "detached", workspaceTitle: "Detached" },
      { ...dispatch, id: "queue", targetAgentId: helper.id, botWorkspaceId: "other", state: "done", outcome: "queued" },
      { ...dispatch, id: "queue-followup", targetAgentId: helper.id, botWorkspaceId: "other", state: "done", outcome: "queued", createdAt: Date.now() + 1000 },
      { ...dispatch, id: "old", workspaceTitle: "Earlier", botWorkspaceId: "other", outcome: "completed", settledAt: Date.now() },
    ] })));
  await botPage.route("**/api/bot/dispatch-origin?*", route => route.fulfill({ json: botThread }));
  await botPage.route("**/timeline/stream*", route => route.fulfill(sse({ type: "ops", ops: [] })));
  await botPage.route("**/api/hosts/coordinator/agents/newest/timeline/stream*", route => route.fulfill(sse({ type: "ops", ops: [{ type: "reset", epoch: "e", rows: [] }] })));
  await botPage.goto(`http://127.0.0.1:${port}`);
  const modes = botPage.locator(".sidebar").getByRole("tablist", { name: "Sidebar mode" });
  const projectsMode = modes.getByRole("tab", { name: "Projects" });
  const botMode = modes.getByRole("tab", { name: "Bot" });
  const boardMode = modes.getByRole("tab", { name: "Board", exact: true });
  const botThreads = botPage.locator(".sidebar .bot-threads");
  const botToggle = botPage.getByRole("button", { name: "Dispatched, Knowledge and Schedules" });
  const botPanel = botPage.locator(".bot-panel");
  const foot = botPage.locator(".side-foot");
  await expect(projectsMode).toHaveAttribute("aria-selected", "true");
  await expect(botMode.locator(".needs_input")).toHaveText("99+");
  await expect(foot.getByLabel("Archived workspaces")).toBeVisible();
  await expect(foot.getByLabel("Import CLI session")).toBeVisible();
  assert.equal(await botPage.evaluate(() => performance.getEntriesByType("resource").some(r => /BotPage|BotThreadList|api\/bot\/stream/.test(r.name))), false);
  await expect(modes.getByRole("tab")).toHaveCount(3);
  await expect(botPage.getByRole("button", { name: "Kanban" })).toHaveCount(0);
  await projectsMode.press("ArrowRight");
  await expect(botMode).toHaveAttribute("aria-selected", "true");
  await botMode.press("ArrowRight");
  await expect(boardMode).toHaveAttribute("aria-selected", "true");
  await expect(botThreads).toBeVisible();
  await expect(botPage.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute("aria-valuenow", "260");
  await expect(modes.locator(".mode-badge")).toHaveCount(2);
  assert.ok(await modes.evaluate(el => [el, ...el.querySelectorAll("button")].every(node =>
    node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight && node.querySelectorAll(":scope > .mode-badge").length <= 1)));
  await boardMode.press("ArrowRight");
  await expect(projectsMode).toHaveAttribute("aria-selected", "true");
  await projectsMode.press("ArrowLeft");
  await expect(boardMode).toHaveAttribute("aria-selected", "true");
  await expect(botPage.locator(".side-nav")).toBeVisible();
  await boardMode.press("ArrowLeft");
  await expect(botMode).toHaveAttribute("aria-selected", "true");
  await expect(projectsMode.locator(".needs_input")).toHaveText("1");
  await expect(botThreads).toBeVisible();
  await expect(botPage.locator(".bot-page .bot-threads, .sidebar .session-list, .side-nav")).toHaveCount(0);
  await expect(foot.getByLabel("Archived workspaces")).toHaveCount(0);
  await expect(foot.getByLabel("Import CLI session")).toHaveCount(0);
  await expect(botToggle).toHaveAttribute("aria-pressed", "false");
  await expect(botPanel).toBeHidden();
  assert.ok(await botPage.locator(".bot-page > .chat").evaluate(el => el.clientWidth === el.parentElement.clientWidth));
  await expect(botPage).toHaveTitle(/^\(123\)/);
  await expect(botPage.locator(".bot-row", { hasText: "Other thread" }).locator(".status-dot.is-waiting")).toBeVisible();
  await expect(botPage.locator(".bot-row", { hasText: "Release checks" }).locator(".status-dot.is-attention")).toBeVisible();
  for (const [state, dot] of Object.entries(ownStates)) {
    const row = botPage.locator(".bot-row", { hasText: `Bot ${state}` });
    await expect(row.locator(`.status-dot.is-${dot}`)).toBeVisible();
    await expect(row.locator(".badge")).toContainText("↗ 1");
  }
  const botRows = botThreads.locator("nav .bot-row");
  const review = botRows.filter({ hasText: "Review" });
  const botSearch = botThreads.getByRole("searchbox", { name: "Search threads" });
  const botOptions = botThreads.getByRole("button", { name: "View options" });
  const botAction = async (title, name) => {
    await botThreads.getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
    await botPage.getByRole("menuitem", { name, exact: true }).click();
  };
  await expect(botRows.locator(".session-age[title]")).toHaveCount(10);
  await expect(review.locator(".session-age")).toHaveText("5m");
  await expect(review.locator(".thread-label.lc-amber")).toBeVisible();
  await review.hover();
  await expect(review.locator(".row-quick-archive")).toHaveCSS("opacity", "1");
  await expect(botPage.getByRole("group", { name: "Thread preview" })).toContainText("Latest Bot reply");
  await expect(botThreads.locator(".bot-row.chosen")).toContainText("Other thread");
  assert.deepEqual(botMutations, []);
  await botPage.keyboard.press("/");
  await expect(botSearch).toBeFocused();
  await botSearch.fill("rEView");
  await expect(botRows).toHaveCount(1);
  await botSearch.fill("urgent");
  await expect(botRows).toHaveCount(1);
  await botSearch.clear();
  await review.locator(".thread-label").click();
  await expect(botThreads.getByLabel("Active label filter")).toContainText("Urgent");
  await expect(botRows).toHaveCount(1);
  await botThreads.getByLabel("Clear label filter").click();
  await botOptions.click();
  await botThreads.getByRole("radio", { name: "Status" }).click();
  await expect(botThreads.locator(".side-label")).toHaveText(["Needs you · 2", "Failed · 1", "Running · 1", "Waiting · 1", "Unread · 1", "Done · 4"]);
  await botThreads.getByLabel("Hide done").check();
  await expect(botRows).toHaveCount(6);
  assert.equal(await botPage.evaluate(() => localStorage.getItem("litepaseo-bot-hide-done")), "true");
  await botThreads.getByLabel("Hide done").uncheck();
  await botThreads.getByRole("radio", { name: "Recent" }).click();
  await botThreads.getByRole("radio", { name: "Urgent" }).click();
  await expect(botRows).toHaveCount(1);
  await botThreads.getByLabel("Clear label filter").click();
  await review.click({ button: "right" });
  const botMenu = botPage.getByRole("menu", { name: "Actions for Review" });
  await expect(botMenu.getByRole("menuitem")).toHaveText(["Pin", "Rename…", "Auto-title", "Fork…", "Labels…", "Mark read", "Select multiple", "Archive", "Delete"]);
  await botMenu.getByRole("menuitem", { name: "Pin" }).click();
  await expect(review.locator(".pin-mark")).toBeVisible();
  await botAction("Review", "Labels…");
  const botLabelDialog = botPage.getByRole("dialog", { name: "Thread labels" });
  await expect(botLabelDialog.locator(".label-toggle.chosen")).toHaveText("Urgent");
  await expect(botLabelDialog.getByRole("radio")).toHaveCount(10);
  await botLabelDialog.getByPlaceholder("New label name…").fill("Test label");
  await botLabelDialog.getByRole("radio", { name: "emerald" }).click();
  await botLabelDialog.getByRole("button", { name: "Add" }).click();
  await expect(review.locator(".thread-label.lc-emerald")).toBeVisible();
  await botLabelDialog.locator(".label-item", { hasText: "Test label" }).getByLabel("Delete label").click();
  await expect(review.locator(".thread-label")).toHaveCount(1);
  await botLabelDialog.getByRole("button", { name: "Close" }).click();
  await botAction("Review", "Mark read");
  await expect(review).not.toHaveClass(/unread/);
  await review.getByRole("button", { name: "Review", exact: true }).click();
  await expect(review).toHaveClass(/chosen/);
  await botAction("Review", "Mark unread");
  await expect(review).toHaveClass(/unread/);
  await expect(botThreads.locator(".bot-row.chosen")).toHaveCount(0);
  await review.getByRole("button", { name: "Review", exact: true }).click();
  await expect(review).not.toHaveClass(/unread/);
  await botThreads.getByRole("button", { name: "Other thread", exact: true }).click();
  await botAction("Review", "Rename…");
  const botRename = botPage.getByRole("dialog", { name: "Rename thread" });
  await expect(botRename.getByLabel("Name")).toBeFocused();
  await botRename.getByLabel("Name").fill("Review complete");
  await botRename.getByRole("button", { name: "Save" }).click();
  await expect(review).toContainText("Review complete");
  await review.hover();
  await review.getByRole("button", { name: "Archive Review complete" }).click();
  await botPage.getByRole("alertdialog").getByRole("button", { name: "Archive" }).click();
  await expect(review).toHaveCount(0);
  await botThreads.getByRole("button", { name: "Actions for Discard" }).click();
  await expect(botPage.getByRole("menuitem", { name: "Fork…" })).toBeDisabled();
  await botPage.keyboard.press("Escape");
  await botAction("Discard", "Delete");
  await botPage.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(botRows.filter({ hasText: "Discard" })).toHaveCount(0);
  assert.equal(botMutations.at(-1)[1], "DELETE");
  await botSearch.fill("batch");
  const botBatch = botThreads.getByRole("region", { name: "Batch thread actions" });
  await botAction("Batch A", "Select multiple");
  await botBatch.getByRole("button", { name: "Select all" }).click();
  await expect(botRows.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await botPage.keyboard.press("Escape");
  await expect(botBatch).toBeHidden();
  await botAction("Batch A", "Select multiple");
  await botRows.getByRole("checkbox", { name: "Batch C" }).click({ modifiers: ["Shift"] });
  await botBatch.getByRole("button", { name: "Archive (3)" }).click();
  await botPage.getByRole("alertdialog", { name: "Archive 3 threads?" }).getByRole("button", { name: "Archive" }).click();
  await expect(botRows).toHaveCount(0);
  assert.deepEqual(botMutations.slice(-3).map(([id, op]) => [id, op]), [["extra-2", "archive"], ["extra-3", "archive"], ["extra-4", "archive"]]);
  await botSearch.clear();
  const botArchiveButton = botThreads.getByRole("button", { name: "Archived", exact: true });
  await botArchiveButton.click();
  await expect(botThreads.locator(".archive-row .session-age[title]")).toHaveCount(4);
  await botThreads.getByRole("searchbox", { name: "Search archived threads" }).fill("review");
  await expect(botThreads.locator(".archive-row")).toHaveCount(1);
  await expect(botThreads.locator(".archive-row")).toContainText("Review complete");
  await botArchiveButton.click();
  const waitingBar = botPage.locator(".bot-waiting");
  await expect(waitingBar).toContainText("Waiting on 1 agent");
  await expect(waitingBar.getByRole("button", { name: /Beta · infra.*queued/ })).toBeVisible();
  await expect(waitingBar.locator(".chat-chip")).toHaveCount(1);
  await waitingBar.getByRole("button", { name: "Dispatched" }).click();
  await expect(botPage.getByLabel("Dispatched agents")).toContainText("Silent");
  await expect(botPage.getByLabel("Dispatched agents")).toContainText("Detached");
  await botPage.getByRole("button", { name: "All threads" }).click();
  await botPage.getByRole("button", { name: /darwin.*Build release.*needs input/ }).click();
  await expect(projectsMode).toHaveAttribute("aria-selected", "true");
  await expect(botPage.locator(".agent-tab.chosen")).toContainText(worker.title);
  await botPage.getByRole("button", { name: "← Bot · Release checks" }).click();
  await expect(botMode).toHaveAttribute("aria-selected", "true");
  await expect(botPage.locator(".bot-row.chosen")).toContainText("Release checks");
  await expect(waitingBar).toContainText("Waiting · 1 needs input");
  await expect(waitingBar.getByRole("button", { name: /offline worker.*offline/ })).toBeDisabled();
  await expect(waitingBar.getByRole("button", { name: /missing workspace/ })).toBeDisabled();
  await waitingBar.getByRole("button", { name: /Beta · infra.*needs input/ }).click();
  await expect(botPage.locator(".agent-tab.chosen")).toContainText(worker.title);
  await botPage.getByRole("button", { name: "← Bot · Release checks" }).click();
  // Both modes remember a non-default selection, and the footer doesn't replace the sidebar.
  await projectsMode.click();
  await botPage.locator(".agent-tab .file-tab-open", { hasText: helper.title }).click();
  await botMode.click();
  await expect(botPage.locator(".chat-title")).toHaveText(botThread.title);
  for (const name of ["Schedules", "Hosts", "Settings"]) {
    await foot.getByRole("button", { name: new RegExp("^" + name) }).click();
    await expect(botPage.locator(".page-head")).toContainText(name);
    await expect(botThreads).toBeVisible();
  }
  await botThreads.getByRole("button", { name: botThread.title, exact: true }).click();
  await expect(botPage.locator(".chat-title")).toHaveText(botThread.title);
  await projectsMode.click();
  await expect(botPage.locator(".agent-tab.chosen")).toContainText(helper.title);
  const slashInput = botPage.locator(".composer textarea");
  await slashInput.fill("/");
  await expect(botPage.getByRole("option", { name: /\/ui/ })).toBeVisible();
  await expect(botPage.getByRole("option", { name: /\/learn/ })).toHaveCount(0);
  await slashInput.clear();
  await botMode.click();
  await expect(botPage.locator(".chat-title")).toHaveText(botThread.title);
  await slashInput.fill("/");
  const slashList = botPage.getByRole("listbox", { name: "Slash commands" });
  await expect(slashList).toContainText("/help");
  await expect(slashList).toContainText("/ui");
  await slashList.getByRole("option", { name: /\/learn.*Distill this task into a reusable skill in skills\// }).click();
  await expect(slashInput).toHaveValue("/learn ");
  await slashInput.clear();
  await botAction("Release checks", "Auto-title");
  await expect(botPage.locator(".chat-title")).toHaveText("Release automation");
  await botPage.locator(".undo-toast").getByRole("button", { name: "Undo" }).click();
  await expect(botPage.locator(".chat-title")).toHaveText("Release checks");
  const forkDialog = botPage.getByRole("dialog", { name: "Fork Bot thread" });
  await botAction("Release checks", "Fork…");
  await expect(forkDialog).toContainText("12 conversation items");
  await expect(forkDialog.getByLabel("Title")).toHaveValue("Fork · Release checks");
  await forkDialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(forkRequest, undefined);
  await botAction("Release checks", "Fork…");
  await forkDialog.getByLabel("Title").fill("Release follow-up");
  await forkDialog.getByLabel("First message").fill("Check logs");
  await forkDialog.getByLabel("First message").press("Control+Enter");
  await expect(botPage.locator(".chat-title")).toHaveText("Release follow-up");
  assert.deepEqual(forkRequest, { title: "Release follow-up", prompt: "Check logs", attachments: [forkAttachment] });
  await botThreads.getByRole("button", { name: "Release checks", exact: true }).click();
  await expect(botPanel).toBeHidden();
  await botToggle.click();
  await expect(botToggle).toHaveAttribute("aria-pressed", "true");
  await botPanel.getByRole("button", { name: /Schedules/ }).click();
  const schedulesPanel = botPage.getByLabel("Bot schedules");
  await schedulesPanel.getByRole("button", { name: "Create schedule" }).click();
  const scheduleDialog = botPage.getByRole("dialog", { name: "Schedule settings" });
  await scheduleDialog.getByLabel("Name").fill("Morning checks");
  await scheduleDialog.getByRole("button", { name: "Weekdays 9:00" }).click();
  await scheduleDialog.getByLabel("Target").selectOption("thread");
  await scheduleDialog.getByLabel("Bot thread").selectOption("release");
  await scheduleDialog.getByLabel("Prompt").fill("Review changes");
  await scheduleDialog.getByRole("button", { name: "Save schedule" }).click();
  await expect(schedulesPanel).toContainText("Morning checks");
  await expect(schedulesPanel).toContainText("0 9 * * 1-5");
  await expect(schedulesPanel).toContainText("Thread: Release checks");
  await schedulesPanel.getByRole("button", { name: "Pause" }).click();
  await schedulesPanel.getByRole("button", { name: "Resume" }).click();
  await expect(schedulesPanel.getByRole("button", { name: "Pause" })).toBeVisible();
  await schedulesPanel.getByRole("button", { name: "Run Once" }).click();
  await expect(schedulesPanel).toContainText("skipped_offline");
  const runLogs = schedulesPanel.getByRole("button", { name: "Run Logs" });
  await runLogs.click();
  await expect(schedulesPanel).not.toContainText("skipped_offline");
  await runLogs.click();
  await expect(schedulesPanel).toContainText("Manual · skipped_offline");
  await schedulesPanel.getByRole("button", { name: "Run Once" }).click();
  await expect(schedulesPanel.getByLabel("Run logs").locator("p")).toHaveText([/Manual · skipped_running/, /Manual · skipped_offline/]);
  await schedulesPanel.getByRole("button", { name: "Edit" }).click();
  await scheduleDialog.getByRole("button", { name: "Interval" }).click();
  await scheduleDialog.getByRole("button", { name: "6h" }).click();
  await expect(scheduleDialog.getByLabel(/Interval/)).toHaveValue("6h");
  await scheduleDialog.getByRole("button", { name: "Save schedule" }).click();
  await expect(schedulesPanel).toContainText("Every 6h");
  assert.equal(botSchedule.cron, "@every 6h");
  await schedulesPanel.getByRole("button", { name: "Edit" }).click();
  await expect(scheduleDialog.getByLabel(/Interval/)).toHaveValue("6h");
  await scheduleDialog.getByRole("button", { name: "Once" }).click();
  await scheduleDialog.getByRole("button", { name: "Tomorrow 9 AM" }).click();
  await expect(scheduleDialog.getByLabel(/Run at/)).toHaveValue(/T09:00/);
  await scheduleDialog.getByRole("button", { name: "+2h" }).click();
  await scheduleDialog.getByRole("button", { name: "Save schedule" }).click();
  await expect(schedulesPanel).toContainText("Once ·");
  assert.match(botSchedule.cron, /^@once .*T.*[+-]\d\d:\d\d$/);
  assert.ok(Math.abs(Date.parse(botSchedule.cron.slice(6)) - Date.now() - 7_200_000) < 70_000);
  botSchedule.running = true;
  scheduleSeq++;
  const stopSchedule = schedulesPanel.getByRole("button", { name: "Stop", exact: true });
  await stopSchedule.click();
  await expect(stopSchedule).toHaveCount(0);
  assert.equal(stoppedSchedule, true);
  const boundDialog = botPage.getByRole("dialog", { name: "Bound schedules" });
  await botAction("Other thread", "Select multiple");
  await botRows.getByRole("checkbox", { name: "Release checks" }).click();
  await botBatch.getByRole("button", { name: "Archive (2)" }).click();
  await expect(boundDialog).toContainText("Morning checks");
  await expect(boundDialog.getByRole("option", { name: /Other thread|Release checks/ })).toHaveCount(0);
  await boundDialog.getByRole("button", { name: "Cancel" }).click();
  await botBatch.getByLabel("Cancel selection").click();
  assert.equal(archiveChoice, undefined);
  await botAction("Release checks", "Archive");
  await expect(boundDialog).toContainText("Morning checks");
  await expect(boundDialog.getByRole("button", { name: "Pause schedules & archive" })).toBeVisible();
  await boundDialog.getByLabel("Schedule action").selectOption("other");
  await boundDialog.getByRole("button", { name: "Retarget schedules & archive" }).click();
  await expect(boundDialog).toBeHidden();
  assert.deepEqual(archiveChoice, { scheduleAction: "retarget", retargetWorkspaceId: "other" });
  await botToggle.click();
  await expect(botPanel).toBeHidden();
  botSchedule = { ...botSchedule, status: "paused", pauseReason: "target_thread_removed" };
  scheduleSeq++;
  await botThreads.getByRole("button", { name: /Review schedules/ }).click();
  await expect(schedulesPanel.getByRole("alert")).toContainText("target thread removed");

  // A suspended mobile PWA may get only the cached tap, or both it and the worker message.
  await botPage.setViewportSize({ width: 390, height: 844 });
  const cacheTap = data => botPage.evaluate(async payload => {
    const tap = { at: Date.now(), id: crypto.randomUUID(), ...payload };
    await (await caches.open("litepaseo-nav")).put(`/__sw-pending-nav?id=${tap.id}`, new Response(JSON.stringify(tap)));
    return tap;
  }, data);
  const tapConsumed = id => botPage.waitForFunction(async id => {
    const keys = await (await caches.open("litepaseo-nav")).keys("/__sw-pending-nav", { ignoreSearch: true });
    return !keys.some(key => !id || new URL(key.url).searchParams.get("id") === id);
  }, id);
  const workerMessage = data => botPage.evaluate(payload => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: payload }));
  }, data);
  const focusApp = () => botPage.evaluate(() => window.dispatchEvent(new Event("focus")));
  const revealApp = () => botPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const back = () => botPage.evaluate(() => history.back());
  const mobileTitle = botPage.locator(".detail-open .chat:visible .chat-title");
  const botTap = { type: "open-bot", workspaceId: "release" };
  const sessionTap = { type: "open-session", key: helper.key };
  // Cold enter: hold the directory until the notification has selected a non-default agent.
  const gate = Promise.withResolvers();
  directoryGate = gate.promise;
  await cacheTap(sessionTap);
  await botPage.reload();
  await expect(botPage.locator(".detail-open .empty")).toContainText("Starting session");
  await expect(botPage.getByRole("button", { name: "Back to sessions" })).toBeVisible();
  gate.resolve();
  await expect(mobileTitle).toHaveText("beta conversation");
  await expect(botPage.locator(".agent-tab.chosen")).toContainText(helper.title);
  await tapConsumed();
  await workerMessage({ type: "open-session", key: "beta:missing" });
  await expect(botPage.locator(".toast[role=alert]")).toHaveText("Session is no longer available.");
  await expect(mobileTitle).toHaveText("beta conversation");
  await botPage.getByRole("button", { name: "Dismiss", exact: true }).click();
  for (const invalid of [{ ...botTap, at: Date.now() - 31_000 }, { ...botTap, workspaceId: 42 }]) {
    await cacheTap(invalid);
    await focusApp();
    await tapConsumed();
    await expect(mobileTitle).toHaveText("beta conversation");
  }
  // Consuming an earlier postMessage must leave the next tap available for resume.
  const firstTap = await cacheTap({ type: "open-session", key: "alpha:shared-id" });
  const cachedBot = await cacheTap(botTap);
  await workerMessage(firstTap);
  await tapConsumed(firstTap.id);
  await expect(mobileTitle).toHaveText("alpha conversation");
  await revealApp();
  await expect(mobileTitle).toHaveText(botThread.title);
  await waitingBar.getByRole("button", { name: "Dispatched" }).click();
  await expect(botPage.getByLabel("Dispatched agents")).toBeVisible();
  // A late postMessage for the same tap must not reopen the chat over the panel.
  await workerMessage(cachedBot);
  await expect(botPage.getByLabel("Dispatched agents")).toBeVisible();
  await cacheTap({ type: "open-bot", workspaceId: "other" });
  await focusApp();
  await expect(mobileTitle).toHaveText("Other thread");
  await back();
  await expect(botThreads).toBeVisible();
  await botPage.getByRole("button", { name: "Bot settings" }).click();
  await expect(botPage.locator(".bot-setup")).toBeVisible();
  await workerMessage(await cacheTap(botTap));
  await tapConsumed();
  await expect(mobileTitle).toHaveText(botThread.title);
  await back();
  await expect(botThreads).toBeVisible();
  await focusApp();
  await revealApp();
  await botPage.locator(".bot-row").getByRole("button", { name: "Other thread", exact: true }).click();
  await expect(mobileTitle).toHaveText("Other thread");
  await cacheTap(sessionTap);
  await focusApp();
  await expect(botPage.locator(".detail-open .agent-tab.chosen")).toContainText(helper.title);
  await back();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  await botPage.getByRole("button", { name: "Settings", exact: true }).click();
  await workerMessage({ type: "open-session", key: "alpha:shared-id" });
  await expect(mobileTitle).toHaveText("alpha conversation");
  await workerMessage(sessionTap);
  await expect(botPage.locator(".detail-open .agent-tab.chosen")).toContainText(helper.title);
  await back();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  await boardMode.click();
  await expect(botPage.locator(".board-view")).toBeVisible();
  await workerMessage({ type: "open-session", key: "alpha:shared-id" });
  await expect(mobileTitle).toHaveText("alpha conversation");
  const beforeLoad = await cacheTap(sessionTap);
  const authGate = Promise.withResolvers();
  await botPage.route("**/api/auth", async route => { await authGate.promise; await route.continue(); }, { times: 1 });
  await botPage.goto(`http://127.0.0.1:${port}/?bot=release`);
  await cacheTap(sessionTap);
  authGate.resolve();
  await tapConsumed(beforeLoad.id);
  await expect(mobileTitle).toHaveText(botThread.title);
  assert.equal(new URL(botPage.url()).search, "");
  await focusApp();
  await expect(botPage.locator(".detail-open .agent-tab.chosen")).toContainText(helper.title);
  await botPage.waitForFunction(() => history.state?.litepaseoDetail && !history.state.botPanel);
  // A reload keeps history.state, but the next detail still needs its own Back entry.
  await botPage.reload();
  await expect(botMode).toBeVisible();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  assert.equal(await botPage.evaluate(() => history.state), null);
  await botMode.click();
  await expect(botThreads).toBeVisible();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  await botPage.emulateMedia({ colorScheme: "dark" });
  await botThreads.getByRole("button", { name: "Actions for Release checks" }).click();
  const mobileBotMenu = botPage.getByRole("menu", { name: "Actions for Release checks" });
  await expect(mobileBotMenu.getByRole("menuitem", { name: "Delete" })).toBeInViewport();
  assert.ok(await mobileBotMenu.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }));
  assert.ok(await botThreads.evaluate(el => el.scrollWidth <= el.clientWidth && el.querySelector("nav").scrollWidth <= el.clientWidth));
  await botPage.keyboard.press("Escape");
  await botThreads.getByRole("button", { name: botThread.title, exact: true }).click();
  await expect(mobileTitle).toHaveText(botThread.title);
  await botPage.keyboard.press("/");
  await expect(botSearch).toBeFocused();
  await botThreads.getByRole("button", { name: botThread.title, exact: true }).click();
  await expect(mobileTitle).toHaveText(botThread.title);
  await expect(botPanel).toBeHidden();
  await botToggle.click();
  await expect(botPanel).toBeVisible();
  await back();
  await expect(mobileTitle).toHaveText(botThread.title);
  await back();
  await expect(botThreads).toBeVisible();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  await projectsMode.click();
  await expect(boardMode).toBeVisible();
  await cacheTap({ ...botTap, at: Date.now() + 3_000 });
  await cacheTap(sessionTap); // Older despite being stored last.
  await focusApp();
  await expect(mobileTitle).toHaveText(botThread.title);
  await tapConsumed();
  // Leaving the Bot drawer via a non-notification path also keeps just one detail entry.
  await waitingBar.getByRole("button", { name: "Dispatched" }).click();
  await expect(botPage.getByLabel("Dispatched agents")).toBeVisible();
  await botPage.keyboard.press("n");
  await expect(botPage.locator("section.new-session")).toBeVisible();
  await botPage.waitForFunction(() => history.state?.litepaseoDetail && !history.state.botPanel);
  await back();
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  // The next directory snapshot includes links to threads archived earlier in this test.
  const planUrl = `http://127.0.0.1:${port}/api/board`;
  const plan = await (await botPage.request.get(planUrl)).json();
  for (const card of plan.cards) card.botWorkspaceId = botArchived[0].workspaceId;
  assert.ok((await botPage.request.put(planUrl, { headers: { "x-litepaseo": "1" }, data: plan })).ok());
  // A stale cold link must also resolve after the first snapshot, not strand the PWA.
  await botPage.goto(`http://127.0.0.1:${port}/?session=beta%3Amissing`);
  await expect(botPage.locator(".toast[role=alert]")).toHaveText("Session is no longer available.");
  await expect(botPage.locator(".shell")).not.toHaveClass(/detail-open/);
  await expect(botPage.locator(".toast[role=alert]")).toBeVisible();
  await expect(botPage.getByText("Starting session…")).toHaveCount(0);
  await botPage.getByRole("button", { name: "Dismiss", exact: true }).click();

  // Starting from Projects creates a thread with no auto-send, links it and fills only that agent's draft.
  await botPage.route("**/api/bot/threads", route => {
    startedThread = route.request().postDataJSON();
    extraBotThreads.push({ ...botThread, workspaceId: "from-card", title: startedThread.title, labels: [] });
    return route.fulfill({ json: { workspaceId: "from-card" }, status: 201 });
  });
  await boardMode.click();
  await botPage.getByRole("radio", { name: "Plan", exact: true }).click();
  const botTask = botPage.locator(".kanban-card", { hasText: "Validate both hosts" });
  const botError = botPage.locator(".toast[role=alert]");
  await expect(botTask.getByText("Bot thread unavailable")).toBeVisible();
  await botTask.getByRole("button", { name: "Open in Bot" }).click();
  await expect(botError).toHaveText("That Bot thread is archived or no longer available.");
  await expect(botTask).toBeVisible();
  await botError.getByRole("button", { name: "Dismiss" }).click();
  await botTask.getByRole("button", { name: "Unlink Bot thread" }).click();
  const startInBot = botTask.getByRole("button", { name: "Start in Bot" });
  await expect(startInBot).toBeEnabled();
  const notesTask = botPage.locator(".kanban-card", { hasText: "Write notes" });
  await notesTask.getByRole("button", { name: "Open task Write notes" }).click();
  const notesDialog = botPage.getByRole("dialog", { name: "Task: Write notes" });
  await expect(notesDialog.getByText("Bot thread unavailable")).toBeVisible();
  await notesDialog.getByRole("button", { name: "Unlink Bot thread" }).click();
  await expect(notesDialog.getByText("Bot thread unavailable")).toHaveCount(0);
  await notesDialog.getByRole("button", { name: "Close" }).click();
  await expect(notesTask.getByRole("button", { name: "Start in Bot" })).toBeEnabled();

  await botTask.getByLabel("Column").selectOption("Backlog");
  await expect(botPage.locator(".column").first()).toContainText("Validate both hosts");
  await botPage.route("**/api/bot/threads", route => route.fulfill({ status: 503, json: { error: "Bot host offline" } }), { times: 1 });
  await startInBot.click();
  await expect(botError).toHaveText("Bot host offline");
  await expect(botTask.getByLabel("Column")).toHaveValue("Backlog");
  await expect(startInBot).toBeEnabled();
  await startInBot.click();
  await expect(botError).toHaveCount(0);
  await expect(mobileTitle).toHaveText("Validate both hosts");
  assert.deepEqual(startedThread, { title: "Validate both hosts" });
  const afterStart = await (await botPage.request.get(planUrl)).json();
  const startedCard = afterStart.cards.find(c => c.botWorkspaceId === "from-card");
  assert.equal(startedCard.column, "Doing");
  const botDraft = botPage.locator(".composer textarea");
  await expect(botDraft).toHaveValue(`${startedCard.title}\n\n${startedCard.description}\n\nKanban Plan card ID: ${startedCard.id}`);
  await back();
  await expect(botThreads).toBeVisible();
  await botThreads.getByRole("button", { name: "Other thread", exact: true }).click();
  await expect(mobileTitle).toHaveText("Other thread");
  await expect(botDraft).toHaveValue("");
  await back();
  await boardMode.click();
  await expect(botTask.getByRole("button", { name: "Open in Bot" })).toContainText("Validate both hosts");
  await botTask.getByRole("button", { name: "Open in Bot" }).click();
  await expect(mobileTitle).toHaveText("Validate both hosts");
  await expect(botDraft).toHaveValue(/Kanban Plan card ID/);
  await back();
  await boardMode.click();
  await botPage.getByRole("radio", { name: "Agents", exact: true }).click();
  await back();
  await expect(botThreads).toBeVisible();
  await expect(botMode).toHaveAttribute("aria-selected", "true");
  await projectsMode.click();

  // Disabled Bot has a sidebar prompt, auto-refreshes a cold provider cache, and opens onboarding cleanly.
  const disabledBot = { config: null, hosts: [{ id: "alpha", label: "Alpha", problem: null }] };
  let enabled = false, providersRefreshed = false;
  await botPage.route("**/api/bot/stream**", route => enabled ? route.fallback() : route.fulfill(sse({ type: "state", state: disabledBot })));
  await botPage.route("**/api/hosts/alpha/settings/providers/refresh", route => {
    providersRefreshed = true;
    return route.fulfill({ json: [] });
  });
  await botPage.route("**/api/hosts/alpha/providers", route => route.fulfill({ json: providersRefreshed
    ? [{ id: "codex", label: "Codex", modes: [], models: [{ id: "gpt-5", label: "GPT-5", thinking: [] }] }]
    : [] }));
  await botPage.route("**/api/bot/enable", route => {
    enabled = true;
    return route.fulfill({ json: { ...disabledBot, config: { enabled: true, hostId: "alpha" }, thread: botThread } });
  });
  await botMode.click();
  await expect(botThreads).toContainText("Bot not enabled yet");
  await botThreads.getByRole("button", { name: "Enable Bot" }).click();
  const setupSubmit = botPage.locator("main .bot-setup").getByRole("button", { name: "Enable Bot" });
  await expect(setupSubmit).toBeEnabled();
  assert.equal(providersRefreshed, true);
  assert.ok(await botPage.locator("main .bot-setup input.switch").first().evaluate(el => el.getBoundingClientRect().width < 60));
  await setupSubmit.click();
  await expect(mobileTitle).toHaveText(botThread.title);
  await botPage.getByRole("button", { name: "Back to threads" }).click();
  await expect(botThreads).toBeVisible();
  await expect(botThreads.locator(".bot-row.chosen")).toContainText(botThread.title);
  await botPage.close();

  // Brave refuses push until a setting is on; the error names that setting, not the raw one.
  // Headless Chromium denies notifications outright, so permission and push are stubbed here.
  const brave = await browser.newPage({ storageState: await page.context().storageState() });
  brave.on("pageerror", (e) => errors.push(e.message));
  await brave.route("**/api/stream**", (route) => route.fulfill(sse(hostsEvent, workspacesEvent)));
  await brave.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => "default" });
    Notification.requestPermission = async () => "granted";
    PushManager.prototype.subscribe = () => Promise.reject(new DOMException("Registration failed - push service error", "AbortError"));
    Object.defineProperty(navigator, "brave", { configurable: true, value: { isBrave: async () => true } });
  });
  await brave.goto(`http://127.0.0.1:${port}`);
  await brave.getByRole("button", { name: "Settings" }).click();
  await brave.getByRole("button", { name: "Turn on" }).first().click();
  await brave.getByText("Brave turns push off by default. Open brave://settings/privacy").waitFor();
  await brave.close();

  // Push preferences survive a page reload with the registered browser subscription.
  const pushPage = await browser.newPage({ storageState: await page.context().storageState() });
  let pushPrefs = { attention: true, failures: true, turns: true };
  const pushWrites = [];
  await pushPage.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" });
    PushManager.prototype.getSubscription = async () => ({
      endpoint: "https://push.example/browser",
      toJSON: () => ({ endpoint: "https://push.example/browser", keys: { p256dh: "key", auth: "auth" } }),
    });
  });
  await pushPage.route("**/api/stream**", route => route.fulfill(sse(hostsEvent, workspacesEvent)));
  await pushPage.route("**/api/push/status", route => route.fulfill({ json: { subscribed: true, prefs: pushPrefs } }));
  await pushPage.route("**/api/push/subscribe", route => {
    pushPrefs = route.request().postDataJSON().prefs;
    pushWrites.push(pushPrefs);
    return route.fulfill({ json: { ok: true } });
  });
  await pushPage.goto(`http://127.0.0.1:${port}`);
  await pushPage.getByRole("button", { name: "Settings", exact: true }).click();
  const failureToggle = pushPage.getByRole("checkbox", { name: /When a turn fails/ });
  await expect(failureToggle).toBeChecked();
  await failureToggle.uncheck();
  await expect(failureToggle).toBeEnabled();
  assert.deepEqual(pushWrites, [{ attention: true, failures: false, turns: true }]);
  await pushPage.reload();
  await pushPage.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(failureToggle).not.toBeChecked();
  await pushPage.close();

  // AI helper: editing OpenAI never probes Pi, switching to Pi warns and probes on demand,
  // and a failed switch toggle rolls back the checkbox to match persisted state.
  const aiPage = await browser.newPage({ storageState: await page.context().storageState() });
  aiPage.on("pageerror", (e) => errors.push(e.message));
  let piProbes = 0;
  let failNextToggle = false;
  let aiConfig = {
    configured: true,
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    keyHint: "…9999",
    autoSuggestions: true,
    autoTitle: true,
  };
  await aiPage.route("**/api/stream**", (route) => route.fulfill(sse(hostsEvent, workspacesEvent)));
  await aiPage.route("**/api/next-suggestion/pi", (route) => {
    piProbes++;
    return route.fulfill({
      json: { available: true, version: "1.10.0", models: ["anthropic/claude-haiku-4-5", "openai/gpt-4o-mini"] },
    });
  });
  await aiPage.route("**/api/next-suggestion", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: aiConfig });
    if (route.request().method() === "PUT") {
      if (failNextToggle) {
        failNextToggle = false;
        return route.fulfill({ status: 400, json: { error: "Pi CLI is temporarily unavailable." } });
      }
      const body = route.request().postDataJSON();
      aiConfig = body.provider === "pi"
        ? {
            configured: true,
            provider: "pi",
            baseUrl: "",
            model: body.model ?? "",
            keyHint: "",
            autoSuggestions: body.autoSuggestions ?? true,
            autoTitle: body.autoTitle ?? true,
          }
        : {
            configured: true,
            provider: "openai",
            baseUrl: body.baseUrl || "https://api.openai.com/v1",
            model: body.model || "gpt-4o-mini",
            keyHint: "…9999",
            autoSuggestions: body.autoSuggestions ?? true,
            autoTitle: body.autoTitle ?? true,
          };
      return route.fulfill({ json: aiConfig });
    }
    return route.continue();
  });
  await aiPage.goto(`http://127.0.0.1:${port}`);
  await aiPage.getByRole("button", { name: "Settings", exact: true }).click();
  await aiPage.getByText("OpenAI API · gpt-4o-mini").waitFor();
  await aiPage.getByRole("button", { name: "Edit", exact: true }).last().click();
  assert.equal(piProbes, 0, "editing OpenAI must not probe local Pi CLI");
  await aiPage.getByRole("radio", { name: "Local Pi CLI" }).click();
  await aiPage.getByText("Local Pi CLI v1.10.0 detected on this server.").waitFor();
  assert.equal(piProbes, 1);
  await aiPage.getByText("Saving Local Pi CLI will remove your saved OpenAI API key.").waitFor();
  await aiPage.getByLabel("Model", { exact: true }).selectOption("anthropic/claude-haiku-4-5");
  await aiPage.getByLabel("Predict next message after completed replies").uncheck();
  await aiPage.getByRole("button", { name: "Save", exact: true }).click();
  await aiPage.getByText("Local Pi CLI · anthropic/claude-haiku-4-5").waitFor();
  const suggSwitch = aiPage.getByRole("checkbox", { name: /Next-message suggestions/ });
  const titleSwitch = aiPage.getByRole("checkbox", { name: /Auto-title sessions/ });
  await expect(suggSwitch).not.toBeChecked();
  await expect(titleSwitch).toBeChecked();
  failNextToggle = true;
  await suggSwitch.check();
  await aiPage.getByText("Pi CLI is temporarily unavailable.").waitFor();
  await expect(suggSwitch).not.toBeChecked();
  await aiPage.close();

  // Phone: opening a conversation is a history entry; system back returns to the list.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await page.context().storageState() });
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.route("**/api/hosts/alpha/agents/*/config", route => route.fulfill({ json: {
    models: [{ id: "gpt-5", label: "GPT-5", thinking: [] }], modes: [], features: [],
  } }));
  const phoneAgents = [
    {
      ...summary("alpha", []),
      parentAgentId: "parent-id",
      sessionMetrics: [
        { label: "Tokens", value: "255.0K ↑" },
        { label: "Cost", value: "40.4K ↓" },
      ],
    },
    {
      ...summary("alpha", []),
      key: "alpha:parent-id",
      id: "parent-id",
      title: "Stage 4A: Lift core engine",
      activityAt: 0,
    },
  ];
  await phone.route("**/api/stream**", (route) =>
    route.fulfill(sse(hostsEvent, workspacesEvent, { type: "snapshot", generation: "gen-1", seq: 1, agents: phoneAgents })),
  );
  await phone.route("**/timeline/stream", (route) =>
    route.fulfill(sse({ type: "ops", ops: [{ type: "reset", epoch: "e", hasOlder: false, startCursor: null, rows: [] }] })),
  );
  await phone.route('**/api/usage**', route => route.fulfill({json: {accounts: [{key: 'codex', name: 'Codex (user@example.com)', windows: [{id: 'week', label: 'Weekly', shortLabel: 'wk', remainingPct: 72}], hosts: ['Alpha']}], unavailableHosts: []}}));
  await phone.goto(`http://127.0.0.1:${port}`);
  await phone.locator('.usage-summary').waitFor();
  await phone.route("**/api/hosts/alpha/settings", route => route.fulfill({ json: { config: hostConfig, revision: "mobile", features: {}, version: "0.19.0" } }));
  await phone.getByRole("button", { name: "Settings", exact: true }).click();
  await phone.locator(".card-row", { hasText: "Alpha" }).getByRole("button", { name: "Settings", exact: true }).click();
  await phone.getByRole("heading", { name: "Alpha", exact: true }).waitFor();
  await phone.getByRole("button", { name: "Back to hosts", exact: true }).click();
  await phone.getByRole("heading", { name: "Hosts", exact: true }).waitFor();
  await phone.getByRole("button", { name: "Back", exact: true }).click();

  // Model the iPhone home-indicator inset: only the bottom toolbar owns this space.
  await phone.addStyleTag({content: ':root { --safe-area-bottom: 34px; }'});
  const footerLayout = await phone.evaluate(() => {
    const usage = document.querySelector('.usage').getBoundingClientRect();
    const foot = document.querySelector('.side-foot').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.side-foot .icon-btn')].map(el => el.getBoundingClientRect());
    return {usageHeight: usage.height, gap: foot.top - usage.bottom, footBottom: foot.bottom, height: innerHeight,
      safe: buttons.every(r => r.top >= foot.top && r.bottom <= foot.bottom - 34), footHeight: foot.height};
  });
  assert.ok(footerLayout.usageHeight <= 40, JSON.stringify(footerLayout));
  assert.ok(Math.abs(footerLayout.gap) <= 1, JSON.stringify(footerLayout));
  assert.ok(footerLayout.safe, JSON.stringify(footerLayout));
  assert.ok(footerLayout.footBottom <= footerLayout.height + 1, JSON.stringify(footerLayout));
  await phone.locator('.usage-summary').click();
  await phone.getByRole('dialog', {name: 'Usage limits'}).waitFor();
  await phone.getByRole('dialog', {name: 'Usage limits'}).getByRole('button', {name: 'Close', exact: true}).click();

  // Reuse the fully authenticated session for the independent mobile navigation checks.
  await phone.locator("button.session", { hasText: "alpha conversation" }).click();
  await phone.waitForFunction(() => document.querySelector(".shell.detail-open"));
  // Switching tabs while the detail pane slides in, or rendering a crowded chat header on a
  // narrow phone, must never shift .shell or the viewport horizontally.
  await phone.locator(".agent-tabs .file-tab-open", { hasText: "Stage 4A" }).click();
  await phone.locator(".agent-tabs .file-tab-open", { hasText: "alpha conversation" }).click();
  await phone.waitForTimeout(300);
  const phoneLayout = await phone.evaluate(() => {
    const shell = document.querySelector(".shell");
    const head = document.querySelector(".chat-head");
    const more = head?.querySelector('button[aria-label="Thread actions"]')?.getBoundingClientRect();
    const composer = document.querySelector(".composer")?.getBoundingClientRect();
    return {
      shellScrollLeft: shell?.scrollLeft ?? -1,
      windowScrollX: window.scrollX,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      headScrollWidth: head?.scrollWidth ?? -1,
      headClientWidth: head?.clientWidth ?? -1,
      moreRight: more?.right ?? -1,
      composerLeft: composer?.left ?? -1,
      composerRight: composer?.right ?? -1,
    };
  });
  assert.equal(phoneLayout.shellScrollLeft, 0, JSON.stringify(phoneLayout));
  assert.equal(phoneLayout.windowScrollX, 0, JSON.stringify(phoneLayout));
  assert.ok(phoneLayout.docScrollWidth <= phoneLayout.innerWidth, JSON.stringify(phoneLayout));
  assert.ok(phoneLayout.headScrollWidth <= phoneLayout.headClientWidth + 1, JSON.stringify(phoneLayout));
  assert.ok(phoneLayout.moreRight <= phoneLayout.innerWidth + 1, JSON.stringify(phoneLayout));
  assert.ok(phoneLayout.composerLeft >= 0 && phoneLayout.composerRight <= phoneLayout.innerWidth + 1, JSON.stringify(phoneLayout));
  await phone.getByRole("button", { name: "Voice input" }).waitFor(); // set up on the other device
  // Exercise recording, early upload, provisional text, final replacement and cancellation.
  // Fake only the microphone and socket peer; use the real Vue component and ticket endpoint.
  await phone.evaluate(() => {
    window.voiceTracksStopped = 0;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => ({
      getTracks: () => [{ stop: () => window.voiceTracksStopped++ }],
    }) });
    window.AudioContext = class {
      sampleRate = 24000;
      resume() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect() {} }; }
      createScriptProcessor() {
        const node = { onaudioprocess: null, connect() {}, disconnect: () => clearInterval(this.interval) };
        this.interval = setInterval(() => node.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(0.05) } }), 30);
        return node;
      }
      close() { clearInterval(this.interval); return Promise.resolve(); }
    };
  });
  let voicePackets = 0, voiceStops = 0, voiceCancels = 0, dropVoice = false;
  await phone.routeWebSocket("**/api/dictation/stream?*", ws => {
    ws.onMessage(message => {
      if (typeof message !== "string") {
        voicePackets++;
        ws.send(JSON.stringify({ type: "partial", text: "Provisional voice text" }));
        if (dropVoice) ws.close();
      } else {
        const event = JSON.parse(message);
        if (event.type === "stop") { voiceStops++; ws.send(JSON.stringify({ type: "done", text: "Corrected voice text" })); }
        if (event.type === "cancel") voiceCancels++;
      }
    });
    ws.send(JSON.stringify({ type: "ready", mode: "segmented", rate: 24000 }));
  });
  await phone.locator(".composer textarea").fill("Mobile draft");
  await phone.getByRole("button", { name: "Model", exact: true }).tap();
  const mobilePicker = phone.getByRole("dialog", { name: "Choose model" });
  await expect(mobilePicker).toHaveCount(1);
  await expect(mobilePicker.getByRole("option", { selected: true })).toContainText("GPT-5");
  await mobilePicker.getByRole("button", { name: "Close model picker" }).tap();
  await expect(mobilePicker).toBeHidden();
  await expect(phone.locator(".composer textarea")).toHaveValue("Mobile draft");
  await phone.getByRole("button", { name: "Voice input", exact: true }).click();
  await phone.getByText("Provisional voice text", { exact: true }).waitFor();
  assert.ok(voicePackets > 0, "audio leaves the browser before Stop");
  assert.equal(voiceStops, 0);
  assert.equal(await phone.locator(".composer textarea").inputValue(), "Mobile draft", "partial text must not overwrite an editable draft");
  await phone.waitForTimeout(100);
  await phone.getByRole("button", { name: "Stop recording and transcribe" }).click();
  await phone.waitForFunction(() => document.querySelector(".composer textarea").value === "Mobile draft Corrected voice text");
  assert.equal(await phone.locator(".dictation-preview").count(), 0);
  assert.equal(voiceStops, 1);
  await phone.getByRole("button", { name: "Voice input", exact: true }).click();
  await phone.getByText("Provisional voice text", { exact: true }).waitFor();
  await phone.getByRole("button", { name: "Cancel voice input" }).click();
  await phone.getByRole("button", { name: "Voice input", exact: true }).waitFor();
  assert.equal(await phone.locator(".dictation-preview").count(), 0);
  assert.equal(await phone.locator(".composer textarea").inputValue(), "Mobile draft Corrected voice text");
  assert.equal(await phone.evaluate(() => window.voiceTracksStopped), 2);
  assert.equal(voiceCancels, 1);
  dropVoice = true;
  await phone.locator(".composer textarea").fill("Draft kept");
  await phone.getByRole("button", { name: "Voice input", exact: true }).click();
  await phone.waitForFunction(() => document.querySelector(".composer textarea").value === "Draft kept Provisional voice text");
  await phone.getByRole("button", { name: "Voice input", exact: true }).waitFor();
  assert.equal(await phone.evaluate(() => window.voiceTracksStopped), 3);
  // A microphone permission promise may resolve after Cancel; its tracks must still stop.
  await phone.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: () => new Promise(resolve => {
      window.resolveVoicePermission = () => resolve({ getTracks: () => [{ stop: () => window.voiceTracksStopped++ }] });
    }) });
  });
  await phone.getByRole("button", { name: "Voice input", exact: true }).click();
  await phone.getByRole("button", { name: "Cancel voice input" }).click();
  await phone.evaluate(() => window.resolveVoicePermission());
  await phone.waitForFunction(() => window.voiceTracksStopped === 4);
  assert.equal(await phone.locator(".dictation-preview").count(), 0);
  await phone.goBack();
  await phone.waitForFunction(() => !document.querySelector(".shell.detail-open"));
  assert.ok(phone.url().startsWith(`http://127.0.0.1:${port}`), "back must stay in the app");
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(tmpdir(), "litepaseo-preview.png"), fullPage: true });
  console.log(
    "PASS browser: login, streamed directory + resume, timeline stream, send routing, approval, new session, board, PWA + service worker, voice setup + streaming/preview/final/cancel, TOTP enroll/sign-in, phone back; no page errors",
  );
} finally {
  await browser?.close();
  run("stop"); // returns once the instance has exited
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
