import assert from "node:assert/strict";
import { join } from "node:path";
import { requestTicket } from "./local-ticket-socket.ts";

/** Exercise the built HTML, including the actual server CSP, not just a mock of main.ts. */
export async function checkBrowserTickets(browser, origin, directory) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    let posts = 0;
    page.on("request", req => { if (req.url() === origin + "/api/local-login") posts++; });
    const open = async () => {
      const { ticket } = await requestTicket(join(directory, "control.sock"));
      assert.ok(ticket);
      await page.goto(origin + "/#local-ticket=" + ticket);
    };
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "litepaseo-theme" && window.hashAtThemeBoot === undefined) window.hashAtThemeBoot = location.hash;
        return get.call(this, key);
      };
    });
    const cookie = async () => (await context.cookies()).find(c => c.name === "lp_session")?.value;
    await open();
    await page.waitForSelector("#app[data-v-app]");
    assert.equal(await page.evaluate(() => window.hashAtThemeBoot === "" && !location.hash), true);
    const original = await cookie(); assert.ok(original); assert.equal(posts, 1);
    // Force a document navigation rather than a same-document hash change.
    await page.goto("about:blank"); await open(); await page.waitForSelector("#app[data-v-app]");
    assert.ok(await cookie() === original); assert.equal(posts, 1);
    await page.request.post(origin + "/api/logout", { headers: { "X-LitePaseo": "1" } });
    await context.clearCookies();

    // A stalled credential exchange must not strand the app before mount.
    await page.route("**/api/local-login", () => {});
    await page.goto("about:blank"); await open();
    await page.getByLabel("Server access token").waitFor({ timeout: 12000 });
    assert.equal(posts, 2);
    await page.unroute("**/api/local-login");
    await page.addInitScript(() => {
      const replace = history.replaceState.bind(history);
      history.replaceState = (...args) => {
        if (location.hash.startsWith("#local-ticket=")) throw new Error("unavailable");
        return replace(...args);
      };
    });
    await page.goto("about:blank"); await open();
    await page.getByLabel("Server access token").waitFor(); assert.equal(posts, 2);
  } finally { await context.close(); }
}
