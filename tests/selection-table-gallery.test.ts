import assert from "node:assert/strict";
import test from "node:test";
import { formatSelectionQuote } from "../src/web/selection-actions.ts";
import { extractQuoteBody } from "../src/web/paste-links.ts";
import { tableCanvasSize, tableToMarkdown } from "../src/web/table-tools.ts";
import { clampPan, fitImage, resetZoom, zoomAtPoint } from "../src/web/image-zoom.ts";

test("formatSelectionQuote quotes prose and collapses long whitespace-only gaps", () => {
  assert.equal(formatSelectionQuote("\r\nFirst line  \r\n     \r\n\r\n\r\n  Indented second\r\n"), "> First line\n>\n>   Indented second");
  assert.equal(formatSelectionQuote(" \r\n\t "), "");
});

test("formatSelectionQuote retains code indentation, language, and internal backtick fences", () => {
  assert.equal(formatSelectionQuote("  line 1\r\n```\r\nline 3\r\n", { language: "c++" }), "````c++\n  line 1\n```\nline 3\n````");
  assert.equal(formatSelectionQuote("`echo`", {}), "```\n`echo`\n```");
  assert.equal(formatSelectionQuote("code", { language: "invalid`\n" }), "```\ncode\n```");
});

// Minimal DOM-shaped fixture for the pure serializer; Playwright covers actual rendered tables.
const text = (textContent: string) => ({ nodeType: 3, textContent });
const element = (tagName: string, ...childNodes: unknown[]) => ({
  nodeType: 1, tagName, childNodes,
  matches: (selector: string) => selector.split(", ").includes(tagName.toLowerCase()),
  getAttribute: () => null,
});
test("extractQuoteBody omits copy controls, table actions, and code headers from decorated quotes", (t) => {
  Object.defineProperty(globalThis, "Node", { configurable: true, value: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });
  t.after(() => { Reflect.deleteProperty(globalThis, "Node"); });
  const table = element("TABLE", element("TR", element("TD", text("Alpha"))));
  const wrapper = element("DIV", table);
  const codeWrap = element("DIV", element("PRE", element("CODE", text("const x = 1;"))));
  const clone = element("BLOCKQUOTE", element("P", text("Quoted table:")), wrapper, codeWrap);
  const controls = [
    { selector: ".quote-copy-btn", parent: clone, node: element("BUTTON", text("Copy")) },
    { selector: ".table-actions", parent: wrapper, node: element("DIV", ...["Copy MD", "Copy Markdown", "Add to chat"].map((label) => element("BUTTON", text(label)))) },
    { selector: ".chat-code-header", parent: codeWrap, node: element("DIV", element("SPAN", text("js")), element("BUTTON", text("Wrap")), element("BUTTON", text("Copy"))) },
  ];
  for (const { parent, node } of controls) parent.childNodes.unshift(node);
  const quote = { cloneNode: () => ({
    ...clone,
    querySelectorAll: (selector: string) => controls.filter((control) => selector.split(", ").includes(control.selector)).map(({ parent, node }) => ({
      remove: () => parent.childNodes.splice(parent.childNodes.indexOf(node), 1),
    })),
  }) } as unknown as HTMLElement;
  assert.equal(extractQuoteBody(quote), "Quoted table:\nAlpha\nconst x = 1;");
});

function tableFixture() {
  const row = (tag: string, fields: unknown[][]) => ({
    cells: fields.map((field, cellIndex) => ({ ...element(tag, ...field), cellIndex }) as unknown as HTMLTableCellElement),
  });
  const headers = [row("TH", [[text("Name")], [text("Value")], [text("Notes")]])];
  const body = [
    row("TD", [[text("Alpha")], [element("CODE", text("a`|b"))], [text("left | right"), element("BUTTON", text("Ignore"))]]),
    row("TD", [[text("Beta")], [text("1 | 2")], [text("Works"), element("BR"), text("again")]]),
    row("TD", [[text("Gamma")], [text("hidden")], [text("unselected")]]),
  ];
  const table = { rows: [...headers, ...body], tHead: { rows: headers } } as unknown as HTMLTableElement;
  return { table, headers, body, row };
}

test("tableToMarkdown renders GFM, escapes pipes in text and code, and excludes controls", () => {
  const { table } = tableFixture();
  assert.equal(tableToMarkdown(table), [
    "| Name | Value | Notes |", "| --- | --- | --- |", "| Alpha | ``a`\\|b`` | left \\| right |",
    "| Beta | 1 \\| 2 | Works<br>again |", "| Gamma | hidden | unselected |",
  ].join("\n"));
});

