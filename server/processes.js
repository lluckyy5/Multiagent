import { terminalCall } from './terminal-worker.js';

// The programs running on this PC: pid -> { pid, ppid, exe, agent, args, started, con }. The helper looks once a second
// and callers read the last look, so nothing on a request path waits for Windows. Typing checks again by itself.
let table = new Map(), consoles = new Map(), pending = null, lastError = '';
export const processTable = () => table;
export const consolePids = con => consoles.get(con) || [];

export function refreshProcesses() {
  return pending ||= terminalCall('snapshot').then(({ list, consoles:found }) => {
    table = new Map(list.map(p => [p.pid, p]));
    consoles = new Map(Object.entries(found));
    lastError = '';
  }).catch(error => {
    if (process.platform === 'win32' && error.message !== lastError) console.error(`Process list failed: ${error.message}`);
    lastError = error.message;
  }).finally(() => { pending = null; });
}
// For tests.
export function setProcesses(list, cons = {}) { table = new Map(list.map(p => [p.pid, p])); consoles = new Map(Object.entries(cons)); }

// Which agent process has each of these files open (a Mac answers this with lsof). Windows is asked file by file, in
// the background and only while an agent runs, and the last answer is used meanwhile.
let wanted = [], holders = new Map(), scanning = false;
export function watchOpenFiles(files) { wanted = files.slice(0, 80); return holders; }
async function scanFiles() {
  if (scanning) return;
  scanning = true;
  try {
    const next = new Map();
    if ([...table.values()].some(p => p.agent && p.agent !== 'claude')) for (const file of wanted) {
      const pid = (await terminalCall('holders', { file })).find(id => table.get(id)?.agent);
      if (pid) next.set(file, pid);
    }
    holders = next;
  } catch { /* The next scan tries again. */ }
  finally { scanning = false; }
}
if (process.platform === 'win32') {
  await refreshProcesses();
  setInterval(refreshProcesses, 1000).unref();
  setInterval(scanFiles, 5000).unref();
}
