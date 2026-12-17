import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  PiCliError,
  classifyPiError,
  createPiRunner,
  isValidPiModel,
  parsePiHelpFlags,
  parsePiListModels,
  resolvePiBinary,
} from "../src/server/pi-cli.ts";

function withTempDir(fn: (dir: string) => Promise<void> | void) {
  const dir = mkdtempSync(join(tmpdir(), "litepaseo-pi-test-"));
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function writeFakePi(dir: string, body: string, name = "fake-pi.mjs"): string {
  const scriptPath = join(dir, name);
  writeFileSync(scriptPath, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

const FULL_HELP = [
  "Usage: pi",
  "  --print, -p",
  "  --no-session",
  "  --no-tools",
  "  --no-extensions",
  "  --thinking <level>",
  "  --model <pattern>",
  "  --system-prompt <text>",
  "  --list-models",
].join("\\n");

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pid: number, timeoutMs = 1_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return !isAlive(pid);
}

test("pi-cli parsers validate models, help flags, tabular model listings, and error classification", () => {
  assert.equal(isValidPiModel(""), true);
  assert.equal(isValidPiModel("anthropic/claude-haiku-4-5"), true);
  assert.equal(isValidPiModel("ollama/qwen2.5:7b"), true);
  assert.equal(isValidPiModel("-bad"), false);
  assert.equal(isValidPiModel("--model"), false);
  assert.equal(isValidPiModel("bad model"), false);
  assert.equal(isValidPiModel("a;rm -rf /"), false);
  assert.equal(isValidPiModel("a".repeat(201)), false);

  const flags = parsePiHelpFlags(`
    --print, -p         Non-interactive mode
    --no-session        Don't save session
    --no-tools, -nt     Disable all tools
    --no-extensions     Disable extensions
    --thinking <level>  Thinking level
    --model <pattern>   Model
    --system-prompt <t> Prompt
    --list-models       List models
  `);
  assert.equal(flags.has("-p"), true);
  assert.equal(flags.has("--print"), true);
  assert.equal(flags.has("--no-session"), true);
  assert.equal(flags.has("--no-tools"), true);
  assert.equal(flags.has("--no-mcp"), false);

  // Prose diagnostics without a `provider model` table header are never parsed as models.
  assert.deepEqual(parsePiListModels("No models available.\nPlease login first\n"), []);

  const models = parsePiListModels(`
    \x1b[1mprovider   model                      context  max-out  thinking\x1b[0m
    --------   -----                      -------  -------  --------
    anthropic  claude-haiku-4-5           200K     64K      yes
    anthropic  claude-haiku-4-5           200K     64K      yes
    openai     gpt-4.1-mini               1.0M     32.8K    no
    ollama     qwen2.5:7b                 32K      8K       no
    bad        -invalid-flag              1K       1K       no
    Notice:    done.                      0K       0K       no
  `);
  assert.deepEqual(models, ["anthropic/claude-haiku-4-5", "openai/gpt-4.1-mini", "ollama/qwen2.5:7b"]);

  // Error classifier never echoes credentials or raw stderr.
  const secret = "sk-live-super-secret-9999";
  assert.equal(classifyPiError(`Error: 401 Unauthorized with Authorization: Bearer ${secret}`).includes(secret), false);
  assert.match(classifyPiError(`Error: 401 Unauthorized ${secret}`), /authentication/i);
  assert.match(classifyPiError(`Error: Model "foo/bar" not found`), /model was not found/i);
  assert.match(classifyPiError(`Error: 429 rate limit exceeded for ${secret}`), /rate limit|quota/i);
  assert.equal(classifyPiError(`Fatal internal path /secret/${secret}`).includes(secret), false);
});

test("resolvePiBinary resolves absolute paths, ignores directories named pi, and rejects missing overrides", async () => {
  await withTempDir((dir) => {
    const missing = resolvePiBinary({ LITEPASEO_PI_PATH: join(dir, "nope"), PATH: "", HOME: dir });
    assert.equal(missing.path, null);
    assert.match(missing.error ?? "", /LITEPASEO_PI_PATH/);

    const fake = writeFakePi(dir, "process.exit(0);");
    const rel = relative(process.cwd(), fake);
    const explicit = resolvePiBinary({ LITEPASEO_PI_PATH: rel, PATH: "", HOME: dir });
    assert.equal(explicit.path, fake, "relative LITEPASEO_PI_PATH resolves to absolute path");

    // Directory named `pi` earlier in PATH must not shadow a real executable later in PATH.
    const shadowDir = join(dir, "shadow");
    mkdirSync(join(shadowDir, "pi"), { recursive: true });
    const realBinDir = join(dir, "realbin");
    mkdirSync(realBinDir, { recursive: true });
    const realPi = join(realBinDir, "pi");
    writeFileSync(realPi, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    chmodSync(realPi, 0o755);
    const fromPath = resolvePiBinary({ PATH: `${shadowDir}:${realBinDir}`, HOME: dir });
    assert.equal(fromPath.path, realPi);
  });
});

test("createPiRunner isolates probes and completions, strips LITEPASEO_* env, coalesces detect, and refreshes on binary replacement", async () => {
  await withTempDir(async (dir) => {
    const logPath = join(dir, "invocations.jsonl");
    const fake = writeFakePi(
      dir,
      `
      import { appendFileSync, readFileSync } from "node:fs";
      const args = process.argv.slice(2);
      const stdin = readFileSync(0, "utf8");
      appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
        args,
        cwd: process.cwd(),
        hasLiteEnv: "LITEPASEO_SECRET" in process.env,
        piOffline: process.env.PI_OFFLINE ?? null,
        piAgentDir: process.env.PI_CODING_AGENT_DIR ?? null,
      }) + "\\n");
      if (args.includes("--help")) {
        await new Promise((r) => setTimeout(r, 40));
        console.log("${FULL_HELP}");
        process.exit(0);
      }
      if (args.includes("--version")) {
        console.log("1.10.0");
        process.exit(0);
      }
      if (args.includes("--list-models")) {
        console.log("provider model context\\nanthropic claude-haiku-4-5 200K\\nopenai gpt-4o-mini 128K");
        process.exit(0);
      }
      console.log(JSON.stringify({ args, cwd: process.cwd(), stdin }));
      `,
    );

    const rel = relative(process.cwd(), fake);
    const runner = createPiRunner({ LITEPASEO_PI_PATH: rel, LITEPASEO_SECRET: "top-secret", PATH: "", HOME: dir });

    // Concurrent detect(), checkAvailable(), and cold complete() all coalesce into one --help probe.
    const [statusA, statusB, availA, availB, coldRaw] = await Promise.all([
      runner.detect(),
      runner.detect(),
      runner.checkAvailable?.("anthropic/claude-haiku-4-5"),
      runner.checkAvailable?.("openai/gpt-4o-mini"),
      runner.complete({
        instruction: "Return JSON only.",
        input: '{"conversation":[{"role":"user","text":"hello"}]}',
        model: "anthropic/claude-haiku-4-5",
      }),
    ]);
    assert.deepEqual(statusA, {
      available: true,
      version: "1.10.0",
      models: ["anthropic/claude-haiku-4-5", "openai/gpt-4o-mini"],
    });
    assert.deepEqual(statusB, statusA);
    assert.deepEqual(availA, { available: true });
    assert.deepEqual(availB, { available: true });

    const probeLogs = readFileSync(logPath, "utf8").trim().split("\n").map((l) =>
      JSON.parse(l) as { args: string[]; cwd: string; hasLiteEnv: boolean; piOffline: string | null; piAgentDir: string | null },
    );
    assert.equal(probeLogs.filter((e) => e.args.includes("--help")).length, 1, "concurrent detect, checkAvailable, and complete coalesce help probe");
    for (const entry of probeLogs) {
      assert.notEqual(entry.cwd, process.cwd(), "probes run in isolated temp dir, never server cwd");
      assert.equal(entry.hasLiteEnv, false, "LITEPASEO_* env vars are stripped");
      assert.equal(entry.piOffline, "1", "every invocation sets PI_OFFLINE=1");
    }
    const helpEntry = probeLogs.find((e) => e.args.includes("--help"));
    assert.equal(helpEntry?.piAgentDir, helpEntry?.cwd, "--help isolates PI_CODING_AGENT_DIR to scratch dir");
    const versionEntry = probeLogs.find((e) => e.args.includes("--version"));
    assert.equal(versionEntry?.piAgentDir, versionEntry?.cwd, "--version isolates PI_CODING_AGENT_DIR to scratch dir");
    assert.ok(versionEntry?.args.includes("--no-extensions"), "--version passes supported isolation flags");
    const listEntry = probeLogs.find((e) => e.args.includes("--list-models"));
    assert.ok(listEntry?.args.includes("--no-extensions"), "list-models probe passes supported isolation flags");

    const observed = JSON.parse(coldRaw) as { args: string[]; cwd: string; stdin: string };
    assert.ok(observed.args.includes("-p"));
    assert.ok(observed.args.includes("--no-session"));
    assert.ok(observed.args.includes("--no-tools"));
    assert.ok(observed.args.includes("--no-extensions"));
    assert.ok(!observed.args.includes("--no-mcp"));
    assert.equal(observed.args[observed.args.indexOf("--thinking") + 1], "off");
    assert.equal(observed.args[observed.args.indexOf("--model") + 1], "anthropic/claude-haiku-4-5");
    assert.equal(observed.args[observed.args.indexOf("--system-prompt") + 1], "Return JSON only.");
    assert.equal(observed.stdin, '{"conversation":[{"role":"user","text":"hello"}]}');
    assert.ok(!observed.args.join(" ").includes("hello"));
    assert.equal(existsSync(observed.cwd), false, "scratch dir cleaned up after completion");

    // Replacing the binary at the same path invalidates cached capabilities immediately.
    writeFakePi(
      dir,
      `
      if (process.argv.includes("--help")) { console.log("-p --no-tools --system-prompt"); process.exit(0); }
      process.exit(0);
      `,
    );
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "" }),
      (err: unknown) => err instanceof PiCliError && /--no-session/.test(err.message),
    );
  });
});

