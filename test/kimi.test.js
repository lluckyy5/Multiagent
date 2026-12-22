import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fakeCli, testPath, posix, removeDir } from './fake-cli.js';
import { agentName } from '../server/agents.js';
import { modelConfig } from '../server/models.js';

const until = async (check, what) => {
  for (let i = 0; i < 150; i++) { const value = await check().catch(() => null); if (value) return value; await new Promise(done => setTimeout(done, 100)); }
  throw new Error(`Timed out: ${what}`);
};

test('Kimi: its sessions are listed, K3 answers a message, and it never starts without Skip permissions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-kimi-'));
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), project = path.join(dir, 'project'), kimi = path.join(home, '.kimi-code');
  const session = path.join(kimi, 'sessions', 'wd_project_0123456789ab', 'session-one'), main = path.join(session, 'agents', 'main'), sub = path.join(session, 'agents', 'agent-0');
  for (const folder of [bin, project, main, sub, path.join(kimi, 'credentials')]) fs.mkdirSync(folder, { recursive:true });
  fs.writeFileSync(path.join(kimi, 'credentials', 'fixture.json'), '{}');
  fs.writeFileSync(path.join(kimi, 'config.toml'), 'default_model = "other"\n\n[models."kimi-code/k3"]\nmodel = "k3"\ncapabilities = ["thinking"]\ndisplay_name = "K3"\n\n[models."kimi-code/k3".overrides]\ndisplay_name = "ignored"\n\n[models.other]\nmodel = "o"\n');
  fs.writeFileSync(path.join(session, 'state.json'), JSON.stringify({ id:'session-one', cwd:posix(project), title:'Chart the lunar tides', archived:false }));
  if (!process.env.KIMI_CODE_HOME) assert.deepEqual(modelConfig('kimi', {}, home), { models:[{ id:'kimi-code/k3', label:'K3', description:'', enabled:true }, { id:'other', label:'other', description:'', enabled:false }], defaultModel:'kimi-code/k3' });
  const at = Date.now() - 60000, says = (kind, text) => ({ type:'context.append_message', message:{ role:'user', content:[{ type:'text', text }], origin:{ kind } }, time:at });
  const part = value => ({ type:'context.append_loop_event', event:{ type:'content.part', part:value }, time:at + 5 });
  const wire = [{ type:'profile.bind', modelAlias:'kimi-code/k3', time:at }, says('user', 'Chart the lunar tides'), says('injection', 'hidden reminder'), part({ type:'think', think:'private thought' }), part({ type:'text', text:'The tides are charted.' })];
  fs.writeFileSync(path.join(main, 'wire.jsonl'), wire.map(row => JSON.stringify(row)).join('\n') + '\n');
  fs.writeFileSync(path.join(sub, 'wire.jsonl'), JSON.stringify(says('user', 'a sub-agent')) + '\n');
  // Like the real one: replies on stdout as JSON lines, thinking on stderr, and exit code 4 when another window has the session.
  fakeCli(bin, 'kimi', `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'fixture'; exit 0; fi
printf '%s\\n' "$@" > "$KIMI_ARGS"
echo 'thinking about it' >&2
if grep -q busy "$KIMI_ARGS"; then echo 'session is held by another process' >&2; exit 4; fi
echo '{"role":"assistant","content":"Working on it.","tool_calls":[{"id":"1"}]}'
echo '{"role":"tool","tool_call_id":"1","content":"tool noise"}'
echo '{"role":"assistant","content":"Done by K3."}'
echo '{"role":"meta","type":"session.resume_hint","session_id":"session-new","command":"kimi -r session-new","content":"To resume"}'
`);
  const server = net.createServer(); await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port; await new Promise(done => server.close(done));
  const args = path.join(dir, 'args'), env = { ...process.env };
  delete env.KIMI_CODE_HOME;
  const child = spawn(process.execPath, ['server/index.js'], { cwd:path.resolve('.'), env:{ ...env, HOME:home, USERPROFILE:home, PATH:testPath(bin), LAYA_DATA_DIR:path.join(dir, 'data'), LAYA_TOKEN:'secret', LAYA_PRELOAD:'0', SHED_LAYA:'0', PORT:String(port), KIMI_ARGS:args }, stdio:'ignore' });
  try {
    const call = async (url, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, { headers:{ Authorization:'Bearer secret', 'Content-Type':'application/json' }, ...(body ? { method:'POST', body:JSON.stringify(body) } : {}) });
      return { status:response.status, ...await response.json() };
    };
    const finished = id => until(async () => (await call(`/api/tasks/${id}`)).task?.status.match(/completed|failed/) && (await call(`/api/tasks/${id}`)).task, 'the task to end');
    await until(async () => (await call('/api/harness-health')).harnesses.kimi.state === 'ready', 'Kimi to be ready');

    const listed = (await call('/api/sessions')).sessions.filter(s => s.harness === 'kimi');
    assert.deepEqual(listed.map(s => [s.id, s.title, s.cwd, s.currentModel]), [['kimi:session-one', 'Chart the lunar tides', project, 'kimi-code/k3']], 'one session, without its sub-agent');
    const { messages } = await call('/api/sessions/kimi%3Asession-one');
    assert.deepEqual(messages.map(m => [m.role, m.text]), [['user', 'Chart the lunar tides'], ['assistant', 'The tides are charted.']]);

    for (const body of [{ harness:'kimi', newSession:true }, { sessionId:'kimi:session-one' }]) {
      const refused = await call('/api/tasks', { prompt:'Plot the next month', ...body });
      assert.ok(refused.status >= 400 && /Skip permissions/.test(refused.error), JSON.stringify(refused));
    }
    assert.equal(fs.existsSync(args), false, 'nothing ran');

    const prompt = '--yolo is a word here\nand "quotes" & more';
    const sent = await call('/api/tasks', { prompt, sessionId:'kimi:session-one', skipPermissions:true });
    assert.equal(sent.status, 201, JSON.stringify(sent));
    const done = await finished(sent.task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.match(done.output, /Done by K3\./);
    assert.doesNotMatch(done.output + done.error, /tool noise|thinking about it/);
    assert.equal(fs.readFileSync(args, 'utf8').replaceAll('\r', '').trim(), [`--prompt=${prompt}`, '--output-format', 'stream-json', '--model', 'kimi-code/k3', '--session', 'session-one'].join('\n'), 'a message that starts with -- is still text');

    const busy = await finished((await call('/api/tasks', { prompt:'busy busy busy', harness:'kimi', newSession:true, newWorkspace:'tides', skipPermissions:true })).task.id);
    assert.equal(busy.status, 'failed');
    assert.match(busy.error, /held by another process/);
  } finally { const ended = new Promise(done => child.once('exit', done)); child.kill(); await ended; await removeDir(dir); }
});

test('the Kimi desktop app is not taken for an agent', () => assert.equal(agentName('Kimi.exe', '"D:\\Kimi\\Kimi.exe"'), ''));
