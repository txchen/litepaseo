import type { TimelineItem } from "../shared/wire.ts";
import { toolContent } from "./block-content.ts";
import { parseReasoning } from "./reasoning-format.ts";
import { toolDisplay, toolStatus } from "./timeline-display.ts";

type Line = { text: string; kind?: string };

export function clipPreview(source: string | Line[]) {
  const lines: Line[] = [];
  let left = 1400;
  let truncated = typeof source === "string" && source.length > left;
  const input = typeof source === "string"
    ? source.slice(0, left).split("\n").map(text => ({ text })) : source;
  for (const line of input) {
    if (lines.length === 14 || left <= 0) {
      truncated = true;
      break;
    }
    if (line.text.length > left) truncated = true;
    lines.push({ ...line, text: line.text.slice(0, left) });
    left -= line.text.length + 1;
  }
  return { lines, truncated };
}

function preview(item: TimelineItem, cwd: string) {
  if (item.type === "reasoning") {
    const text = String(item.text ?? "");
    const body = parseReasoning(text.slice(0, 2000)).flatMap(s => [s.title, s.body]).filter(Boolean).join("\n");
    const result = clipPreview(body);
    result.truncated ||= text.length > 2000;
    return { ...result, title: "Reasoning", badge: "" };
  }
  const display = toolDisplay(item, cwd);
  const d = toolContent(item, display.kind);
  const body = d.diff.length
    ? [...d.error.slice(0, 1400).split("\n").filter(Boolean).map(text => ({ text, kind: "del" })), ...d.diff]
    : [d.command, d.output, d.error, d.input].filter(Boolean).join("\n") || display.summary;
  return {
    ...clipPreview(body),
    title: display.name, badge: [toolStatus(item), display.meta].filter(Boolean).join(" · "),
  };
}

export function attachRowPreview(
  root: HTMLElement, lookup: (seq: number, step: number) => TimelineItem | undefined,
  dismissLink: () => void, cwd: () => string,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let anchor: HTMLElement | undefined;
  let card: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nativeTitle: string | undefined;
  function keydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    if (card) event.preventDefault();
    dismiss();
  }
  function leave() {
    if (!card) return dismiss();
    clearTimeout(timer);
    timer = setTimeout(dismiss, 120);
  }
  function dismiss(event?: Event) {
    if (event?.type === "scroll" && card && event.target instanceof Node && card.contains(event.target)) return;
    if (!anchor) return;
    document.removeEventListener("keydown", keydown, true);
    window.removeEventListener("resize", dismiss);
    window.removeEventListener("scroll", dismiss, true);
    if (nativeTitle && !anchor.hasAttribute("title")) anchor.title = nativeTitle;
    nativeTitle = undefined;
    clearTimeout(timer);
    card?.remove();
    card = anchor = undefined;
  }
  function summary(target: EventTarget | null) {
    if (!(target instanceof Element) || target.closest("a,button")) return;
    return target.closest<HTMLElement>("details:is(.row-tool,.row-reasoning)[data-seq-start]:not([open]) > summary");
  }
  function show(row: HTMLElement, x: number) {
    const trigger = row.querySelector<HTMLButtonElement>(".line-details");
    if (!trigger || !root.contains(row) || !summary(row)) return dismiss();
    const rect = row.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return dismiss();
    const item = lookup(Number(row.parentElement!.dataset.seqStart), Number(row.parentElement!.dataset.step ?? 0));
    if (!item) return dismiss();
    const { title, badge, lines, truncated } = preview(item, cwd());
    if (!lines.some(line => line.text.trim())) return dismiss();
    dismissLink();
    const panel = card = document.createElement("div");
    panel.className = "row-hover-card";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "Block preview");
    const header = document.createElement("header");
    const icon = row.querySelector(".line-icon");
    if (icon) header.append(icon.cloneNode(true));
    const status = document.createElement("small");
    status.textContent = badge;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-sm btn-outline";
    button.textContent = "Open in details";
    button.onclick = () => { dismiss(); trigger.click(); };
    header.append(title, status, button);
    const body = document.createElement("pre");
    for (const line of lines) {
      const span = document.createElement("span");
      if (line.kind) span.className = "diff-" + line.kind;
      span.textContent = line.text + "\n";
      body.append(span);
    }
    panel.append(header, body);
    if (truncated) {
      const note = document.createElement("small");
      note.textContent = "Preview truncated";
      panel.append(note);
    }
    panel.onpointerenter = () => clearTimeout(timer);
    panel.onpointerleave = e => { if (summary(e.relatedTarget) !== row) leave(); };
    document.body.append(panel);
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = Math.max(6, Math.min(x - width / 2, innerWidth - width - 6)) + "px";
    panel.style.top = Math.max(6, rect.bottom + height < innerHeight - 6 ? rect.bottom : rect.top - height) + "px";
  }
  root.addEventListener("pointerover", e => {
    if (e.pointerType === "touch") return;
    const row = summary(e.target);
    if (!row) return;
    if (row === anchor) {
      if (card) clearTimeout(timer);
      return;
    }
    dismiss();
    anchor = row;
    nativeTitle = row.title;
    if (nativeTitle) row.removeAttribute("title");
    // Escape must work even while keyboard focus stays in the composer.
    document.addEventListener("keydown", keydown, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, { capture: true, passive: true });
    const x = e.clientX;
    timer = setTimeout(() => show(row, x), 450);
  }, { signal });
  root.addEventListener("pointerout", e => {
    if (anchor && summary(e.relatedTarget) !== anchor && !card?.contains(e.relatedTarget as Node | null)) leave();
  }, { signal });
  root.addEventListener("pointerdown", dismiss, { signal });
  root.addEventListener("toggle", e => { if (anchor?.parentElement === e.target) dismiss(); }, { signal, capture: true });
  signal.onabort = dismiss;
  return { dismiss, detach: () => controller.abort() };
}
