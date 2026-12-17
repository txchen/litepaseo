import { markRaw, shallowRef, type Component } from "vue";

export const markstream = shallowRef<Component | null>(null);
let loading: Promise<void> | null = null;

export function loadMarkstream() {
  loading ??= import("./MarkdownMessage.vue")
    .then((module) => {
      markstream.value = markRaw(module.default);
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}
