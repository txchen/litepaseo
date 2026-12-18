import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://litepaseo.test";

async function click(url: string, { storageFails = false, allFocusFail = false, cache = new Map<string, unknown>() } = {}) {
  const events: string[] = [];
  let pending: { at: number; id: string } | undefined, message: unknown;
  const client = (name: string, visible: boolean, focused: boolean, fails: boolean) => ({
    url: name === "uncontrolled" ? "" : name === "external" ? "https://other.test/" : origin,
    visibilityState: visible ? "visible" : "hidden", focused,
    async focus() {
      events.push(name);
      if (fails) throw new Error("Window closed");
    },
    postMessage(data: unknown) { message = JSON.parse(JSON.stringify(data)); },
  });
  let onClick!: (event: object) => void;
  runInNewContext(script, {
    URL, Response, Date: { now: () => 1000 },
    self: {
      location: { origin },
      addEventListener(type: string, listener: typeof onClick) { if (type === "notificationclick") onClick = listener; },
      clients: {
        matchAll: async () => [client("uncontrolled", true, true, false), client("external", true, true, false), client("hidden", false, false, true),
          client("visible", true, false, allFocusFail), client("focused", true, true, true)],
        async openWindow(href: string) { events.push(href); },
      },
    },
    caches: {
      async open(name: string) {
        events.push(name);
        if (storageFails) throw new Error("Storage blocked");
        return { async put(path: string, response: Response) {
          pending = await response.json();
          cache.set(path, pending);
          events.push(path);
        } };
      },
    },
  });
  await new Promise<void>(resolve => onClick({ notification: { data: { url }, close() {} }, waitUntil: resolve }));
  return { events, pending, message };
}

test("notificationclick saves the tap before trying visible windows and posts it to the first focusable client", async () => {
  for (const [url, target] of [["/?bot=release", { type: "open-bot", workspaceId: "release" }],
    ["/?session=h%3Aa", { type: "open-session", key: "h:a" }]] as const) {
    const { events, pending, message } = await click(url);
    assert.ok(pending?.id);
    assert.deepEqual(events, ["litepaseo-nav", `/__sw-pending-nav?id=${pending.id}`, "focused", "visible"]);
    assert.deepEqual(pending, { ...target, at: 1000, id: pending.id });
    assert.deepEqual(message, pending);
  }
});

test("notificationclick ignores root and cross-origin targets and skips uncontrolled clients without a URL", async () => {
  for (const url of ["/", "https://other.test/?session=h%3Aa"]) {
    const { events, pending, message } = await click(url, { allFocusFail: true });
    assert.deepEqual(events, ["focused", "visible", "hidden", origin + "/"]);
    assert.equal(pending, undefined);
    assert.equal(message, undefined);
  }
});

test("notificationclick keeps independent cache keys even for two taps in the same millisecond", async () => {
  const cache = new Map<string, unknown>();
  const first = await click("/?bot=release", { cache });
  const second = await click("/?session=h%3Aa", { cache });
  assert.equal(cache.size, 2);
  assert.ok(cache.delete(`/__sw-pending-nav?id=${first.pending!.id}`));
  assert.deepEqual(cache.get(`/__sw-pending-nav?id=${second.pending!.id}`), second.message);
});

test("notificationclick opens the original deep link if storage and every same-origin focus fail", async () => {
  const url = "/?session=h%3Aa";
  const { events } = await click(url, { storageFails: true, allFocusFail: true });
  assert.deepEqual(events, ["litepaseo-nav", "focused", "visible", "hidden", origin + url]);
});
