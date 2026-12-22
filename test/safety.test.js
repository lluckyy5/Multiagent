import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fakeCli, testPath } from './fake-cli.js';

// What must never happen to a person's files, messages and sign-in, each tried against a real server.
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding:'utf8', stdio:['ignore', 'pipe', 'ignore'] });
function repo(dir) {
  fs.mkdirSync(dir, { recursive:true });
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'config', 'user.email', 'dev@example.com'); git(dir, 'config', 'user.name', 'Dev'); git(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n'); git(dir, 'add', 'a.txt'); git(dir, 'commit', '-q', '-m', 'Initial');
  return dir;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(what, check) {
  for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await pause(200); }
  assert.fail(`Timed out waiting for ${what}`);
}
async function shed(t, prepare) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-safety-'))); // on Windows this can keep a short name, as a home folder can
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), data = path.join(dir, 'data'), transcripts = path.join(home, '.claude', 'projects', 'p');
  fs.mkdirSync(transcripts, { recursive:true }); fs.mkdirSync(data);
  fakeCli(bin, 'claude', '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nif [ "$1" = "auth" ]; then echo \'{"loggedIn":true}\'; exit 0; fi\necho \'{"type":"result","result":"Done."}\'\n');
  const session = (n, cwd) => {
    const id = `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
    fs.writeFileSync(path.join(transcripts, `${id}.jsonl`), ['user', 'assistant'].map(type => JSON.stringify({ type, sessionId:id, cwd, timestamp:'2026-10-01T10:00:00Z', message:{ role:type, content:[{ type:'text', text:`Work on part ${n} of the project` }] } })).join('\n') + '\n');
    return { id:`claude:${id}`, url:`/api/sessions/${encodeURIComponent(`claude:${id}`)}` };
  };
  const made = prepare({ dir, home, data, session });
  const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const server = spawn(process.execPath, ['server/index.js'], { cwd:path.resolve('.'), windowsHide:true, stdio:'ignore', env:{ ...process.env, HOME:home, USERPROFILE:home, PATH:testPath(bin), LAYA_DATA_DIR:data, LAYA_TOKEN:'safety-secret', SHED_LAYA:'0', LAYA_HEADLESS_CLAUDE:'1', PORT:String(port) } });
  t.after(async () => { server.kill(); await pause(300); fs.rmSync(dir, { recursive:true, force:true, maxRetries:10, retryDelay:200 }); });
  const call = async (url, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method:body ? 'POST' : 'GET', headers:{ Authorization:'Bearer safety-secret', 'Content-Type':'application/json', ...headers }, body:body && JSON.stringify(body) });
    return { ...(await res.json()), status:res.status };
  };
  await until('the server', async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/auth/status`)).ok; } catch { return false; } });
  await until('Claude', async () => (await call('/api/harness-health?force=1')).harnesses.claude.state === 'ready');
  return { ...made, port, server, call };
}

test('a git repository that is the whole home folder is never a project', async t => {
  const { home, one, call } = await shed(t, ({ home, session }) => {
    const folder = path.join(home, 'Shed Workspaces', 'notes');
    repo(home); fs.mkdirSync(folder, { recursive:true });
    return { home, one:session(1, folder) };
  });
  fs.writeFileSync(path.join(home, 'private.txt'), 'mine');
  assert.equal((await call(`${one.url}/changes`)).repo, false);
  assert.equal((await call(`${one.url}/checkpoints`, { label:'x' })).status, 400);
  assert.equal((await call(`${one.url}/git`, { action:'commit', message:'all' })).status, 400);
  assert.equal(git(home, 'log', '--oneline').trim().split('\n').length, 1);
});

test('a rewind deletes nothing it could not back up', async t => {
  const { project, one, call } = await shed(t, ({ dir, session }) => { const project = repo(path.join(dir, 'project')); return { project, one:session(1, project) }; });
  const { checkpoint } = await call(`${one.url}/checkpoints`, { label:'before' });
  fs.writeFileSync(path.join(project, 'work.txt'), 'two hours of work');
  // Git cannot snapshot a repository with no commit inside this one, so the backup fails.
  const inner = path.join(project, 'inner');
  fs.mkdirSync(inner); git(inner, 'init', '-q');
  const refused = await call(`${one.url}/checkpoints/${checkpoint.id}/revert`, {});
  assert.equal(refused.status, 400);
  assert.match(refused.error, /Nothing was changed/);
  assert.equal(fs.readFileSync(path.join(project, 'work.txt'), 'utf8'), 'two hours of work');
  // With a commit the backup works, but holds only a pointer to the inner repository: its files stay.
  repo(inner); fs.writeFileSync(path.join(inner, 'unsaved.txt'), 'keep');
  const done = await call(`${one.url}/checkpoints/${checkpoint.id}/revert`, {});
  assert.equal(done.status, 200, done.error);
  assert.ok(done.backup);
  assert.equal(fs.existsSync(path.join(project, 'work.txt')), false);
  assert.equal(fs.readFileSync(path.join(inner, 'unsaved.txt'), 'utf8'), 'keep');
});

