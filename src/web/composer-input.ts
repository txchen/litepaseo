import { nextTick } from "vue";
import { expandBotLearnSlashPrompt } from "../shared/bot-prompt.ts";
import { expandGenUiSlashPrompt } from "../shared/genui-prompt.ts";

const BTW_SLASH = /^\/btw(?:\s+([\s\S]*))?$/;

export function parseBtwSlashPrompt(input: string): { matched: boolean; question: string } {
  const match = BTW_SLASH.exec(input.trim());
  if (!match) return { matched: false, question: "" };
  return { matched: true, question: (match[1] ?? "").trim() };
}

export function expandComposerSlashPrompt(input: string, isBot: boolean, hasGenUi: boolean) {
  const ui = expandGenUiSlashPrompt(input, hasGenUi);
  return isBot && !ui.expanded ? expandBotLearnSlashPrompt(input) : ui;
}

export function autosizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4)) + "px";
}

export function extractClipboardFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files);
  if (files.length) return files;
  return Array.from(data.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file);
}

export function insertTextAtSelection(
  el: HTMLTextAreaElement | null,
  current: string,
  inserted: string,
  setText: (value: string) => void,
  autosize: () => void,
) {
  const start = el?.selectionStart ?? current.length;
  const end = el?.selectionEnd ?? start;
  setText(current.slice(0, start) + inserted + current.slice(end));
  void nextTick(() => {
    if (!el) return;
    const at = start + inserted.length;
    el.setSelectionRange(at, at);
    autosize();
  });
}

export function insertDictatedText(
  el: HTMLTextAreaElement | null,
  current: string,
  text: string,
  setText: (value: string) => void,
  autosize: () => void,
) {
  const start = el && document.activeElement === el ? el.selectionStart : current.length;
  const end = el && document.activeElement === el ? el.selectionEnd : current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  setText(before + lead + text + after);
  void nextTick(() => {
    if (!el) return;
    el.focus();
    const at = (before + lead + text).length;
    el.setSelectionRange(at, at);
    autosize();
  });
}

export function shouldSubmitOnEnter(event: KeyboardEvent, coarsePointer: boolean, sendShortcut: string) {
  if (event.key !== "Enter" || event.isComposing) return false;
  const mod = event.metaKey || event.ctrlKey;
  const enterSends = !coarsePointer && sendShortcut === "enter" && !event.shiftKey;
  return enterSends || mod;
}