test("createPiRunner fails closed without mandatory isolation flags and reports modelsError separately", async () => {
  await withTempDir(async (dir) => {
    // Missing --no-session and --no-extensions must fail closed.
    const unsafe = writeFakePi(
      dir,
      `
      if (process.argv.includes("--help")) console.log("-p --no-tools --system-prompt --thinking");
      process.exit(0);
      `,
    );
    const unsafeRunner = createPiRunner({ LITEPASEO_PI_PATH: unsafe, PATH: "", HOME: dir });
    const unsafeStatus = await unsafeRunner.detect();
    assert.equal(unsafeStatus.available, false);
    assert.match(unsafeStatus.error ?? "", /--no-session/);
    await assert.rejects(
      () => unsafeRunner.complete({ instruction: "x", input: "y", model: "" }),
      (err: unknown) => err instanceof PiCliError && /--no-session/.test(err.message),
    );

    // Failing --list-models still reports available: true with modelsError.
    const listFail = writeFakePi(
      dir,
      `
      const args = process.argv.slice(2);
      if (args.includes("--help")) { console.log("${FULL_HELP}"); process.exit(0); }
      if (args.includes("--version")) { console.log("1.10.0"); process.exit(0); }
      if (args.includes("--list-models")) { console.error("sk-secret-key-leak"); process.exit(1); }
      process.exit(0);
      `,
      "list-fail-pi.mjs",
    );
    const listFailRunner = createPiRunner({ LITEPASEO_PI_PATH: listFail, PATH: "", HOME: dir });
    const status = await listFailRunner.detect();
    assert.equal(status.available, true);
    assert.deepEqual(status.models, []);
    assert.ok(status.modelsError && !status.modelsError.includes("sk-secret-key-leak"));
  });
});