test('a file sent from the phone stays out of the commit of a new worktree', async t => {
  const { project, port, call } = await shed(t, ({ dir, session }) => { const project = repo(path.join(dir, 'project')); session(1, project); return { project }; });
  const { id } = await (await fetch(`http://127.0.0.1:${port}/api/uploads`, { method:'POST', headers:{ Authorization:'Bearer safety-secret', 'X-File-Name':'bank.png' }, body:'secret' })).json();
  const { task, error } = await call('/api/tasks', { prompt:'Look at this picture', harness:'claude', cwd:project, newSession:true, attachments:[id] });
  assert.ok(task?.branch, error);
  assert.ok(fs.existsSync(path.join(task.cwd, '.shed', 'uploads', 'bank.png')));
  assert.equal(git(task.cwd, 'status', '--porcelain', '-uall').trim(), '');
});

test('letters split between two network packets arrive whole', async t => {
  const { port, one, call } = await shed(t, ({ dir, session }) => { const project = repo(path.join(dir, 'project')); return { one:session(1, project) }; });
  const prompt = 'नमस्ते, please review this 🙂', bytes = Buffer.from(JSON.stringify({ prompt, sessionId:one.id, harness:'auto', mode:'plan' })), cut = bytes.indexOf(Buffer.from('म')) + 1;
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host:'127.0.0.1', port, path:'/api/tasks', method:'POST', headers:{ Authorization:'Bearer safety-secret', 'Content-Length':bytes.length } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.write(bytes.subarray(0, cut)); setTimeout(() => req.end(bytes.subarray(cut)), 200);
  });
  assert.equal(status, 201);
  assert.equal((await call('/api/tasks')).tasks[0].title, prompt);
});

test('a queued message waits while its task cannot start, then goes', async t => {
  const { project, one, call } = await shed(t, ({ dir, session }) => { const project = repo(path.join(dir, 'project')); return { project, one:session(1, project) }; });
  fs.writeFileSync(path.join(project, '.shed'), 'a file where Shed needs a folder');
  assert.equal((await call(`${one.url}/queue`, { prompt:'Run the next step', mode:'plan' })).status, 201);
  await pause(1500);
  assert.equal((await call(`${one.url}/queue`)).items.length, 1);
  fs.rmSync(path.join(project, '.shed'));
  await until('the queue to empty', async () => (await call(`${one.url}/queue`)).items.length === 0);
  assert.equal((await call('/api/tasks')).tasks[0].title, 'Run the next step');
});

test('Shed keeps running when its task list cannot be saved', async t => {
  const { server, one, call } = await shed(t, ({ dir, data, session }) => {
    fs.mkdirSync(path.join(data, 'tasks.json', 'blocked'), { recursive:true });
    return { one:session(1, repo(path.join(dir, 'project'))) };
  });
  const { task, error } = await call('/api/tasks', { prompt:'Say hello', sessionId:one.id, harness:'auto', mode:'plan' });
  assert.ok(task, error);
  await until('the reply', async () => (await call(`/api/tasks/${task.id}`)).task.status === 'completed');
  assert.equal(server.exitCode, null);
});

test('another name for this PC is not local, and a stranger cannot lock the owner out', async t => {
  const { port, call } = await shed(t, () => ({}));
  assert.equal((await call('/api/password/setup', { password:'right-password' })).status, 200);
  const status = host => new Promise((resolve, reject) => http.get({ host:'127.0.0.1', port, path:'/api/me', headers:{ Host:host, Authorization:'Bearer safety-secret' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(await status(`127.0.0.1:${port}`), 200);
  assert.equal(await status(`localhost:${port}`), 200);
  assert.equal(await status(`evil.example:${port}`), 401, 'the token only works on the PC itself');
  const from = ip => ({ 'X-Forwarded-For':ip });
  for (let i = 0; i < 60; i++) assert.equal((await call('/api/auth', { password:'wrong' }, from(`9.9.9.${i}`))).status, 401);
  assert.equal((await call('/api/auth', { password:'right-password' }, from('9.9.9.99'))).status, 429);
  assert.equal((await call('/api/auth', { password:'right-password' })).status, 200);
});
