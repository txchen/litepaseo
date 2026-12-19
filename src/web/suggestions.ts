import type { InjectionKey } from "vue";

export interface ComposerSuggestion {
  seqStart: number;
  seqEnd: number;
  text: string;
  risky: boolean;
  source: "native" | "plugin";
}

/** Commands, paths, links, credentials and destructive actions require editing before sending. */
export const RISKY_SUGGESTION = /[`$|<>]|(^|\s)[.~]?\/[\w.-]|https?:|www\.|\b(rm|sudo|delete|drop|remove|reset|force|push|deploy|publish|release|merge|token|password|passwd|secret|credential|api[ _-]?key|ssh)\b|删除|推送|部署|发布|密码|密钥|令牌/i;

/** Per-agent composer cache and actions for legacy next-input rows. */
export interface SuggestionContext {
  cache: Map<string, ComposerSuggestion>;
  predict(token: string): Promise<{ status: string; text: string }>;
  /** Put the text in the composer for editing. */
  use(text: string): void;
  /** Send it as the next message. */
  send(text: string): void;
  /** A ready suggestion; the newest one becomes the composer's Tab completion. */
  offer(seqStart: number, text: string, key?: string): void;
}

export const SUGGESTIONS: InjectionKey<SuggestionContext> = Symbol("litepaseo-suggestions");