test("createPiRunner forcibly kills SIGTERM-ignoring subprocesses, enforces concurrency bounds, and redacts errors", async () => {
  await withTempDir(async (dir) => {
    const pidFile = join(dir, "pid.txt");
    const childPidFile = join(dir, "child-pid.txt");
    const cwdFile = join(dir, "cwd.txt");
    const tricky = writeFakePi(
      dir,
      `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      const args = process.argv.slice(2);
      if (args.includes("--help")) { console.log("${FULL_HELP}"); process.exit(0); }
      const mode = args[args.indexOf("--model") + 1];
      if (mode === "auth-fail") {
        console.error("Error: 401 Unauthorized Bearer sk-super-secret-value");
        process.exit(1);
      }
      if (mode === "huge") {
        process.stdout.write("x".repeat(4096));
        process.exit(0);
      }
      if (mode === "stubborn") {
        process.on("SIGTERM", () => {});
        writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
        writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
        setInterval(() => {}, 10_000);
      }
      if (mode === "stubborn-descendant") {
        writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
        const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 10_000);"], {
          stdio: ["ignore", "inherit", "inherit"],
        });
        writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));
        // Leader exits promptly on SIGTERM while descendant ignores SIGTERM and holds stdout open.
        process.on("SIGTERM", () => process.exit(0));
        setInterval(() => {}, 10_000);
      }
      if (mode === "slow") {
        setTimeout(() => console.log("ok"), 300);
      }
      `,
    );
    const runner = createPiRunner({ LITEPASEO_PI_PATH: tricky, PATH: "", HOME: dir });

    // Credentials in stderr are never echoed.
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "auth-fail" }),
      (err: unknown) =>
        err instanceof PiCliError &&
        err.status === 502 &&
        /authentication/i.test(err.message) &&
        !err.message.includes("sk-super-secret-value"),
    );

    // Oversized output terminates cleanly.
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "huge", maxResponseBytes: 512 }),
      (err: unknown) => err instanceof PiCliError && err.status === 502 && /too large/i.test(err.message),
    );

    // SIGTERM-ignoring child is escalated to SIGKILL and fully reaped before rejection!
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "stubborn", timeoutMs: 80 }),
      (err: unknown) => err instanceof PiCliError && err.status === 504,
    );
    const killedPid = Number(readFileSync(pidFile, "utf8"));
    const scratchPath = readFileSync(cwdFile, "utf8");
    assert.equal(await waitUntilDead(killedPid), true, "SIGTERM-ignoring subprocess must be dead via SIGKILL");
    assert.equal(existsSync(scratchPath), false, "scratch directory must be removed after forced kill");

    // Descendant that ignores SIGTERM after the leader exits cleanly is still killed via group SIGKILL!
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "stubborn-descendant", timeoutMs: 250 }),
      (err: unknown) => err instanceof PiCliError && err.status === 504,
    );
    const descendantPid = Number(readFileSync(childPidFile, "utf8"));
    const descendantCwd = readFileSync(cwdFile, "utf8");
    assert.equal(await waitUntilDead(descendantPid), true, "SIGTERM-ignoring descendant must be killed via process-group SIGKILL");
    assert.equal(existsSync(descendantCwd), false, "scratch directory must be removed after descendant kill");

    // AbortSignal kills subprocess cleanly and cancels queued waiters without spawning.
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "slow", signal: ac.signal, timeoutMs: 5_000 }),
      (err: unknown) => (err as Error)?.name === "AbortError",
    );

    // Bounded queue rejects overload beyond 2 active + 4 queued.
    const slowRuns = Array.from({ length: 6 }, () =>
      runner.complete({ instruction: "x", input: "y", model: "slow", timeoutMs: 5_000 }),
    );
    await assert.rejects(
      () => runner.complete({ instruction: "x", input: "y", model: "slow", timeoutMs: 5_000 }),
      (err: unknown) => err instanceof PiCliError && /busy/i.test(err.message),
    );
    await Promise.all(slowRuns);
  });
});
