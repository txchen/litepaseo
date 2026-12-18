import { createHash } from "node:crypto";
import { catalog } from "./bot-commands.ts";

const catalogHeader = [
  "// Thin transport forwarder: commands execute on the LitePaseo server.",
  "// Run `node .local/bin/lpbot.mjs --help` for full usage. Current server commands:",
  ...catalog.map(line => `//   ${line}`),
  "",
].join("\n");

// Hash includes the catalog comment so upgrading LitePaseo auto-syncs newly added commands into existing Bot repos.
const body = catalogHeader + String.raw`import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHmac } from 'node:crypto';

const script = fileURLToPath(import.meta.url);
const root = join(dirname(script), '..', 'bridge');
const argv = process.argv.slice(2), [cmd, sub] = argv;
function invalid(message) { console.error(message); process.exit(2); }
const { PASEO_AGENT_ID: agentId, LITEPASEO_BOT_COOKIE: cookie } = process.env;
if (!agentId) invalid('PASEO_AGENT_ID is required. Run this inside a Bot turn.');
const timeout = argv.findIndex(arg => arg === '--timeout' || arg.startsWith('--timeout='));
const seconds = timeout >= 0 ? Number(argv[timeout] === '--timeout' ? argv[timeout + 1] : argv[timeout].slice('--timeout='.length)) :
  cmd === 'project' && sub === 'clone' ? 360 :
  cmd === 'dispatch' || cmd === 'send' || (cmd === 'schedule' && sub === 'run') || (cmd === 'project' && ['add', 'create'].includes(sub)) ? 180 : 30;
if (!Number.isFinite(seconds) || seconds <= 0) invalid('Expected --timeout <seconds>');
const promptFile = argv.findIndex(arg => arg === '--prompt-file' || arg.startsWith('--prompt-file='));
let file;
if (promptFile >= 0) {
  const [flag, value] = argv.splice(promptFile, argv[promptFile] === '--prompt-file' ? 2 : 1);
  file = flag === '--prompt-file' ? value : flag.slice('--prompt-file='.length);
  if (!file || file.startsWith('--')) invalid('Expected --prompt-file <path>');
  const prompt = argv.findIndex(arg => arg === '--prompt' || arg.startsWith('--prompt='));
  if (prompt < 0) argv.push('--prompt', '-');
  else if (argv[prompt] !== '--prompt=-' && !(argv[prompt] === '--prompt' && argv[prompt + 1] === '-'))
    invalid('Use --prompt-file instead of an inline --prompt');
}
let stdin = '';
if (file || argv.includes('--stdin') || argv.some((arg, i) => /^--[\w-]+=-$/.test(arg) || (arg === '-' && argv[i-1]?.startsWith('--')))) {
  let size = 0;
  const chunks = [], source = file ? '--prompt-file ' + file : 'stdin';
  try {
    for await (const chunk of file ? fs.createReadStream(file, { end: 262144 }) : process.stdin) {
      if ((size += chunk.length) > 262144) invalid(source + ' exceeds 256 KiB');
      chunks.push(chunk);
    }
  } catch (e) { invalid('Cannot read ' + source + ': ' + e.message); }
  stdin = Buffer.concat(chunks).toString('utf8');
}
const id = randomUUID();
const sessionNonce = fs.readFileSync(join(root, '.session'), 'utf8').trim();
const proof = cookie && createHmac('sha256', cookie).update(id + ':' + sessionNonce).digest('hex');
const scriptHash = fs.readFileSync(script, 'utf8').split('\n', 1)[0].split(' ').at(-1).trim();
const data = JSON.stringify({ id, agentId, sessionNonce, proof, scriptHash, argv, stdin });
if (Buffer.byteLength(data) > 1048576) invalid('Request exceeds 1 MiB');
const req = join(root, 'req', id);
fs.writeFileSync(req + '.tmp', data, { mode: 0o600, flag: 'wx' });
fs.renameSync(req + '.tmp', req + '.json');
for (let i = 0; ; i++) {
  try { fs.writeFileSync(join(root, 'wakeup'), Date.now() + '-' + i + '-' + id + '\n'); break; }
  catch (e) {
    if (e.code !== 'EBUSY' || i >= 5) throw e;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const path = join(root, 'res', id + '.json');
let watcher, finished = false;
function check() {
  if (finished) return;
  let res;
  try { res = JSON.parse(fs.readFileSync(path, 'utf8')); } catch { return; }
  if (res?.id !== id || !Number.isInteger(res.exitCode)) return;
  finished = true;
  watcher?.close(); clearInterval(poll); clearTimeout(deadline);
  try { fs.unlinkSync(path); } catch {}
  process.stdout.write(res.stdout || ''); process.stderr.write(res.stderr || '');
  process.exitCode = res.exitCode;
}
const deadline = setTimeout(() => {
  console.error('Timeout: outcome uncertain; the server may still be completing the operation. Check status/workspaces or use --idempotency-key before retrying.');
  process.exit(124);
}, Math.min(seconds, 360) * 1000);
const poll = setInterval(check, 50);
try { watcher = fs.watch(dirname(path), check).on('error', () => watcher.close()); } catch { /* poll only */ }
check();
`;
export const scriptHash = createHash("sha256").update(body).digest("hex").slice(0, 16);
export const bridgeScript = `// lpbot-hash: ${scriptHash}\n${body}`;
