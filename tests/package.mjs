import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { findFreePort, isolatedCliEnv } from "./test-env.ts";
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const directory = mkdtempSync(join(tmpdir(), "lp-pack-"));
const binary = join(directory, "prefix/bin/litepaseo");
const port = await findFreePort();
const env = isolatedCliEnv(join(directory, "data"), { port });
const run = (...args) => execFileSync(binary, args, { encoding: "utf8", env, timeout: 15000 });
let started = false;
try {
  const archive = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", directory], { encoding: "utf8" }),
  )[0];
  execFileSync(
    "npm",
    [
      "install",
      "--global",
      "--prefix",
      join(directory, "prefix"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(directory, archive.filename),
    ],
    { stdio: "pipe" },
  );
  assert.match(run("--help"), /Usage: litepaseo <command>/);
  assert.match(run("help", "logs"), /--follow/);
  assert.equal(run("--version").trim(), version);
  const packedPaths = new Set(archive.files.map((file) => file.path));
  assert.ok(archive.files.every(file => /^(dist\/|docs\/|README\.md$|CHANGELOG\.md$|package\.json$|LICENSE)/.test(file.path)), "Only release files belong in the tarball");
  for (const required of ["docs/guide.md", "docs/troubleshooting.md", "docs/cloudflare-access.md", "docs/provider-message-delivery.md"]) {
    assert.ok(packedPaths.has(required), `Missing required doc: ${required}`);
  }
  assert.equal(packedPaths.has("docs/markstream-integration-validation.md"), false);
  assert.equal(packedPaths.has("docs/realtime-dictation-research.md"), false);
  run("start");
  started = true;
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { authorization: `Bearer ${run("token").trim()}` } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).version, version);
  const frontend = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(frontend.status, 200);
  assert.match(await frontend.text(), /<html/);
  assert.ok(existsSync(join(directory, "prefix/lib/node_modules/litepaseo/dist/web/index.html")));
  assert.equal(
    existsSync(join(directory, "prefix/lib/node_modules/litepaseo/node_modules/vite-plus")),
    false,
  );
  console.log("PASS tarball install, CLI version, service startup, health version, bundled frontend, runtime-only dependencies");
} finally {
  if (started) run("stop");
  rmSync(directory, { recursive: true, force: true });
}
