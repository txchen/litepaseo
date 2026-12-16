import type { ComputedRef, InjectionKey } from "vue";
import type { AgentSummary } from "../shared/wire.ts";

export const AUTO_TITLE: InjectionKey<ComputedRef<((agent: AgentSummary) => void) | null>> = Symbol();
