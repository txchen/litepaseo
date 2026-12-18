import { computed, onUnmounted, ref, watch } from "vue";
import type { Board } from "./PlanBoard.vue";
import { registerServiceWorker } from "./pwa.ts";
import { parseFileLink, type FileLink } from "./timeline-display.ts";
import { useApi } from "./use-api.ts";

export function useAppSession({ onEnter, onSignedOut, openSession, openBot }: {
  onEnter: () => void;
  onSignedOut: (reason: "user" | "ended") => void;
  openBot: (workspaceId: string) => void;
  openSession: (key: string, link?: Exclude<FileLink, { kind: "copy" }> | null) => void;
}) {
  const instanceName = ref("");
  const instanceLabel = computed(() => instanceName.value || "LitePaseo");
  /** null until the server says how this browser may sign in. */
  const authInfo = ref<{ authenticated: boolean; totp: boolean; instanceName?: string } | null>(null),
    authenticated = ref(false);
  const { api, action, busy, error } = useApi({ authenticated, onUnauthorized: () => signOut("ended") });
  const board = ref<Board>({ revision: 0, cards: [] });
  const suggestionsReady = ref(false);
  const autoTitleReady = ref(false);
  watch(authenticated, (ok) => {
    if (!ok) { suggestionsReady.value = false; autoTitleReady.value = false; return; }
    void api("/next-suggestion").then((s) => {
      const configured = !!s?.configured;
      suggestionsReady.value = configured && s?.autoSuggestions !== false;
      autoTitleReady.value = configured && s?.autoTitle !== false;
    }).catch(() => {});
  }, { immediate: true });

  /**
   * "user": the person chose to sign out (Settings) — drafts and staged files are erased here and
   * in other tabs, as expected on a shared computer. "ended": the session expired or was revoked
   * elsewhere — nothing the user wrote is erased; drafts and unconfirmed messages wait for sign-in.
   */
  function signOut(reason: "user" | "ended") {
    authenticated.value = false;
    onSignedOut(reason);
    if (reason === "user") board.value = { revision: 0, cards: [] };
    void loadAuth();
    error.value = reason === "ended" ? "Your session ended. Sign in again; your drafts are kept." : "";
  }
  async function loadAuth() {
    try { authInfo.value = await api("/auth"); instanceName.value = authInfo.value?.instanceName ?? ""; }
    catch {
      authInfo.value = { authenticated: false, totp: false };
      return; // An unreachable server must not erase recoverable drafts.
    }
    // Not signed in (e.g. the session expired while the page was closed) is not a reason to erase
    // drafts: only an explicit sign-out does that.
    if (authInfo.value!.authenticated) await enter();
  }
  async function login(token: string, code: string) {
    await action(async () => {
      await api("/login", "POST", { token, ...(authInfo.value?.totp ? { code } : {}) });
      await enter();
    });
  }
  let pendingBot: string | null = null;
  let pendingNotificationSession: string | null = null;
  const pendingPath = "/__sw-pending-nav";
  const pageLoadAt = performance.timeOrigin;
  let navQueue = Promise.resolve();
  let lastTap = "", lastTapAt = 0;
  type Tap = ({ type: "open-bot"; workspaceId: string } | { type: "open-session"; key: string }) & { id?: string; at?: number };
  function validTap(data: Tap | null) {
    const id = data?.type === "open-bot" ? data.workspaceId : data?.type === "open-session" ? data.key : null;
    return typeof id === "string" && !!id.trim();
  }
  function routeNotification(data: Tap) {
    const bot = data.type === "open-bot";
    const id = bot ? data.workspaceId : data.key;
    // Focus and postMessage can arrive in either order, even across consecutive taps.
    const tap = data.id || (data.at ? `${data.at}:${data.type}:${id}` : "");
    if ((tap && tap === lastTap) || (data.at !== undefined && data.at < lastTapAt)) return;
    lastTap = tap;
    lastTapAt = data.at ?? Date.now();
    if (authenticated.value) {
      if (bot) openBot(id);
      else openSession(id);
    } else {
      pendingBot = bot ? id : null;
      pendingNotificationSession = bot ? null : id;
    }
  }
  function claimPendingNav(clearOnly = false) {
    // Serialize focus/visibility claims. URL navigation only supersedes pre-load taps.
    if (clearOnly) lastTapAt = Math.max(lastTapAt, pageLoadAt);
    navQueue = navQueue.then(async () => {
      if (typeof caches === "undefined") return;
      const cache = await caches.open("litepaseo-nav");
      let newest: (Tap & { at: number }) | undefined;
      for (const request of await cache.keys(pendingPath, { ignoreSearch: true })) {
        const response = await cache.match(request);
        if (!response) continue;
        const data = await response.json().catch(() => null);
        if (clearOnly) {
          if (Number.isFinite(data?.at) && data.at <= pageLoadAt) await cache.delete(request);
          continue;
        }
        if (!await cache.delete(request) || !Number.isFinite(data?.at) || !validTap(data)) continue;
        const age = Date.now() - data.at;
        if (age >= -5_000 && age <= 30_000 && (!newest || data.at >= newest.at)) newest = data;
      }
      if (newest) routeNotification(newest);
    }).catch(() => { /* Cache Storage is optional; discard unreadable entries. */ });
    return navQueue;
  }
  async function enter() {
    authenticated.value = true;
    error.value = "";
    onEnter();
    void api("/board")
      .then((b) => {
        if (authenticated.value && b && (!board.value.cards.length || (b.revision ?? 0) >= (board.value.revision ?? 0))) {
          board.value = b;
        }
      })
      .catch(() => {});
    void registerServiceWorker();
    // A notification tap opens /?session=<key>; select it once and clean the address.
    // A file link opened in a new tab adds &file= (or &dir=): open it once the session is shown.
    const search = new URLSearchParams(location.search);
    const urlBot = search.get("bot"), urlSession = search.get("session");
    const hasPendingPostLoad = !!(pendingBot || pendingNotificationSession) && lastTapAt > pageLoadAt;
    const hasUrlTarget = !!(urlBot || urlSession) && !hasPendingPostLoad;
    const bot = hasUrlTarget ? urlBot : pendingBot;
    const wanted = hasUrlTarget ? urlSession : pendingNotificationSession;
    void claimPendingNav(hasUrlTarget);
    pendingBot = null;
    pendingNotificationSession = null;
    if (bot) {
      if (location.search) history.replaceState(history.state, "", "/");
      openBot(bot);
    } else if (wanted) {
      const linked = parseFileLink("/" + location.search);
      if (location.search) history.replaceState(history.state, "", "/");
      openSession(wanted, linked && linked.kind !== "copy" ? linked : null);
    }
  }
  function onServiceWorkerMessage(event: MessageEvent) {
    const data = event.data;
    if (!validTap(data) || (data.at !== undefined && !Number.isFinite(data.at))) return;
    routeNotification(data);
    if (typeof data.id === "string" && data.id && typeof caches !== "undefined") {
      void caches.open("litepaseo-nav").then(cache => cache.delete(`${pendingPath}?id=${encodeURIComponent(data.id)}`)).catch(() => {});
    }
  }
  function onFocus() { void claimPendingNav(); }
  function onVisibilityChange() {
    if (document.visibilityState === "visible") void claimPendingNav();
  }
  navigator.serviceWorker?.addEventListener("message", onServiceWorkerMessage);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onFocus);
  onUnmounted(() => {
    navigator.serviceWorker?.removeEventListener("message", onServiceWorkerMessage);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", onFocus);
  });
  return { authInfo, authenticated, instanceName, instanceLabel, board, suggestionsReady, autoTitleReady, api, action, busy, error, loadAuth, login, signOut };
}
