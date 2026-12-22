// The long-lived helper process that touches other programs' windows (terminal-worker.js starts it). It is a separate
// process because attaching to a console can end the attached program when that window closes: Shed itself never attaches.
// Requests are JSON lines on stdin and answers JSON lines on stdout, matched by id.
import { consoleOf, readConsole, writeKeys, openConsole, processes, processDetail, fileHolders } from './win32.js';
import { toKeys } from './keys.js';
import { agentName, isShell } from './agents.js';

const known = new Map(); // pid -> { exe, started, args, agent, con }: these never change while a process lives
const consoles = new Map(); // console id -> programs in it, from the last look

function snapshot() {
  const list = processes(), alive = new Set(list.map(p => p.pid));
  for (const pid of known.keys()) if (!alive.has(pid)) known.delete(pid);
  for (const p of list) {
    let k = known.get(p.pid);
    if (k && k.exe !== p.exe) k = null; // the number was reused
    if (!k) {
      const wanted = /^(codex|claude|gemini|pi|opencode|agy|antigravity|node|bun|deno)\.exe$/i.test(p.exe);
      k = { exe:p.exe, ...(wanted ? processDetail(p.pid) : { started:0, args:'' }) };
      k.agent = agentName(p.exe, k.args);
      known.set(p.pid, k);
    }
    Object.assign(p, { started:k.started, agent:k.agent, args:k.agent ? k.args.slice(0, 4000) : '' });
  }
  consoles.clear();
  for (const p of list) {
    if (!p.agent) continue;
    const seen = [...consoles].find(([, pids]) => pids.includes(p.pid));
    const found = seen ? { con:seen[0], pids:seen[1] } : consoleOf(p.pid);
    if (!found) continue;
    consoles.set(found.con, found.pids);
    p.con = found.con;
  }
  return { list, consoles:Object.fromEntries(consoles) };
}
// A program in the window, to reach it through. The window handle is compared again, as Windows reuses process numbers.
function wayIn(con) {
  const tried = new Set();
  const check = pid => { if (tried.has(pid)) return null; tried.add(pid); const found = consoleOf(pid); return found?.con === con ? { pid, pids:found.pids } : null; };
  for (const pid of consoles.get(con) || []) { const hit = check(pid); if (hit) return hit; }
  for (const p of processes()) if (isShell(p.exe) || known.get(p.pid)?.agent) { const hit = check(p.pid); if (hit) return hit; }
  return null;
}
const nameOf = pid => {
  const hit = known.get(pid);
  if (hit) return hit.agent;
  const p = processes().find(x => x.pid === pid);
  return p ? agentName(p.exe, processDetail(pid).args) : '';
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function handle(req) {
  if (req.op === 'snapshot') return snapshot();
  if (req.op === 'holders') return fileHolders(req.file);
  if (req.op === 'open') {
    const pid = openConsole(req.command, req.cwd, req.title);
    for (let i = 0; i < 100; i++) {
      const found = consoleOf(pid);
      if (found?.pids.length) { consoles.set(found.con, found.pids); return { con:found.con, pid }; }
      await sleep(50);
    }
    throw new Error('Windows did not open a new window.');
  }
  const way = wayIn(req.con);
  if (req.op === 'members') return way ? processes().filter(p => way.pids.includes(p.pid)).map(p => ({ pid:p.pid, exe:p.exe })) : null;
  if (!way) return req.op === 'read' ? null : 'missing';
  if (req.op === 'read') return readConsole(way.pid, req.lines);
  if (req.op === 'type') return writeKeys(way.pid, req.keys || toKeys(req.text), pids => !req.agent?.length || pids.some(pid => req.agent.includes(nameOf(pid)))) || 'missing';
  throw new Error('Unknown request.');
}

let buffer = '', turn = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let req; try { req = JSON.parse(line); } catch { continue; }
    // One at a time: a process can be attached to one console only.
    turn = turn.then(() => handle(req)).then(value => ({ id:req.id, ok:true, value }), error => ({ id:req.id, ok:false, error:String(error?.message || error) }))
      .then(answer => { process.stdout.write(JSON.stringify(answer) + '\n'); });
  }
});
process.stdin.on('end', () => process.exit(0));
