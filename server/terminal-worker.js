import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// One long-lived helper process (console-host.js) reads, types into and opens windows for the whole server.
// Requests are JSON lines on stdin and answers JSON lines on stdout, matched by id.
const HOST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'console-host.js');
let worker = null, nextId = 0;
const waiting = new Map();
function start() {
  const child = spawn(process.execPath, [HOST], { stdio:['pipe', 'pipe', 'pipe'], windowsHide:true });
  let buffer = '', errors = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const entry = waiting.get(msg.id);
      if (!entry) continue;
      waiting.delete(msg.id); clearTimeout(entry.timer);
      msg.ok ? entry.resolve(msg.value) : entry.reject(new Error(msg.error));
    }
  });
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
  const fail = reason => {
    if (worker === child) worker = null;
    for (const [id, entry] of waiting) if (entry.child === child) { waiting.delete(id); clearTimeout(entry.timer); entry.reject(new Error(reason)); }
  };
  child.on('exit', () => fail(errors.trim() || 'The window helper stopped.'));
  child.on('error', error => fail(error.message));
  child.stdin.on('error', () => {});
  child.unref(); child.stdin.unref?.(); child.stdout.unref?.(); child.stderr.unref?.();
  return child;
}

// Sends one request. A request that takes too long kills the helper (the next call starts a fresh one), so a hung
// window can never block access to the others for good.
export function terminalCall(op, args = {}, { timeoutMs = 10000 } = {}) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Agent windows are only available on Windows.'));
  if (!worker || worker.exitCode !== null) worker = start();
  const child = worker, id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id); child.kill();
      if (worker === child) worker = null;
      reject(new Error('The window took too long to answer.'));
    }, timeoutMs);
    waiting.set(id, { resolve, reject, timer, child });
    child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
  });
}

export function stopTerminalWorker() { worker?.kill(); worker = null; }
