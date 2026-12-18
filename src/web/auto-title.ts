import type { ComputedRef, InjectionKey } from "vue";
import type { AgentSummary, BotThread } from "../shared/wire.ts";

export const AUTO_TITLE: InjectionKey<ComputedRef<((agent: AgentSummary, thread?: BotThread) => void) | null>> = Symbol();
