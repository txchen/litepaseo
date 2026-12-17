import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { LoginSession, Store } from "./store.ts";

/** Sliding session lifetime: a device that keeps using the console stays signed in. */
export const SESSION_TTL_MS = 30 * 24 * 3600_000;
const TOUCH_INTERVAL_MS = 3600_000;
const TOTP_PERIOD_S = 30;
const TOTP_DIGITS = 6;
/** Only clients that know the access token can reach TOTP verification.
 * Code attempts have a persistent server-wide budget across IPs and restarts.
 * Exhausting it doubles the lockout from 15 minutes to at most 24 hours.
 */
const WINDOW_MS = 15 * 60_000;
const MAX_CODE_FAILURES_PER_CLIENT = 5;
const MAX_CODE_FAILURES_GLOBAL = 20;
const MAX_LOCK_MS = 24 * 3600_000;
const MAX_TOKEN_FAILURES_PER_CLIENT = 10;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(bytes: Uint8Array) {
  let bits = 0,
    value = 0,
    out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(text: string) {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0,
    value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("Invalid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (HMAC-SHA1, 30 s, 6 digits), the format every authenticator app supports. */
export function totp(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS;
  return String(code).padStart(TOTP_DIGITS, "0");
}

/** The time step a code matches within ±1 step of `now`, or null. */
export function matchTotp(secret: Buffer, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 1000 / TOTP_PERIOD_S);
  for (const step of [current, current - 1, current + 1]) {
    const expected = Buffer.from(totp(secret, step));
    if (timingSafeEqual(expected, Buffer.from(code))) return step;
  }
  return null;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** Compares digests, so neither the content nor the length of the secret leaks through timing. */
const equalSecret = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

export const MIN_TOKEN_LENGTH = 16;
export const MAX_TOKEN_LENGTH = 200;
const MIN_DISTINCT_CHARACTERS = 8;

export const generateToken = () => randomBytes(32).toString("hex");

export function tokenProblem(token: string) {
  if (token.length < MIN_TOKEN_LENGTH) return `The token needs at least ${MIN_TOKEN_LENGTH} characters.`;
  if (token.length > MAX_TOKEN_LENGTH) return `The token can have at most ${MAX_TOKEN_LENGTH} characters.`;
  // Printable ASCII without spaces: it must survive JSON bodies and HTTP headers unchanged.
  if (!/^[\x21-\x7e]+$/.test(token)) return "Use letters, digits and punctuation only (no spaces or other characters).";
  if (new Set(token).size < MIN_DISTINCT_CHARACTERS) return `Use at least ${MIN_DISTINCT_CHARACTERS} different characters.`;
  return null;
}

/** Replaces the token file in one step, readable only by its owner. */
export function writeTokenFile(path: string, token: string) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, token + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

/**
 * The current token from its file. Re-read when the file changes, so `litepaseo token set` and
 * `token rotate` take effect in a running server. A missing or unreadable file admits nobody.
 */
export function tokenFile(path: string) {
  let cached = { key: "", token: "" };
  return () => {
    try {
      const info = statSync(path);
      const key = `${info.ino}:${info.mtimeMs}:${info.size}`;
      if (key !== cached.key) cached = { key, token: readFileSync(path, "utf8").trim() };
      return cached.token;
    } catch {
      return "";
    }
  };
}

type Failures = { count: number; reset: number };
/** Distinct clients whose failures are tracked separately (bounds memory under a flood). */
const MAX_TRACKED_CLIENTS = 10_000;

export type LoginResult =
  | { ok: true; session: LoginSession; secret: string }
  | { ok: false; status: 401 | 429; retryAfter?: number };
export type BearerResult = { ok: true } | { ok: false; status: 401 | 429; retryAfter?: number };

/**
 * Login and sessions. A browser signs in once, with the access token and, when enabled, an authenticator code,
 * and receives an opaque session secret (stored only as a hash). Sessions are listed and
 * revocable; revoking one also drops the push subscriptions it registered.
 */
export class Auth {
  private readonly store: Store;
  private readonly token: () => string;
  private readonly codeFailures = new Map<string, Failures>();
  private readonly tokenFailures = new Map<string, Failures>();
  private global = { count: 0, reset: 0, lockMs: WINDOW_MS };
  private pendingTotp: { secret: string; sessionId: string; expires: number } | null = null;

  constructor(store: Store, token: string | (() => string)) {
    this.store = store;
    this.token = typeof token === "string" ? () => token : token;
    const saved = store.setting("totp_login_limit");
    if (saved) this.global = JSON.parse(saved);
    // Old versions issued sessions for a code alone. Invalidate them once.
    if (store.setting("auth_policy") !== "token-plus-totp-v1") {
      store.transaction(() => {
        if (this.totpEnabled()) store.revokeSessions();
        store.setSetting("auth_policy", "token-plus-totp-v1");
      });
    }
  }

  private tickets = new Map<string, { expires: number; requestId?: string }>();
  private generation = "";

  private syncTickets() {
    const generation = sha256(JSON.stringify([this.token(), this.store.setting("auth_generation")]));
    if (generation !== this.generation) this.tickets.clear();
    this.generation = generation;
  }

  discardTicket(ticket: string) {
    this.tickets.delete(sha256(ticket));
  }

  cancelTicket(requestId: string) {
    for (const [key, entry] of this.tickets) if (entry.requestId === requestId) this.tickets.delete(key);
  }

  issueTicket(now = performance.now(), requestId?: string) {
    this.syncTickets();
    if (this.totpEnabled()) return { error: "totp_required" } as const;
    for (const [key, expiry] of this.tickets) if (expiry.expires <= now) this.tickets.delete(key);
    if (this.tickets.size >= 16) return { error: "busy" } as const;
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(sha256(ticket), { expires: now + 30_000, requestId });
    return { ticket, expiresIn: 30 } as const;
  }

  exchangeTicket(ticket: string, client: string, label: string, monotonic: () => number = () => performance.now()) {
    return this.store.transaction(() => {
      this.syncTickets();
      if (this.totpEnabled()) return { ok: false, status: 403 } as const;
      const now = Date.now(), retryAfter = this.limited(client, false, now);
      if (retryAfter) return { ok: false, status: 429, retryAfter } as const;
      const key = sha256(ticket), expiry = this.tickets.get(key);
      const valid = expiry !== undefined && expiry.expires > monotonic();
      this.tickets.delete(key);
      if (!valid) {
        this.fail(client, false, now);
        return { ok: false, status: 401 } as const;
      }
      this.tokenFailures.delete(client);
      return this.createSession(label, now);
    });
  }

  totpEnabled() {
    return this.store.setting("totp_secret") !== null;
  }

  checkToken(token: string) {
    const expected = this.token();
    return !!expected && equalSecret(token, expected);
  }

  /**
   * A bearer token (scripts on this machine) authenticates without creating a session. It
   * draws on the same failure budget as sign-in, so it cannot be used to guess the token.
   */
  bearer(token: string, client: string, now = Date.now()): BearerResult {
    const limit = this.limited(client, false, now);
    if (limit) return { ok: false, status: 429, retryAfter: limit };
    if (!this.checkToken(token)) {
      this.fail(client, false, now);
      return { ok: false, status: 401 };
    }
    return { ok: true };
  }

  login(input: { token?: string; code?: string }, client: string, label: string, now = Date.now()): LoginResult {
    const tokenLimit = this.limited(client, false, now);
    if (tokenLimit) return { ok: false, status: 429, retryAfter: tokenLimit };
    // Never test or consume a code until the primary credential is valid.
    if (!input.token || !this.checkToken(input.token)) {
      this.fail(client, false, now);
      return { ok: false, status: 401 };
    }
    const totpSecret = this.store.setting("totp_secret");
    if (totpSecret) {
      const codeLimit = this.limited(client, true, now);
      if (codeLimit) return { ok: false, status: 429, retryAfter: codeLimit };
      const step = matchTotp(base32Decode(totpSecret), input.code ?? "", now);
      if (step === null || !this.store.advanceSetting("totp_last_step", step)) {
        this.fail(client, true, now);
        return { ok: false, status: 401 };
      }
      this.codeFailures.delete(client);
      this.resetCodeLimit();
    }
    this.tokenFailures.delete(client);
    return this.createSession(label, now);
  }

  private createSession(label: string, now: number) {
    const secret = randomBytes(32).toString("base64url");
    const session: LoginSession = {
      id: randomUUID(),
      secretHash: sha256(secret),
      label: label.slice(0, 120) || "Browser",
      created: now,
      lastSeen: now,
      expires: now + SESSION_TTL_MS,
    };
    this.store.addSession(session);
    return { ok: true, session, secret } as const;
  }

  /** Resolves a session secret; extends it (at most hourly) while it is in use. */
  verify(secret: string | undefined, now = Date.now()): LoginSession | null {
    return this.authenticate(secret, now)?.session ?? null;
  }
  /** Like verify; `renewed` says the expiry just moved, so the cookie must be reissued. */
  authenticate(secret: string | undefined, now = Date.now()): { session: LoginSession; renewed: boolean } | null {
    if (!secret || secret.length > 200) return null;
    const session = this.store.sessionBySecret(sha256(secret));
    if (!session || session.expires < now) return null;
    const renewed = now - session.lastSeen > TOUCH_INTERVAL_MS;
    if (renewed) {
      session.lastSeen = now;
      session.expires = now + SESSION_TTL_MS;
      this.store.touchSession(session.id, session.lastSeen, session.expires);
    }
    return { session, renewed };
  }

  /** Whether a session id is still valid; long-lived streams re-check this on heartbeat. */
  stillValid(sessionId: string, now = Date.now()) {
    const session = this.store.sessionById(sessionId);
    return !!session && session.expires >= now;
  }

  revoke(sessionId?: string) {
    this.store.revokeSessions(sessionId);
  }

  beginTotp(sessionId: string, now = Date.now()) {
    if (this.totpEnabled()) throw new Error("Disable the current authenticator before replacing it");
    const secret = base32Encode(randomBytes(20));
    this.pendingTotp = { secret, sessionId, expires: now + 10 * 60_000 };
    return {
      secret,
      uri: `otpauth://totp/LitePaseo?secret=${secret}&issuer=LitePaseo&algorithm=SHA1&digits=6&period=30`,
    };
  }

  confirmTotp(sessionId: string, code: string, now = Date.now()) {
    if (this.totpEnabled()) return false;
    const pending = this.pendingTotp;
    if (!pending || pending.sessionId !== sessionId || pending.expires < now) return false;
    const step = matchTotp(base32Decode(pending.secret), code, now);
    if (step === null) return false;
    this.store.transaction(() => {
      this.store.setSetting("totp_secret", pending.secret);
      this.store.setSetting("totp_last_step", String(step));
      // The enrolling session has now proved both factors; other token-only sessions have not.
      this.store.db.prepare("DELETE FROM push_subscriptions WHERE session_id<>?").run(sessionId);
      this.store.db.prepare("DELETE FROM sessions WHERE id<>?").run(sessionId);
      this.resetCodeLimit();
    });
    this.pendingTotp = null;
    return true;
  }

  disableTotp(code: string, now = Date.now()) {
    if (this.limited("settings", true, now)) return false;
    const secret = this.store.setting("totp_secret");
    const step = secret ? matchTotp(base32Decode(secret), code, now) : null;
    if (step === null || !this.store.advanceSetting("totp_last_step", step)) {
      this.fail("settings", true, now);
      return false;
    }
    this.store.setSetting("totp_secret", null);
    this.resetCodeLimit();
    return true;
  }

  private resetCodeLimit() {
    this.global = { count: 0, reset: 0, lockMs: WINDOW_MS };
    this.store.setSetting("totp_login_limit", JSON.stringify(this.global));
  }

  /**
   * The key a client's failures are counted under. Past MAX_TRACKED_CLIENTS distinct clients the
   * rest share one "overflow" entry, but only after expired entries are dropped: otherwise a
   * burst of clients long gone would push every new client into the shared lockout for good.
   */
  private slot(map: Map<string, Failures>, client: string, now: number) {
    if (map.has(client) || map.size < MAX_TRACKED_CLIENTS) return client;
    for (const [key, entry] of map) if (entry.reset <= now) map.delete(key);
    return map.size < MAX_TRACKED_CLIENTS ? client : "overflow";
  }

  private limited(client: string, usesCode: boolean, now: number) {
    if (usesCode && this.global.reset > now && this.global.count >= MAX_CODE_FAILURES_GLOBAL)
      return Math.ceil((this.global.reset - now) / 1000);
    const map = usesCode ? this.codeFailures : this.tokenFailures;
    const entry = map.get(this.slot(map, client, now));
    const max = usesCode ? MAX_CODE_FAILURES_PER_CLIENT : MAX_TOKEN_FAILURES_PER_CLIENT;
    if (entry && entry.reset > now && entry.count >= max) return Math.ceil((entry.reset - now) / 1000);
    return 0;
  }

  private fail(client: string, usesCode: boolean, now: number) {
    if (usesCode) {
      if (this.global.reset <= now) this.global.count = 0;
      this.global.count++;
      if (this.global.count === MAX_CODE_FAILURES_GLOBAL) {
        // Budget exhausted: lock, and make the next lock twice as long.
        this.global.reset = now + this.global.lockMs;
        this.global.lockMs = Math.min(this.global.lockMs * 2, MAX_LOCK_MS);
      } else if (this.global.reset <= now) this.global.reset = now + WINDOW_MS;
      this.store.setSetting("totp_login_limit", JSON.stringify(this.global));
    }
    const map = usesCode ? this.codeFailures : this.tokenFailures;
    client = this.slot(map, client, now);
    let entry = map.get(client);
    if (!entry || entry.reset <= now) map.set(client, (entry = { count: 0, reset: now + WINDOW_MS }));
    entry.count++;
  }
}
