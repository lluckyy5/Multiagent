import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

// Real windows, a real server and a stand-in for Claude that behaves like it: it records its process and its
// conversation the way Claude Code does, reads keys in raw mode and asks a question with a menu.
const skip = process.platform === 'win32' ? false : 'needs Windows';
const FAKE = String.raw`
const fs = require('fs'), path = require('path'), os = require('os');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('fixture 1.0'); process.exit(0); }
if (args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '';
const id = resume || '77777777-1111-4111-8111-111111111111';
const home = os.homedir(), record = path.join(home, '.claude', 'sessions', process.pid + '.json');
const transcript = path.join(home, '.claude', 'projects', 'p', id + '.jsonl');
fs.mkdirSync(path.dirname(record), { recursive:true }); fs.mkdirSync(path.dirname(transcript), { recursive:true });
const status = s => fs.writeFileSync(record, JSON.stringify({ pid:process.pid, sessionId:id, status:s, statusUpdatedAt:Date.now() }));
const add = (type, text) => fs.appendFileSync(transcript, JSON.stringify({ type, sessionId:id, cwd:process.cwd(), timestamp:new Date().toISOString(), message:{ role:type, content:[{ type:'text', text }] } }) + '\n');
let menu = null;
const draw = () => { process.stdout.write('\x1b[2J\x1b[HDo you want to run it?\r\n\r\n' + ['Yes', 'Yes, always', 'No'].map((o, i) => (i === menu ? ' ❯ ' : '   ') + (i + 1) + '. ' + o).join('\r\n') + '\r\n\r\n Enter to confirm · Esc to cancel\r\n'); };
const turn = text => {
  status('busy'); add('user', text);
  if (/ask me/.test(text)) { menu = 0; status('waiting'); draw(); return; }
  setTimeout(() => { add('assistant', 'You said: ' + text); process.stdout.write('\r\n> '); setTimeout(() => status('idle'), 50); }, 300);
};
status('idle'); process.stdout.write('fake claude ready\r\n> ');
process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdin.resume();
let line = '', ctrlC = 0;
process.stdin.on('data', chunk => {
  for (let i = 0; i < chunk.length; i++) {
    const rest = chunk.slice(i);
    if (menu !== null) {
      if (/^\x1b(\[|O)B/.test(rest)) { menu++; draw(); i += 2; } else if (/^\x1b(\[|O)A/.test(rest)) { menu--; draw(); i += 2; }
      else if (rest[0] === '\r') { const chosen = menu; menu = null; process.stdout.write('\x1b[2J\x1b[H> '); add('assistant', 'Chose option ' + (chosen + 1)); setTimeout(() => status('idle'), 50); }
      continue;
    }
    if (rest[0] === '\x03') { if (++ctrlC === 2) { fs.rmSync(record, { force:true }); process.exit(0); } continue; }
    if (rest[0] === '\r') { const text = line.replace(/\x1b\[20[01]~/g, ''); line = ''; if (text) turn(text); continue; }
    line += rest[0]; process.stdout.write(rest[0] === '\n' ? '\r\n' : rest[0] === '\x1b' ? '' : rest[0]);
  }
});
const prompt = args.at(-1);
if (prompt && !prompt.startsWith('--') && prompt !== resume) turn(prompt);
`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(what, check, ms = 40000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await pause(300)) { last = await check(); if (last) return last; }
  assert.fail(`Timed out waiting for ${what}`);
}

