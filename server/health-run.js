import { parentPort, workerData } from 'node:worker_threads';
import { spawnCommand, killTree } from './platform.js';

// Runs one CLI check in a thread of its own. Windows holds the calling thread until the program has started, which takes
// a second or more for a large one like claude.exe, and the server must keep answering meanwhile.
const { command, args, timeoutMs } = workerData;
let output = '', stdout = '', settled = false, timer;
const finish = result => { if (settled) return; settled = true; clearTimeout(timer); parentPort.postMessage(result); };
try {
  const child = spawnCommand(command, args, { env:{ ...process.env, NO_COLOR:'1', CI:'1' }, stdio:['ignore','pipe','pipe'] });
  timer = setTimeout(() => { killTree(child.pid); finish({ ok:false, output:'The CLI did not respond in time.', stdout:stdout.trim() }); }, timeoutMs);
  child.stdout.on('data', chunk => { const s = chunk.toString(); stdout = (stdout + s).slice(-8000); output = (output + s).slice(-8000); });
  child.stderr.on('data', chunk => { output = (output + chunk.toString()).slice(-8000); });
  child.on('error', error => finish({ ok:false, output:error.message, stdout:'' }));
  child.on('close', code => finish({ ok:code === 0, output:output.trim(), stdout:stdout.trim() }));
} catch (error) { finish({ ok:false, output:error.message, stdout:'' }); }
