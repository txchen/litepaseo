import type { SlowOpenDiagnostic } from "../shared/wire.ts";

export const SLOW_OPEN_BUFFER_LIMIT = 20;

/** Bounded in-memory ring buffer for recent slow conversation open events. */
export class SlowOpenBuffer {
  private readonly items: SlowOpenDiagnostic[] = [];
  private readonly limit: number;

  constructor(limit = SLOW_OPEN_BUFFER_LIMIT) {
    this.limit = Math.max(1, limit);
  }

  push(entry: SlowOpenDiagnostic) {
    if (this.items.length >= this.limit) this.items.shift();
    this.items.push(entry);
  }

  /** Newest entries first. */
  recent(): SlowOpenDiagnostic[] {
    return [...this.items].reverse();
  }

  get size() {
    return this.items.length;
  }
}

/** Classify untrusted SDK failures without copying URLs, credentials or remote text into logs/UI. */
export function connectionProblem(value: unknown): { code: string; message: string } {
  const e = value as { reason?: unknown; failureCode?: unknown; message?: unknown; code?: unknown } | null;
  const text = [e?.reason, e?.failureCode, e?.message, e?.code].filter(v => typeof v === "string").join(" ").toLowerCase();
  if (/(daemon|host|public).?key.*(mismatch|changed|does not match)|changed.*(host|public).?key/.test(text)) return { code: "host_key_changed", message: "The daemon public key does not match the trusted host key. Verify the daemon identity before pairing again." };
  if (/e2ee|downgrade|protected.*(mode|security|handshake)|endpoint security handshake.*(fail|reject)|relay.*protected|security.*protected/.test(text)) return { code: "relay_security", message: "Relay encryption negotiation failed. Check that both ends support E2EE and use a fresh trusted pairing offer; do not disable encryption." };
  if (/password.required|password required/.test(text)) return { code: "password_required", message: "Authentication required. Add this host using a password-bearing connection URL or a pairing offer." };
  if (/incorrect.password|unauthorized|authentication|auth.failed|forbidden/.test(text)) return { code: "authentication_failed", message: "Authentication failed. Check the host credentials or create a new pairing offer." };
  if (/version|protocol|incompatible/.test(text)) return { code: "incompatible", message: "Protocol negotiation failed. Check the daemon and client versions." };
  if (/enotfound|eai_again|dns/.test(text)) return { code: "dns", message: "Host name could not be resolved. Check the address and DNS." };
  if (/econnrefused|connection refused/.test(text)) return { code: "refused", message: "Connection refused. Check that the daemon is running and the port is reachable." };
  if (/timed?.?out|timeout/.test(text)) return { code: "timeout", message: "Connection timed out. Check the network, tunnel and firewall." };
  if (/cert|tls|ssl/.test(text)) return { code: "tls", message: "Secure connection failed. Check the server certificate and TLS configuration." };
  return { code: "disconnected", message: "Connection lost. Check the daemon, network and connection settings." };
}
