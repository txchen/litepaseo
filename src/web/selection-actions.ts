import { backtickFence } from "./markdown.ts";

export function formatSelectionQuote(text: string, code?: { language?: string }): string {
  const lines = text.replace(/\r\n?/g, "\n");
  if (!lines.trim()) return "";
  if (code) {
    const fence = backtickFence(lines, 3);
    const language = code.language?.trim() ?? "";
    return `${fence}${/^[\w+#.-]+$/.test(language) ? language : ""}\n${lines}${lines.endsWith("\n") ? "" : "\n"}${fence}`;
  }
  return lines.trim().split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n")
    .split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
}

const MESSAGE = ".row-assistant, .row-reasoning, .row-tool .tool-body, .row-user .bubble, .row-user .dispatch-card-body";
const EXCLUDED = "input, textarea, [contenteditable]:not([contenteditable='false']), .table-actions";
const CODE = "pre, .tool-pre, code, .terminal-output";

export function attachSelectionActions(timeline: HTMLElement, onAddToChat?: (quote: string) => void): () => void {
  const doc = timeline.ownerDocument;
  const win = doc.defaultView!;
  const visual = win.visualViewport;
  const listeners = new AbortController();
  const { signal } = listeners;
  const bar = doc.createElement("div");
  bar.className = "selection-actions";
  bar.hidden = true;
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Selected text actions");
  function button(label: string) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    bar.append(btn);
    return btn;
  }
  const copy = button("Copy");
  const add = onAddToChat ? button("Add to chat") : null;
  let current: { text: string; quote: string } | null = null;
  let feedback: ReturnType<typeof setTimeout> | undefined;
  function clearFeedback() {
    clearTimeout(feedback);
    copy.textContent = "Copy";
  }
  function hide() {
    if (!current) return;
    bar.hidden = true;
    current = null;
    clearFeedback();
  }
  function update() {
    const selection = doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return hide();
    const range = selection.getRangeAt(0);
    const endpoint = (node: Node) => node instanceof Element ? node : node.parentElement;
    const start = endpoint(range.startContainer), end = endpoint(range.endContainer);
    if (!start || !end || !timeline.contains(start) || !timeline.contains(end) ||
      !start.closest(MESSAGE) || !end.closest(MESSAGE) || start.closest(EXCLUDED) || end.closest(EXCLUDED)) return hide();
    const text = selection.toString();
    if (!text.trim()) return hide();
    const rect = range.getBoundingClientRect(), clip = timeline.getBoundingClientRect();
    const left = visual?.offsetLeft ?? 0, top = visual?.offsetTop ?? 0;
    const right = left + (visual?.width ?? win.innerWidth), bottom = top + (visual?.height ?? win.innerHeight);
    const visibleTop = Math.max(top, clip.top), visibleBottom = Math.min(bottom, clip.bottom);
    const visibleLeft = Math.max(left, clip.left), visibleRight = Math.min(right, clip.right);
    if (rect.bottom <= visibleTop || rect.top >= visibleBottom || rect.right <= visibleLeft || rect.left >= visibleRight) return hide();
    const surface = start.closest(CODE);
    const pre = surface?.closest("pre");
    const code = surface && (pre ?? surface).contains(end) ? { language: pre?.dataset.language } : undefined;
    const quote = formatSelectionQuote(text, code);
    if (text !== current?.text || quote !== current.quote) {
      clearFeedback();
      current = { text, quote };
    }
    if (!bar.isConnected) doc.body.append(bar);
    bar.hidden = false;
    const gap = 8;
    const { width, height } = bar.getBoundingClientRect();
    const center = (Math.max(visibleLeft, rect.left) + Math.min(visibleRight, rect.right)) / 2;
    const above = Math.max(visibleTop, rect.top) - gap - height;
    const y = above >= top + gap ? above : Math.min(visibleBottom, rect.bottom) + gap;
    bar.style.left = `${Math.max(left + gap, Math.min(center - width / 2, right - width - gap))}px`;
    bar.style.top = `${Math.max(top + gap, Math.min(y, bottom - height - gap))}px`;
  }
  // The action buttons must not take the native selection away before their click runs.
  bar.addEventListener("pointerdown", (event) => event.preventDefault(), { signal });
  copy.addEventListener("click", async () => {
    const clicked = current;
    if (!clicked) return;
    try {
      await win.navigator.clipboard.writeText(clicked.text);
      if (current !== clicked) return;
      clearFeedback();
      copy.textContent = "✓ Copied";
      feedback = setTimeout(clearFeedback, 1300);
    } catch { /* Clipboard can be denied. */ }
  }, { signal });
  add?.addEventListener("click", () => {
    if (!current) return;
    const quote = current.quote;
    doc.getSelection()?.removeAllRanges();
    hide();
    onAddToChat?.(quote);
  }, { signal });
  doc.addEventListener("selectionchange", update, { signal });
  doc.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !bar.contains(event.target)) hide();
  }, { signal, capture: true });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || bar.hidden) return;
    hide();
    event.preventDefault();
  }, { signal });
  // Capture also sees scroll events from the timeline and its nested scroll surfaces.
  win.addEventListener("scroll", hide, { signal, capture: true, passive: true });
  win.addEventListener("resize", hide, { signal, passive: true });
  visual?.addEventListener("scroll", hide, { signal, passive: true });
  visual?.addEventListener("resize", hide, { signal, passive: true });
  return () => { listeners.abort(); hide(); bar.remove(); };
}
