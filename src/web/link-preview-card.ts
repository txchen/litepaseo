import { CITATION_TITLE_PREFIX } from "./codex-blocks.ts";
import { tildeHome } from "./format.ts";
import { normalizeToolPath, parseFileLink } from "./timeline-display.ts";

export const HOVER_PREVIEW_MEDIA = "(hover: hover) and (pointer: fine)";

interface Options {
  onShow?: () => void;
  root: HTMLElement;
  workspace: () => string;
  session: () => string | undefined;
  stat: (cwd: string, path: string) => Promise<{ exists: boolean; isDirectory: boolean; size: number | null }>;
  preview: (url: string) => Promise<{ title: string | null }>;
}

type Target = { anchor: HTMLAnchorElement; label: string; path: string; workspacePath?: string; url?: URL };
const elide = (text: string, max = 72) => text.length > max ? `${text.slice(0, max - 31)}…${text.slice(-30)}` : text;

function targetOf(anchor: HTMLAnchorElement, options: Options): Target | null {
  const href = anchor.getAttribute("href");
  const file = parseFileLink(href);
  const cwd = options.workspace();
  if (file) {
    const workspacePath = file.kind !== "copy" && file.session === options.session() && cwd ? file.path : undefined;
    if (file.kind !== "copy" && !workspacePath) return null;
    const path = workspacePath ? normalizeToolPath(workspacePath, cwd) ?? workspacePath : file.path;
    if (!path) return null;
    return { anchor, label: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path, path, workspacePath };
  }
  if (!href || !/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    if (url.username || url.password || url.origin === location.origin) return null;
    return { anchor, label: url.hostname, path: url.href, url };
  } catch {
    return null;
  }
}

function sizeLabel(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MiB`;
  return `${(size / 1024 ** 3).toFixed(1)} GiB`;
}

/** Only attached to the active desktop timeline. The card and network work are both lazy. */
export function attachLinkPreview(options: Options) {
  const { root } = options;
  let target: Target | null = null;
  let card: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let suspendedTitle: string | null = null;
  const linkAt = (node: EventTarget | null) => node instanceof Element
    ? node.closest<HTMLAnchorElement>(".row-assistant a[href]") : null;
  const inCard = (node: EventTarget | null) => !!card && node instanceof Node && card.contains(node);
  function dismiss() {
    clearTimeout(timer);
    if (!target) return;
    if (suspendedTitle !== null && !target.anchor.hasAttribute("title")) target.anchor.title = suspendedTitle;
    suspendedTitle = null;
    target = null;
    if (card) card.hidden = true;
    window.removeEventListener("scroll", dismiss, true);
    window.removeEventListener("resize", dismiss);
    document.removeEventListener("click", outsideClick, true);
    document.removeEventListener("keydown", keyDown);
  }
  function keyDown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    const visible = !!card?.isConnected;
    dismiss();
    if (visible) event.preventDefault();
  }
  function outsideClick(event: MouseEvent) {
    if (!inCard(event.target)) dismiss();
  }
  function leave() {
    if (!target) return;
    clearTimeout(timer);
    if (!card || card.hidden) dismiss();
    else timer = setTimeout(dismiss, 120);
  }
  function ensureCard() {
    if (card) return card;
    card = document.createElement("div");
    card.className = "link-hover-card";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", "Link preview");
    card.addEventListener("click", dismiss);
    card.addEventListener("pointerenter", (event) => { if (event.pointerType !== "touch") clearTimeout(timer); });
    card.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "touch" && linkAt(event.relatedTarget) !== target?.anchor) leave();
    });
    document.body.append(card);
    return card;
  }
  function show(item: Target) {
    if (item !== target || !root.contains(item.anchor)) return dismiss();
    const rect = item.anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return dismiss();
    // The file rewrites have native tooltips, which would otherwise cover the action buttons.
    const nativeTitle = item.anchor.getAttribute("title");
    if (nativeTitle && !nativeTitle.startsWith(CITATION_TITLE_PREFIX)) {
      suspendedTitle = nativeTitle;
      item.anchor.removeAttribute("title");
    }
    options.onShow?.();
    const panel = ensureCard();
    const title = document.createElement("strong");
    title.textContent = item.label;
    const detail = document.createElement("div");
    detail.className = "link-hover-detail";
    detail.textContent = elide(item.url ? item.path : tildeHome(item.path));
    const info = document.createElement("div");
    info.className = "link-hover-info";
    info.hidden = !item.url;
    if (item.url) {
      info.classList.add("is-loading");
      info.textContent = "Loading page title…";
    }
    const actions = document.createElement("div");
    actions.className = "link-hover-actions";
    const button = (label: string, action: () => void) => {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = label;
      node.addEventListener("click", () => { action(); dismiss(); });
      actions.append(node);
    };
    button(item.url ? "Copy link" : "Copy path", () => { void navigator.clipboard?.writeText(item.path).catch(() => {}); });
    if (item.url) button("Open", () => window.open(item.path, "_blank", "noopener,noreferrer"));
    else if (item.workspacePath) button("Open", () => item.anchor.click());
    panel.replaceChildren(title, info, detail, actions);
    panel.hidden = false;
    const position = () => {
      const { width, height } = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(6, Math.min(rect.left, window.innerWidth - width - 6))}px`;
      // Abut the link so the pointer can travel onto the card without crossing a gap.
      panel.style.top = `${rect.bottom + height <= window.innerHeight - 6 ? rect.bottom : Math.max(6, rect.top - height)}px`;
    };
    position();
    if (item.url) {
      void options.preview(item.path).catch(() => null).then((result) => {
        if (target !== item) return;
        if (!root.contains(item.anchor)) return dismiss();
        info.classList.remove("is-loading");
        info.hidden = !result?.title;
        info.textContent = result?.title ?? "";
        position();
      });
    } else if (item.workspacePath) {
      void options.stat(options.workspace(), item.workspacePath).catch(() => null).then((stat) => {
        if (target !== item) return;
        if (!root.contains(item.anchor)) return dismiss();
        if (!stat?.exists) return;
        info.textContent = stat.isDirectory ? "Directory" : stat.size !== null ? sizeLabel(stat.size) : "";
        info.hidden = !info.textContent;
        position();
      });
    }
  }
  function pointerOver(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const anchor = linkAt(event.target);
    if (!anchor || anchor === linkAt(event.relatedTarget)) return;
    if (anchor === target?.anchor) {
      if (card && !card.hidden) clearTimeout(timer);
      return;
    }
    dismiss();
    const item = targetOf(anchor, options);
    if (!item) return;
    target = item;
    timer = setTimeout(() => show(item), 350);
    window.addEventListener("scroll", dismiss, { capture: true, passive: true });
    window.addEventListener("resize", dismiss, { passive: true });
    document.addEventListener("click", outsideClick, true);
    document.addEventListener("keydown", keyDown);
  }
  function pointerOut(event: PointerEvent) {
    if (event.pointerType === "touch" || !target || linkAt(event.target) !== target.anchor) return;
    if (linkAt(event.relatedTarget) !== target.anchor && !inCard(event.relatedTarget)) leave();
  }
  root.addEventListener("pointerover", pointerOver, { passive: true });
  root.addEventListener("pointerout", pointerOut, { passive: true });
  function detach() {
    dismiss();
    card?.remove();
    root.removeEventListener("pointerover", pointerOver);
    root.removeEventListener("pointerout", pointerOut);
  }
  return { dismiss, detach };
}
