import test from "node:test";
import assert from "node:assert/strict";
import { hasGenUiTemplateFence } from "../src/web/genui-blocks.ts";
import { splitAssistantContent } from "../src/web/structured-content.ts";
import { parseGenUiTemplate } from "../src/web/genui-templates.ts";

test("app metadata accepts both orders and quotes without reading attributes inside a title", () => {
  for (const attrs of ['template="gallery" title="A & B"', "title='A & B' TEMPLATE = 'Gallery'"]) {
    assert.deepEqual(splitAssistantContent("```app " + attrs + "\n{}\n```"), [
      { type: "genui", template: "gallery", title: "A & B", code: "{}", closed: true },
    ]);
  }
  assert.deepEqual(splitAssistantContent(`~~~app title="try template='fake'"\n<div>OK</div>\n~~~`), [
    { type: "genui", title: "try template='fake'", code: "<div>OK</div>", closed: true },
  ]);
  assert.deepEqual(splitAssistantContent('```app template=""\n<script>'), [
    { type: "genui", template: "", title: "", code: "<script>", closed: false },
  ]);
});

test("only template app fences count as v3 assistant history", () => {
  assert.equal(hasGenUiTemplateFence('Intro\n```app title="Raw"\ntemplate="gallery"\n```'), false);
  assert.equal(hasGenUiTemplateFence(`~~~app title="try template='fake'"\n~~~`), false);
  assert.equal(hasGenUiTemplateFence('Intro\n```app title="A" template = "gallery"\n{}\n```'), true);
  assert.equal(hasGenUiTemplateFence("  ~~~app TEMPLATE='steps'"), true);
});

test("templates normalize optional fields, keep text inert and default choices to draft", () => {
  const choices = parseGenUiTemplate("choices", '{"options":[{"label":"<b>A</b>","selected":true,"tags":"  ","pros":"  Fast  "}]}');
  assert.equal(choices.name, "choices");
  assert.equal(choices.multi, false);
  assert.equal(choices.submitMode, "draft");
  assert.equal(choices.options[0].label, "<b>A</b>");
  assert.deepEqual(choices.options[0].tags, []);
  assert.deepEqual(choices.options[0].pros, ["Fast"]);
  const step = parseGenUiTemplate("steps", '{"steps":[{"title":"Start","refs":"  "}]}').steps?.[0];
  assert.equal(step?.status, "pending");
  assert.equal(step?.expandable, false);
  const metrics = parseGenUiTemplate("metrics", '{"bars":[{"label":"A","value":0.2},{"label":"B","value":0.5}]}');
  assert.equal(metrics.max, 0.5);
});

test("templates never bind arbitrary URLs to gallery images or choice thumbnails", () => {
  const items = ["lp-image:///tmp/a%20b.png", "lp-image://C:/cover.webp", "lp-image://a.svg", "lp-image://%2F%2Fhost/a.png",
    "https://host/a.png", "lp-image://http://host/x.png", "data:image/png,hi", "lp-image://bad%ZZ.png"].map(src => ({ src, label: "A" }));
  const gallery = parseGenUiTemplate("gallery", JSON.stringify({ items }));
  assert.equal(gallery.mode, "tabs");
  const expected = ["/tmp/a b.png", "C:/cover.webp", null, null, null, null, null, null];
  assert.deepEqual(gallery.items?.map(i => i.path), expected);
  const choices = parseGenUiTemplate("choices", JSON.stringify({ options: items }));
  assert.deepEqual(choices.options?.map(i => i.path), expected);
});

test("unknown, malformed and oversized specs fail closed, including nested data and ambiguous actions", () => {
  for (const [name, code] of [
    ["constructor", "{}"], ["steps", "{"], ["choices", "null"], ["gallery", '{"items":[null]}'],
    ["gallery", '{"mode":"compare","items":[{"src":"lp-image://a.png"}]}'],
    ["choices", '{"options":[{"label":{"toString":0}}]}'], ["steps", '{"steps":[{"title":"a","refs":[{}]}]}'],
    ["metrics", '{"bars":[{"label":"X","value":1e999}]}'], ["metrics", '{"table":{"columns":["A"],"rows":[[{}]]}}'],
    ["steps", '{"steps":[{"title":"A"}],"actions":[{"label":"go","send":"x","draft":"y"}]}'],
    ["choices", JSON.stringify({ options: Array(101).fill({ label: "X" }) })],
  ]) assert.ok(parseGenUiTemplate(name, code).error, name);
});
