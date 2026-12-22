// Keeps Shed running in the background: starts the server and the tunnel, and starts either again if it stops.
// Windows runs this at sign-in (install.ps1), or at start-up without a sign-in (bin/shed-boot.ps1, with --headless).
//   node server/service.js          run
//   node server/service.js stop     stop the server and the tunnel; agent windows stay open
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killTree, writeFileAtomic } from './platform.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.LAYA_DATA_DIR || path.join(root, '.jev-data');
const pidFile = path.join(dataDir, 'service.pids.json');
fs.mkdirSync(dataDir, { recursive:true });

// Process numbers mean nothing after a restart of Windows, and one that is not Node any more is someone else's.
async function runningPids() {
  try {
    if (fs.statSync(pidFile).mtimeMs < Date.now() - os.uptime() * 1000) return {};
    const saved = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
    const { processes } = await import('./win32.js');
    const node = new Set(processes().filter(p => /^node\.exe$/i.test(p.exe)).map(p => p.pid));
    return Object.fromEntries(Object.entries(saved).filter(([, pid]) => node.has(pid)));
  } catch { return {}; } // nothing was started yet, or its packages are not installed
}
const end = pid => { try { process.kill(pid); } catch { /* already gone */ } };
async function stop() {
  const pids = await runningPids();
  if (pids.service) end(pids.service);
  if (pids.server) end(pids.server); // only itself: the agent windows it opened are its children
  if (pids.tunnel) killTree(pids.tunnel);
  fs.rmSync(pidFile, { force:true });
}
await stop();
if (process.argv[2] === 'stop') process.exit(0);

let saved = {};
try { saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'service.json'), 'utf8')).env || {}; } catch { /* defaults */ }
// Without a sign-in there is no desktop to open windows on, so every agent runs in the background.
const headless = process.argv.includes('--headless') ? { LAYA_HEADLESS_CLAUDE:'1', LAYA_HEADLESS_CODEX:'1', LAYA_HEADLESS_ANTIGRAVITY:'1' } : {};
const env = { ...process.env, ...saved, ...headless };
const pids = { service:process.pid };

function run(name, script) {
  const log = path.join(dataDir, `${name}.log`);
  try { if (fs.statSync(log).size > 5 * 1024 * 1024) fs.renameSync(log, `${log}.old`); } catch { /* first run */ }
  const out = fs.openSync(log, 'a'), started = Date.now();
  const child = spawn(process.execPath, [path.join(root, 'server', script)], { cwd:root, env, stdio:['ignore', out, out], windowsHide:true });
  fs.closeSync(out);
  pids[name] = child.pid;
  writeFileAtomic(pidFile, JSON.stringify(pids));
  let over = false;
  const again = () => { if (over) return; over = true; setTimeout(() => run(name, script), Date.now() - started > 60000 ? 1000 : 10000); };
  child.on('exit', again);
  child.on('error', again);
}
run('server', 'index.js');
run('tunnel', 'tunnel.js');
