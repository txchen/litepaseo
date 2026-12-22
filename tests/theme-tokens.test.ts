import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const web = new URL("../src/web/", import.meta.url).pathname;
const repo = new URL("../", import.meta.url).pathname;
const tokens = readFileSync(join(web, "styles/tokens.css"), "utf8");

/** The declarations of the first block opened by `opener`, comments dropped, in source order. */
function block(css: string, opener: string): string[] {
  const start = css.indexOf(opener);
  assert.ok(start >= 0, `missing ${opener}`);
  const body = css.slice(start + opener.length, css.indexOf("}", start));
  return body
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(";")
    .map((d) => d.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

function tokenMap(decls: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const decl of decls) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const key = decl.slice(0, colon).trim();
    if (key.startsWith("--")) map.set(key, decl.slice(colon + 1).trim());
  }
  return map;
}

test("the explicit dark theme and the system dark theme set the same tokens", () => {
  const explicit = block(tokens, ':root[data-theme="dark"] {');
  const system = block(tokens, ':root:not([data-theme="light"]) {');
  assert.ok(explicit.length > 30);
  assert.deepEqual(system, explicit);
});

test("theme presets only set tokens the stylesheet defines, and every token is used", () => {
  const defined = new Set(tokenMap(block(tokens, ":root {")).keys());
  const theme = readFileSync(join(web, "theme.ts"), "utf8");
  for (const [, name] of theme.matchAll(/"(--[a-z0-9-]+)":/g)) assert.ok(defined.has(name), `${name} is set by a theme preset but not defined`);

  let sources = "";
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      // Exclude theme.ts preset maps so setting a token in a preset never masks a dead CSS token.
      else if (entry.name !== "theme.ts" && /\.(css|vue|ts)$/.test(entry.name)) sources += readFileSync(path, "utf8");
    }
  };
  walk(web);
  // Used from CSS through var(), or read by script (motion-clock.ts, genui-frame-budget.ts, theme-color sync).
  const themeReads = [...theme.matchAll(/getPropertyValue\("(--[a-z0-9-]+)"\)/g)].map((m) => m[1]);
  for (const name of defined) {
    const usedInSource = new RegExp(`var\\(${name}[,)]|"${name}"`).test(sources);
    assert.ok(usedInSource || themeReads.includes(name), `${name} is defined but never used`);
  }
});

test("light and dark theme catalogs each ship 6 curated presets matching index.html and previews", () => {
  const lightBase = tokenMap(block(tokens, ":root {"));
  const darkBase = tokenMap(block(tokens, ':root[data-theme="dark"] {'));
  const html = readFileSync(join(repo, "index.html"), "utf8");
  assert.ok(
    html.includes(`<meta name="theme-color" content="${lightBase.get("--sidebar")}" media="(prefers-color-scheme: light)" />`),
    "index.html light theme-color matches :root --sidebar",
  );
  assert.ok(
    html.includes(`<meta name="theme-color" content="${darkBase.get("--sidebar")}" media="(prefers-color-scheme: dark)" />`),
    "index.html dark theme-color matches dark --sidebar",
  );

  const theme = readFileSync(join(web, "theme.ts"), "utf8");
  const lightSection = theme.slice(theme.indexOf("export const LIGHT_THEMES"), theme.indexOf("export const DARK_THEMES"));
  const darkSection = theme.slice(theme.indexOf("export const DARK_THEMES"), theme.indexOf("const LIGHT_KEY"));
  const checkCatalog = (section: string, base: Map<string, string>, expectedDefault: string) => {
    const ids = [...section.matchAll(/id: "([a-z0-9-]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 6);
    assert.equal(new Set(ids).size, 6);
    assert.equal(ids[0], expectedDefault);
    const previewKeys: [string, string][] = [
      ["surface", "--surface-0"],
      ["sidebar", "--sidebar"],
      ["bubble", "--user-bubble"],
      ["code", "--code-bg"],
      ["border", "--border"],
      ["fg", "--fg"],
      ["muted", "--fg-muted"],
      ["accent", "--accent"],
    ];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const start = section.indexOf(`id: "${id}"`);
      const end = i + 1 < ids.length ? section.indexOf(`id: "${ids[i + 1]}"`) : section.length;
      const chunk = section.slice(start, end);
      const vars = new Map(base);
      const varsMatch = chunk.match(/vars:\s*\{([\s\S]*?)\},/);
      assert.ok(varsMatch, `missing vars block for ${id}`);
      for (const [, k, v] of varsMatch[1]!.matchAll(/"(--[a-z0-9-]+)":\s*"([^"]+)"/g)) vars.set(k, v);
      for (const [pKey, tok] of previewKeys) {
        const m = chunk.match(new RegExp(`\\b${pKey}:\\s*"([^"]+)"`));
        assert.ok(m, `missing preview.${pKey} for ${id}`);
        assert.equal(m[1], vars.get(tok), `${id} preview.${pKey} matches ${tok}`);
      }
    }
  };
  checkCatalog(lightSection, lightBase, "warm-paper");
  checkCatalog(darkSection, darkBase, "one-dark");
});

test("the stylesheet entry imports every area file, tokens first", () => {
  const entry = readFileSync(join(web, "style.css"), "utf8");
  const imports = [...entry.matchAll(/@import "\.\/styles\/([a-z-]+\.css)";/g)].map((m) => m[1]);
  assert.equal(imports[0], "tokens.css");
  assert.deepEqual([...imports].sort(), readdirSync(join(web, "styles")).filter((f) => f.endsWith(".css")).sort());
  for (const file of imports) assert.ok(existsSync(join(web, "styles", file)));
});