test("tableToMarkdown returns plain text for one cell and projects the selected rectangle with headers", () => {
  const { table, body } = tableFixture();
  assert.equal(tableToMarkdown(table, new Set([body[0].cells[1]])), "a`|b");
  assert.equal(tableToMarkdown(table, new Set([body[1].cells[2]])), "Works\nagain");
  assert.equal(tableToMarkdown(table, new Set(body.slice(0, 2).flatMap(({ cells }) => cells.slice(1)))), [
    "| Value | Notes |", "| --- | --- |", "| ``a`\\|b`` | left \\| right |", "| 1 \\| 2 | Works<br>again |",
  ].join("\n"));
  assert.equal(tableToMarkdown(table, new Set([body[0].cells[0], body[1].cells[2]])), [
    "| Name | Notes |", "| --- | --- |", "| Alpha |  |", "|  | Works<br>again |",
  ].join("\n"));
  assert.equal(tableToMarkdown(table, new Set()), "");
});

test("tableToMarkdown includes every thead row in a single GFM header line", () => {
  const { headers, body, row } = tableFixture();
  headers.push(row("TH", [[text("Item")], [text("Amount")], [text("Comment")]]));
  const table = { rows: [...headers, ...body], tHead: { rows: headers } } as unknown as HTMLTableElement;
  assert.match(tableToMarkdown(table, new Set(body[1].cells)), /^\| Name<br>Item \| Value<br>Amount \| Notes<br>Comment \|\n\| --- \| --- \| --- \|\n\| Beta/);
});

test("tableToMarkdown collapses prose but preserves repeated inline code spaces in full and selected tables", () => {
  const { headers, body, row } = tableFixture();
  const command = row("TD", [
    [text("Run \t  "), element("EM", text("  this")), text("  "), element("CODE", text("printf 'a  b'"))],
    [element("CODE", text("  "))],
    [text("Not selected")],
  ]);
  const table = { rows: [...headers, command, ...body], tHead: { rows: headers } } as unknown as HTMLTableElement;
  const commandLine = "| Run this `printf 'a  b'` | `  ` |";
  assert.equal(tableToMarkdown(table).split("\n")[2], `${commandLine} Not selected |`);
  assert.equal(tableToMarkdown(table, new Set(command.cells.slice(0, 2))), ["| Name | Value |", "| --- | --- |", commandLine].join("\n"));
});

test("tableCanvasSize honors the total pixel budget while preserving normal export scale", () => {
  assert.deepEqual(tableCanvasSize(8000, 8000, 2), { width: 4096, height: 4096 });
  assert.deepEqual(tableCanvasSize(8000, 2000, 3), { width: 8192, height: 2048 });
  assert.deepEqual(tableCanvasSize(100, 50, 1), { width: 200, height: 100 });
  assert.deepEqual(tableCanvasSize(100, 50, 3), { width: 300, height: 150 });
});

test("tableCanvasSize bounds the long axis and keeps the short axis at least one pixel", () => {
  assert.deepEqual(tableCanvasSize(100_000, 10, 2), { width: 16_384, height: 1 });
  assert.deepEqual(tableCanvasSize(10, 100_000, 2), { width: 1, height: 16_384 });
});

const viewport = { width: 800, height: 600 };
const geometry = { image: viewport, viewport };

test("fitImage preserves aspect ratio for wide, tall, and small pictures", () => {
  assert.deepEqual(fitImage({ width: 1600, height: 400 }, viewport), { width: 800, height: 200 });
  assert.deepEqual(fitImage({ width: 400, height: 1200 }, viewport), { width: 200, height: 600 });
  assert.deepEqual(fitImage({ width: 20, height: 30 }, viewport), { width: 20, height: 30 });
  assert.deepEqual(fitImage({ width: 0, height: 30 }, viewport), { width: 0, height: 0 });
});

test("zoomAtPoint keeps the focused image coordinate under the cursor or moved pinch midpoint", () => {
  const point = { x: 200, y: -100 };
  const doubled = zoomAtPoint(resetZoom(), 2, point, geometry);
  assert.deepEqual(doubled, { scale: 2, x: -200, y: 100 });
  assert.deepEqual(zoomAtPoint(doubled, 3, point, geometry, { x: 180, y: -70 }), { scale: 3, x: -420, y: 230 });
  assert.deepEqual(zoomAtPoint(doubled, 1, point, geometry), resetZoom());
});

test("zoomAtPoint respects 0.25× and 8×; clampPan centers undersized axes and bounds oversize axes", () => {
  const center = { x: 0, y: 0 };
  assert.deepEqual(zoomAtPoint(resetZoom(), 0.01, center, geometry), { scale: 0.25, x: 0, y: 0 });
  assert.deepEqual(zoomAtPoint(resetZoom(), 20, center, geometry), { scale: 8, x: 0, y: 0 });
  assert.deepEqual(clampPan({ scale: 2, x: 1000, y: -1000 }, geometry), { scale: 2, x: 400, y: -300 });
  assert.deepEqual(clampPan({ scale: 2, x: -1000, y: 1000 }, { viewport, image: { width: 100, height: 600 } }), { scale: 2, x: 0, y: 300 });
  assert.deepEqual(resetZoom(), { scale: 1, x: 0, y: 0 });
});
