import type { MessageDeliveryMode } from "../shared/wire.ts";

// Only offer verified adapters: rejected steering can trigger an upstream interruption.
const nativeSteering = new Set(["claude", "codex", "opencode", "pi", "omp"]);
export function messageDeliveryModes(provider: string): MessageDeliveryMode[] {
  return nativeSteering.has(provider) ? ["queue", "steer", "interrupt"] : ["queue", "interrupt"];
}
