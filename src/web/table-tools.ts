import { backtickFence } from "./markdown.ts";

const TABLE_CONTROL = ".table-actions, .table-node__resize-handle, .quote-copy-btn, .typewriter-cursor, button, input, textarea, select, script, style";

type MarkdownWhitespace = { trailingSpace: boolean };
function proseText(text: string, markdown?: MarkdownWhitespace): string {
  if (!markdown || !text) return text;
  let collapsed = text.replace(/\s+/g, " ");
  if (markdown.trailingSpace && collapsed.startsWith(" ")) collapsed = collapsed.slice(1);
  if (collapsed) markdown.trailingSpace = collapsed.endsWith(" ");
  return collapsed.replace(/[\\|`*_[\]~]/g, "\\$&").replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}

function cellText(node: Node, markdown?: MarkdownWhitespace): string {
  if (node.nodeType === 3) return proseText(node.textContent ?? "", markdown);
  if (node.nodeType !== 1) return "";
  const el = node as HTMLElement;
  if (el.matches(TABLE_CONTROL)) return "";
  if (el.tagName === "BR") {
    if (!markdown) return "\n";
    markdown.trailingSpace = false;
    return "<br>";
  }
  if (el.tagName === "IMG") return proseText(el.getAttribute("alt") ?? "", markdown);
  if (markdown && el.tagName === "CODE") {
    // Markdown code spans normalize line endings, but retain consecutive spaces.
    const text = cellText(el).replace(/\r\n?|\n/g, " ");
    if (!text) return "";
    markdown.trailingSpace = false;
    const fence = backtickFence(text, 1);
    const padded = /^`|`$/.test(text) || (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text)) ? ` ${text} ` : text;
    return `${fence}${padded.replaceAll("|", "\\|")}${fence}`;
  }
  return Array.from(el.childNodes, (child) => cellText(child, markdown)).join("");
}

function headerRows(table: HTMLTableElement): HTMLTableRowElement[] {
  const headers = Array.from(table.tHead?.rows ?? []);
  const first = table.rows[0];
  return !headers.length && first?.cells[0]?.tagName === "TH" ? [first] : headers;
}

export function tableToMarkdown(table: HTMLTableElement, selectedCells?: ReadonlySet<HTMLTableCellElement>): string {
  const rows = Array.from(table.rows);
  const cells = selectedCells && rows.flatMap((row) => Array.from(row.cells).filter((cell) => selectedCells.has(cell)));
  if (cells?.length === 1) return cellText(cells[0]!).trim();
  if (!rows.length || cells?.length === 0) return "";
  const columnCount = rows.reduce((count, row) => Math.max(count, row.cells.length), 0);
  const columns = cells
    ? [...new Set(cells.map((cell) => cell.cellIndex))].sort((a, b) => a - b)
    : Array.from({ length: columnCount }, (_, i) => i);
  if (!columns.length) return "";
  const headers = headerRows(table);
  const text = (cell?: HTMLTableCellElement) => cell ? cellText(cell, { trailingSpace: false }).trim() : "";
  const line = (values: string[]) => `| ${values.join(" | ")} |`;
  // GFM has one header line: stack multiple HTML header rows within that line.
  const result = [line(columns.map((i) => headers.map((row) => text(row.cells[i])).join("<br>"))), line(columns.map(() => "---"))];
  for (const row of rows) {
    if (headers.includes(row) || (selectedCells && !Array.from(row.cells).some((cell) => selectedCells.has(cell)))) continue;
    result.push(line(columns.map((i) => {
      const cell = row.cells[i];
      return cell && (!selectedCells || selectedCells.has(cell)) ? text(cell) : "";
    })));
  }
  return result.join("\n");
}

export function canCopyElementImage(): boolean {
  return globalThis.isSecureContext === true && typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined" && (ClipboardItem.supports?.("image/png") ?? true);
}

const MAX_CANVAS_DIMENSION = 16_384;
const MAX_CANVAS_PIXELS = 16_777_216; // 64 MiB of RGBA pixels.

export function tableCanvasSize(width: number, height: number, devicePixelRatio: number) {
  const scale = Math.min(Math.max(2, devicePixelRatio), MAX_CANVAS_DIMENSION / Math.max(width, height),
    Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

// Only paint/layout styles; in particular, do not copy the outlines used for selection.
const IMAGE_STYLES = ["display", "box-sizing", "width", "height", "padding", "margin", "border", "border-top", "border-right", "border-bottom",
  "border-left", "border-radius", "border-collapse", "border-spacing", "table-layout", "color", "background-color", "font-family", "font-size",
  "font-weight", "font-style", "line-height", "text-align", "vertical-align", "white-space", "overflow-wrap", "text-decoration", "direction"];

async function renderTablePng(table: HTMLTableElement, selectedRows?: ReadonlySet<HTMLTableRowElement>): Promise<Blob> {
  const doc = table.ownerDocument, win = doc.defaultView!;
  const headers = headerRows(table);
  const keepRow = (row: HTMLTableRowElement) => !selectedRows || headers.includes(row) || selectedRows.has(row);
  // Copy computed styles before detaching from the live theme. Images inside an SVG image
  // can't load external resources, so retain their alt text rather than exporting broken icons.
  function clone(node: Node): Node | null {
    if (node.nodeType === 3) return doc.createTextNode(node.textContent ?? "");
    if (!(node instanceof HTMLElement) || node.matches(TABLE_CONTROL)) return null;
    if (node instanceof HTMLTableRowElement && node.closest("table") === table && !keepRow(node)) return null;
    if (node.tagName === "IMG") return doc.createTextNode(node.getAttribute("alt") ?? "");
    const copy = doc.createElement(node.localName);
    for (const attr of ["colspan", "rowspan", "span", "dir"]) {
      const value = node.getAttribute(attr);
      if (value !== null) copy.setAttribute(attr, value);
    }
    const style = win.getComputedStyle(node);
    for (const name of IMAGE_STYLES) copy.style.setProperty(name, style.getPropertyValue(name));
    for (const child of Array.from(node.childNodes)) {
      const cloned = clone(child);
      if (cloned) copy.append(cloned);
    }
    return copy;
  }
  const width = table.offsetWidth;
  const tableStyle = win.getComputedStyle(table);
  const height = selectedRows ? Math.ceil(Array.from(table.rows).reduce((sum, row) =>
    sum + (keepRow(row) ? row.getBoundingClientRect().height : 0),
  (parseFloat(tableStyle.borderTopWidth) || 0) + (parseFloat(tableStyle.borderBottomWidth) || 0))) : table.offsetHeight;
  if (!width || height <= 0) throw new Error("The table is not visible");
  const copy = clone(table) as HTMLTableElement;
  const padding = 20;
  Object.assign(copy.style, {
    width: `${width}px`, height: "auto", margin: "0", boxShadow: "0 4px 12px rgba(0,0,0,0.24)",
  });
  if (copy.style.backgroundColor === "rgba(0, 0, 0, 0)" || !copy.style.backgroundColor)
    copy.style.backgroundColor = tableStyle.getPropertyValue("--surface-0").trim() || "white";
  const wrapper = doc.createElement("div");
  wrapper.style.padding = `${padding}px`;
  wrapper.append(copy);
  const w = width + padding * 2, h = height + padding * 2;
  const { width: pixelsWide, height: pixelsHigh } = tableCanvasSize(w, h, win.devicePixelRatio);
  const html = new XMLSerializer().serializeToString(wrapper);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelsWide}" height="${pixelsHigh}" viewBox="0 0 ${w} ${h}"><foreignObject width="100%" height="100%">${html}</foreignObject></svg>`;
  const image = new Image();
  // A data URL keeps the foreignObject canvas origin-clean in Chromium and is allowed by CSP.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = doc.createElement("canvas");
  canvas.width = pixelsWide;
  canvas.height = pixelsHigh;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("PNG encoding failed")), "image/png"));
}

