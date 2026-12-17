import { watch, type Ref } from "vue";
import type { TimelineItem } from "../shared/wire.ts";
import type { Api } from "./use-api.ts";
import type { TimelineContext } from "./timeline-display.ts";
import { prefs } from "./preferences.ts";
import { attachSelectionActions } from "./selection-actions.ts";
import { dismissTableTools } from "./table-tools.ts";
import { attachLinkPreview, HOVER_PREVIEW_MEDIA } from "./link-preview-card.ts";

export function useTimelineActions({ timelineElement, context, isTimelineVisible, api, hostId, lookup, addToChat }: {
  timelineElement: Ref<HTMLElement | null>;
  context: Ref<TimelineContext>;
  isTimelineVisible: () => boolean;
  api: Api;
  hostId: () => string;
  lookup: (seq: number, step: number) => TimelineItem | undefined;
  addToChat?: (text: string) => void;
}) {
  let detachSelection: (() => void) | undefined;
  let detachPreview: (() => void) | undefined;
  let dismissRow: (() => void) | undefined;
  let hoverMedia: MediaQueryList | undefined;
  function syncHoverPreviews() {
    const enabled = prefs.linkHoverPreviews && timelineElement.value && isTimelineVisible();
    if (!enabled) {
      hoverMedia?.removeEventListener("change", syncHoverPreviews);
      hoverMedia = undefined;
    } else if (!hoverMedia) {
      hoverMedia = window.matchMedia(HOVER_PREVIEW_MEDIA);
      hoverMedia.addEventListener("change", syncHoverPreviews);
    }
    if (!hoverMedia?.matches || !timelineElement.value) {
      detachPreview?.();
      detachPreview = undefined;
      return;
    }
    if (detachPreview) return;
    const root = timelineElement.value;
    const links = attachLinkPreview({
      onShow: () => dismissRow?.(),
      root,
      workspace: () => context.value.workspace || context.value.cwd,
      session: () => context.value.session,
      stat: (cwd, path) => api(`/hosts/${encodeURIComponent(hostId())}/fs/stat?` + new URLSearchParams({ cwd, path })),
      preview: (url) => api("/link-preview?" + new URLSearchParams({ url })),
    });
    let detachRows: (() => void) | undefined;
    function cleanup() {
      links.detach();
      detachRows?.();
      dismissRow = undefined;
    }
    detachPreview = cleanup;
    void import("./row-hover-preview.ts").then(({ attachRowPreview }) => {
      if (detachPreview !== cleanup) return;
      const rows = attachRowPreview(root, lookup, links.dismiss, () => context.value.cwd);
      detachRows = rows.detach;
      dismissRow = rows.dismiss;
    }).catch(() => {});
  }
  function hideTimelineActions() {
    detachSelection?.();
    detachSelection = undefined;
    dismissTableTools(timelineElement.value);
    detachPreview?.();
    detachPreview = undefined;
    hoverMedia?.removeEventListener("change", syncHoverPreviews);
    hoverMedia = undefined;
  }
  function showTimelineActions() {
    if (!timelineElement.value || !isTimelineVisible()) return;
    detachSelection ??= attachSelectionActions(timelineElement.value, addToChat);
    syncHoverPreviews();
  }
  watch(timelineElement, () => {
    hideTimelineActions();
    showTimelineActions();
  }, { flush: "post" });
  watch(() => prefs.linkHoverPreviews, syncHoverPreviews);

  return { hideTimelineActions, showTimelineActions, dismissRow: () => dismissRow?.() };
}
