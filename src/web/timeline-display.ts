import type { InjectionKey, Ref, ShallowRef } from "vue";
import type { BotCompactionRecord, BotDispatch, BotDispatchEvent, BotThreadScheduleRun, ProviderSubagent, RewindMode } from "../shared/wire.ts";

export interface TimelineContext {
  base: string;
  cwd: string;
  session?: string;
  workspace?: string;
  localHost?: boolean;
  rewindModes?: RewindMode[];
  rewinding?: Ref<boolean>;
  rewind?: (messageId: string, text: string, mode: RewindMode) => void;
  subagents?: ShallowRef<ProviderSubagent[]>;
  openSubagent?: (id: string) => void;
  dispatches?: ShallowRef<BotDispatch[]>;
  scheduleRuns?: ShallowRef<ReadonlyMap<string, BotThreadScheduleRun>>;
  compactions?: ShallowRef<ReadonlyMap<string, BotCompactionRecord>>;
  loadDispatchEvent?: (id: string, messageId: string, reports: boolean) => Promise<BotDispatchEvent>;
  openDispatch?: (key: string) => void;
}
export const TIMELINE_CONTEXT: InjectionKey<ShallowRef<TimelineContext>> = Symbol("litepaseo-timeline");

export * from "./timeline-tools.ts";
export * from "./timeline-time.ts";
export * from "./timeline-links.ts";
