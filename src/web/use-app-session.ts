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
    const bot = pendingBot || search.get("bot");
    const wanted = pendingNotificationSession || search.get("session");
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
    if (event.data?.type === "open-bot" && event.data.workspaceId) {
      pendingNotificationSession = null;
      if (authenticated.value) openBot(event.data.workspaceId);
      else pendingBot = event.data.workspaceId;
      return;
    }
    if (event.data?.type !== "open-session") return;
    pendingBot = null;
    const key = String(event.data.key || "");
    if (!key) return;
    if (authenticated.value) openSession(key);
    else pendingNotificationSession = key;
  }
  navigator.serviceWorker?.addEventListener("message", onServiceWorkerMessage);
  onUnmounted(() => navigator.serviceWorker?.removeEventListener("message", onServiceWorkerMessage));
  return { authInfo, authenticated, instanceName, instanceLabel, board, suggestionsReady, autoTitleReady, api, action, busy, error, loadAuth, login, signOut };
}