test('a message from the phone runs in a real window, a question is answered, and the session ends', { skip, timeout:240000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed window ')));
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), project = path.join(dir, "it's a project");
  const cli = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code');
  for (const d of [home, project, cli]) fs.mkdirSync(d, { recursive:true });
  fs.writeFileSync(path.join(cli, 'cli.cjs'), FAKE);
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.cjs" %*\r\n');
  const old = '88888888-1111-4111-8111-111111111111', folder = path.join(home, '.claude', 'projects', 'p');
  fs.mkdirSync(folder, { recursive:true });
  fs.writeFileSync(path.join(folder, `${old}.jsonl`), ['user', 'assistant'].map(type => JSON.stringify({ type, sessionId:old, cwd:project, timestamp:'2026-10-01T10:00:00Z', message:{ role:type, content:[{ type:'text', text:'An earlier conversation here' }] } })).join('\n') + '\n');
  const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const server = spawn(process.execPath, ['server/index.js'], { cwd:path.resolve('.'), windowsHide:true, stdio:['ignore', 'pipe', 'pipe'], env:{ ...process.env, HOME:home, USERPROFILE:home, PATH:`${bin};${process.env.PATH}`, LAYA_DATA_DIR:path.join(dir, 'data'), LAYA_TOKEN:'window-secret', SHED_LAYA:'0', PORT:String(port) } });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const call = async (url, body) => { const res = await fetch(`http://127.0.0.1:${port}${url}`, { method:body ? 'POST' : 'GET', headers:{ Authorization:'Bearer window-secret', 'Content-Type':'application/json' }, body:body && JSON.stringify(body) }); return { status:res.status, ...(await res.json()) }; };
  const done = id => async () => { const { task } = await call(`/api/tasks/${id}`); assert.notEqual(task.status, 'failed', task.error); return task.status === 'completed' && task; };
  const sid = encodeURIComponent(`claude:${old}`);
  try {
    await until('the server', async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).ok; } catch { return false; } });
    await until('Claude to be ready', async () => (await call('/api/harness-health?force=1')).harnesses.claude.state === 'ready');

    // Resuming opens a window; the prompt has quotes, a percent sign and two lines, and none of it is read by a shell.
    const prompt = `Say "hello" & 100% it's fine\nsecond line`;
    const first = await call('/api/tasks', { prompt, sessionId:`claude:${old}`, harness:'auto' });
    assert.equal(first.status, 201, first.error);
    assert.equal((await until('the first reply', done(first.task.id))).output, `You said: ${prompt}`);

    // The same window takes the next message, line break included.
    const session = await until('the live session', async () => (await call('/api/sessions')).sessions.find(s => s.id === `claude:${old}` && s.tty && s.liveState === 'open'));
    assert.match(session.tty, /^win:/);
    const second = await call('/api/tasks', { prompt:'typed into\nthe window é', sessionId:session.id, harness:'auto' });
    assert.equal(second.status, 201, second.error);
    const reply = await until('the second reply', done(second.task.id));
    assert.equal(reply.output, 'You said: typed into\nthe window é');
    assert.equal(reply.tty, session.tty);

    // A question shows its options; choosing one that is no longer there is refused.
    await call('/api/tasks', { prompt:'ask me something', sessionId:session.id, harness:'auto' });
    const asked = await until('the question', async () => { const r = await call(`/api/sessions/${sid}/terminal`); return r.menu && r; });
    assert.deepEqual(asked.menu, { options:['1. Yes', '2. Yes, always', '3. No'], current:0 });
    await until('the asking state', async () => (await call('/api/sessions')).sessions.find(s => s.id === session.id).liveState === 'asking');
    assert.equal((await call(`/api/sessions/${sid}/terminal`, { option:1, label:'2. Something else' })).status, 409);
    assert.equal((await call(`/api/sessions/${sid}/terminal`, { option:2, label:'3. No' })).status, 200);
    await until('the choice', async () => (await call(`/api/sessions/${sid}`)).messages.some(m => m.text === 'Chose option 3'));
    assert.equal((await call(`/api/sessions/${sid}/terminal`, { text:'del *' })).status, 400, 'free text is refused');

    // Ending it leaves the window at its shell prompt, and nothing more is typed there.
    const ended = await call(`/api/sessions/${sid}/end`, {});
    assert.equal(ended.status, 200, ended.error);
    assert.equal(ended.forced, false);
    const { closeTerminalTab, typeIntoTerminalAsync, readTerminalAsync } = await import('../server/terminal.js');
    await assert.rejects(typeIntoTerminalAsync(session.tty, 'echo no', { prompt:true, agent:'claude' }), /no longer running/);
    await until('the shell alone', async () => (await closeTerminalTab(session.tty)).closed);
    assert.equal(await readTerminalAsync(session.tty), null);
  } catch (error) {
    // What each window shows says most about a failure on a machine nobody is watching.
    const { tasks = [] } = await call('/api/tasks').catch(() => ({})), { readTerminalAsync } = await import('../server/terminal.js');
    for (const task of tasks) error.message += `\n--- ${task.title}: ${task.status} ${task.error}\n${task.tty ? await readTerminalAsync(task.tty).catch(e => e.message) : 'no window'}`;
    error.message += `\n--- sessions\n${JSON.stringify((await call('/api/sessions').catch(() => ({}))).sessions)}`;
    for (const file of fs.readdirSync(path.join(home, '.claude'), { recursive:true }).filter(f => /json/.test(f))) error.message += `\n--- ${file}\n${fs.readFileSync(path.join(home, '.claude', file), 'utf8').slice(-900)}`;
    error.message += `\n--- server log\n${log.slice(-3000)}`;
    throw error;
  }
  finally {
    server.kill();
    execFileSync('cmd', ['/c', 'ver']); // let the window go before its folder does
    try { fs.rmSync(dir, { recursive:true, force:true, maxRetries:10, retryDelay:300 }); } catch { /* a window may still hold it */ }
  }
});

test('the background service starts Shed again after it stops, and stops when asked', { skip, timeout:120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed service ')), pidFile = path.join(dir, 'service.pids.json');
  const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const env = { ...process.env, LAYA_DATA_DIR:dir, SHED_LAYA:'0', SHED_REMOTE_MODE:'off', PORT:String(port) };
  const up = async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).ok; } catch { return false; } };
  const pids = () => JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  spawn(process.execPath, ['server/service.js'], { env, windowsHide:true, stdio:'ignore' });
  try {
    await until('the server', up);
    const first = pids().server;
    process.kill(first);
    await until('a new server', async () => pids().server !== first && await up());
  } finally { execFileSync(process.execPath, ['server/service.js', 'stop'], { env, windowsHide:true, stdio:'ignore' }); }
  await until('the server to stop', async () => !await up());
  await pause(11000);
  assert.equal(await up(), false, 'nothing starts it again');
  fs.rmSync(dir, { recursive:true, force:true, maxRetries:10, retryDelay:200 });
});

test('a folder a window stands in is not removed halfway', { skip, timeout:60000 }, async () => {
  const { folderInUse } = await import('../server/platform.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-use-'));
  assert.equal(folderInUse(dir), false);
  const child = spawn('cmd.exe', ['/d', '/q'], { cwd:dir, windowsHide:true, stdio:['pipe', 'ignore', 'ignore'] });
  await pause(1000);
  assert.equal(folderInUse(dir), true);
  assert.ok(fs.existsSync(dir));
  child.stdin.end('exit\r\n');
  await until('the folder to be free', () => !folderInUse(dir), 10000);
  fs.rmSync(dir, { recursive:true });
});