export async function copyTableAsPng(table: HTMLTableElement, options: { selectedRows?: ReadonlySet<HTMLTableRowElement> } = {}): Promise<void> {
  if (!canCopyElementImage()) throw new Error("PNG clipboard is unavailable");
  // Pass the pending Blob to ClipboardItem so write() still runs in the click activation.
  const png = renderTablePng(table, options.selectedRows);
  void png.catch(() => {}); // write() can itself reject before asking for the Blob.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

type TableOptions = { onAddToChat?: (markdown: string) => void };
type TableTools = { sync: () => void; dismiss: () => void; destroy: () => void };
const decorated = new WeakMap<HTMLElement, Map<HTMLTableElement, TableTools>>();
let activeTable: { wrapper: HTMLElement; dismiss: () => void } | null = null;

export function dismissTableTools(container: HTMLElement | null): void {
  if (activeTable && container?.contains(activeTable.wrapper)) activeTable.dismiss();
}

function decorate(table: HTMLTableElement, options: TableOptions): TableTools {
  const doc = table.ownerDocument;
  const parent = table.parentElement!;
  // Use the fallback and Markstream wrappers in place; Vue owns their table children.
  const wrapped = parent.matches(".table-wrap, .table, .table-node-wrapper");
  const wrapper = wrapped ? parent : doc.createElement("div");
  if (!wrapped) { table.before(wrapper); wrapper.append(table); }
  const hadClass = wrapper.classList.contains("table-wrap");
  wrapper.classList.add("table-wrap");
  const controls = doc.createElement("div");
  controls.className = "table-actions";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Table actions");
  wrapper.prepend(controls);
  const listeners = new AbortController();
  const { signal } = listeners;
  const ownTabIndex = !wrapper.hasAttribute("tabindex");
  function updateEdges() {
    const { scrollLeft, scrollWidth, clientWidth } = wrapper;
    const overflow = scrollWidth > clientWidth + 1;
    if (ownTabIndex && overflow !== wrapper.hasAttribute("tabindex")) {
      if (overflow) wrapper.tabIndex = 0;
      else wrapper.removeAttribute("tabindex");
    }
    wrapper.toggleAttribute("data-scroll-left", scrollLeft > 1);
    wrapper.toggleAttribute("data-scroll-right", scrollWidth - clientWidth - scrollLeft > 1);
  }
  wrapper.addEventListener("scroll", updateEdges, { passive: true, signal });
  const observer = new ResizeObserver(entries => {
    updateEdges();
    // The toolbar can wrap when more actions are revealed or the pane narrows.
    const toolbar = entries.find(entry => entry.target === controls);
    if (toolbar) wrapper.style.setProperty("--toolbar-height", toolbar.contentRect.height + "px");
  });
  observer.observe(controls);
  observer.observe(wrapper);
  observer.observe(table);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (ownTabIndex) wrapper.removeAttribute("tabindex");
    wrapper.style.removeProperty("--toolbar-height");
    wrapper.removeAttribute("data-scroll-left");
    wrapper.removeAttribute("data-scroll-right");
  });
  let outside: AbortController | undefined;
  let tracking: AbortController | undefined;
  let selected = new Set<HTMLTableCellElement>();
  let feedback: ReturnType<typeof setTimeout> | undefined;
  let resetFeedback: (() => void) | undefined;
  const actions = doc.createElement("div");
  actions.className = "table-extra-actions";
  actions.hidden = true;
  let previousDrag = false;

  function button(parent: HTMLElement, label: string, run: (button: HTMLButtonElement) => void) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.addEventListener("click", () => run(btn), { signal });
    parent.append(btn);
    return btn;
  }
  async function copy(btn: HTMLButtonElement, operation: () => Promise<void>) {
    let message = "Copied";
    try { await operation(); } catch { message = "Copy failed"; }
    if (signal.aborted || !btn.isConnected || btn.parentElement?.hidden) return;
    resetFeedback?.();
    const label = btn.textContent;
    btn.textContent = message;
    resetFeedback = () => { clearTimeout(feedback); btn.textContent = label; resetFeedback = undefined; };
    feedback = setTimeout(resetFeedback, 1400);
  }
  const markdown = () => tableToMarkdown(table, selected.size ? selected : undefined);
  const writeText = (text: string) => navigator.clipboard.writeText(text);
  const quickCopy = button(controls, "Copy MD", (btn) => void copy(btn, () => writeText(tableToMarkdown(table))));
  const menu = button(controls, "⋯", () => actions.hidden ? showActions() : dismiss());
  menu.setAttribute("aria-label", "More table actions");
  menu.setAttribute("aria-expanded", "false");
  const copyMarkdown = button(actions, "Copy Markdown", (btn) => void copy(btn, () => writeText(markdown())));
  if (canCopyElementImage()) button(actions, "Copy PNG", (btn) => void copy(btn, () => copyTableAsPng(table, {
    selectedRows: selected.size ? new Set(Array.from(selected, (cell) => cell.parentElement as HTMLTableRowElement)) : undefined,
  })));
  if (options.onAddToChat) button(actions, "Add to chat", () => {
    const text = markdown();
    dismiss();
    if (text) options.onAddToChat?.(text);
  });
  controls.append(actions);

  function showActions() {
    if (activeTable?.wrapper !== wrapper) activeTable?.dismiss();
    activeTable = { wrapper, dismiss };
    actions.hidden = false;
    menu.setAttribute("aria-expanded", "true");
    quickCopy.hidden = selected.size > 0;
    menu.hidden = selected.size > 0;
    copyMarkdown.textContent = selected.size ? "Copy selected" : "Copy Markdown";
    if (outside) return;
    outside = new AbortController();
    const signal = outside.signal;
    doc.addEventListener("pointerdown", (event) => {
      if (event.target instanceof Node && !wrapper.contains(event.target)) dismiss();
    }, { capture: true, signal });
    doc.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const restore = controls.contains(doc.activeElement);
      dismiss();
      if (restore) menu.focus({ preventScroll: true });
    }, { signal });
  }
  function highlight(next: Set<HTMLTableCellElement>) {
    resetFeedback?.();
    for (const cell of selected) if (!next.has(cell)) cell.classList.remove("table-cell-selected");
    for (const cell of next) if (!selected.has(cell)) cell.classList.add("table-cell-selected");
    selected = next;
  }
  function stopDrag() {
    tracking?.abort();
    tracking = undefined;
    table.classList.remove("table-dragging");
  }
  function dismiss() {
    stopDrag();
    highlight(new Set());
    actions.hidden = true;
    menu.hidden = quickCopy.hidden = false;
    menu.setAttribute("aria-expanded", "false");
    outside?.abort();
    outside = undefined;
    if (activeTable?.wrapper === wrapper) activeTable = null;
  }
  function cellAt(target: EventTarget | null) {
    if (!(target instanceof Element) || target.closest("a, img, button, input, textarea, [contenteditable]")) return null;
    const cell = target.closest<HTMLTableCellElement>("td, th");
    return cell?.closest("table") === table ? cell : null;
  }
  const rowOf = (cell: HTMLTableCellElement) => cell.parentElement as HTMLTableRowElement;
  function select(cells: Set<HTMLTableCellElement>) {
    highlight(cells);
    if (cells.size) showActions();
    else dismiss();
  }
  table.addEventListener("click", (event) => {
    const cell = cellAt(event.target);
    if (!cell || previousDrag) return;
    if (event.detail > 1) return dismiss(); // Let the native double-click select a word.
    if (event.metaKey || event.ctrlKey) {
      const row = Array.from(rowOf(cell).cells);
      const next = new Set(selected);
      const remove = row.every((cell) => selected.has(cell));
      for (const cell of row) { if (remove) next.delete(cell); else next.add(cell); }
      select(next);
    } else if (doc.getSelection()?.isCollapsed !== false) {
      select(selected.size === 1 && selected.has(cell) ? new Set() : new Set([cell]));
    }
  }, { signal });
  table.addEventListener("dragstart", (event) => {
    // A previous native word selection must not turn a cell-range gesture into a text drop.
    if (tracking) event.preventDefault();
  }, { signal });
  table.addEventListener("pointerdown", (event) => {
    previousDrag = false;
    const start = cellAt(event.target);
    if (!start || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    // On touch, tap an anchor cell first. The rest of the table retains native scrolling.
    if (event.pointerType === "touch" && !selected.has(start)) return;
    stopDrag();
    tracking = new AbortController();
    const signal = tracking.signal;
    const pointer = event.pointerId;
    let last = start;
    const win = doc.defaultView!;
    win.addEventListener("pointermove", (event) => {
      if (event.pointerId !== pointer || !event.buttons) return;
      const hit = doc.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLTableCellElement>("td, th");
      if (!hit || hit === last || hit.closest("table") !== table) return;
      last = hit;
      previousDrag = true;
      table.classList.add("table-dragging");
      doc.getSelection()?.removeAllRanges();
      const rowA = rowOf(start).rowIndex, rowB = rowOf(hit).rowIndex;
      const colA = Math.min(start.cellIndex, hit.cellIndex), colB = Math.max(start.cellIndex, hit.cellIndex);
      const range = new Set<HTMLTableCellElement>();
      for (let i = Math.min(rowA, rowB); i <= Math.max(rowA, rowB); i++) {
        const cells = table.rows[i]?.cells;
        for (let j = colA; cells && j <= colB && j < cells.length; j++) range.add(cells[j]!);
      }
      select(range);
    }, { signal });
    const finish = (event: PointerEvent) => { if (event.pointerId === pointer) stopDrag(); };
    win.addEventListener("pointerup", finish, { signal });
    win.addEventListener("pointercancel", finish, { signal });
    win.addEventListener("blur", stopDrag, { signal });
  }, { signal });
  return {
    sync() {
      if (Array.from(selected).some((cell) => !table.contains(cell))) dismiss();
    },
    dismiss,
    destroy() {
      dismiss();
      listeners.abort();
      controls.remove();
      if (!hadClass) wrapper.classList.remove("table-wrap");
      if (!wrapped && table.parentElement === wrapper) wrapper.replaceWith(table);
    },
  };
}

/** Decorate existing tables without replacing their nodes; call again after Markdown updates. */
export function attachTableTools(container: HTMLElement, options: TableOptions = {}): Pick<TableTools, "dismiss" | "destroy"> | undefined {
  const found = container.querySelectorAll("table");
  let tables = decorated.get(container);
  if (!tables) {
    if (!found.length) return;
    tables = new Map();
    decorated.set(container, tables);
  }
  for (const [table, tools] of tables) {
    if (container.contains(table)) tools.sync();
    else { tools.destroy(); tables.delete(table); }
  }
  for (const table of Array.from(found)) {
    if (!tables.has(table)) tables.set(table, decorate(table, options));
  }
  return {
    dismiss() { for (const tools of tables.values()) tools.dismiss(); },
    destroy() {
      for (const tools of tables.values()) tools.destroy();
      tables.clear();
      if (decorated.get(container) === tables) decorated.delete(container);
    },
  };
}
