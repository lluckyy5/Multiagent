import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fakeCli, testPath, posix, removeDir } from './fake-cli.js';

const until = async (check, what) => {
  for (let i = 0; i < 300; i++) { const value = await check().catch(() => null); if (value) return value; await new Promise(done => setTimeout(done, 100)); }
  throw new Error(`Timed out: ${what}`);
};

test('a team: the lead asks the others, they ask each other, and only members with the right token can', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-team-'));
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), log = path.join(dir, 'log'), data = path.join(dir, 'data');
  for (const folder of [bin, log, path.join(home, '.kimi-code', 'credentials')]) fs.mkdirSync(folder, { recursive:true });
  fs.writeFileSync(path.join(home, '.kimi-code', 'credentials', 'fixture.json'), '{}');
  const shed = `node "${posix(path.resolve('bin/shed'))}"`;
  // Both fakes find out who they are from SHED_TEAM, as the real `shed` does.
  // The background sleep outlives a stop and keeps the output open, as a program that an agent started can.
  fakeCli(bin, 'claude', `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
if [ "$1" = "auth" ]; then echo '{"loggedIn":true}'; exit 0; fi
who=$(echo "$SHED_TEAM" | cut -d. -f2)
printf '%s\\n' "$@" >> "${posix(log)}/$who"
if [ "$who" = perplexity ]; then
  echo '{"type":"result","result":"Two tides a day (source: tides.example)","session_id":"p-1"}'; exit 0
fi
case "$2" in *"wait here"*) (cd / && sleep 45 &); echo started > "${posix(log)}/waiting"; sleep 4;; *"second message"*) ;; *)
  ${shed} ask kimi 'Write the "tide" table' > "${posix(log)}/answer" 2>&1
  ${shed} ask gemini hello > "${posix(log)}/stranger" 2>&1;;
esac
echo '{"type":"result","result":"All done","session_id":"c-1"}'
`);
  fakeCli(bin, 'kimi', `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
printf '%s\\n' "$@" >> "${posix(log)}/kimi"
fact=$(echo 'How many tides a day?' | ${shed} ask perplexity 2>/dev/null)
${shed} ask claude 'Are you there?' > "${posix(log)}/back" 2>&1
printf '{"role":"assistant","content":"Table made. %s"}\\n' "$fact"
echo '{"role":"meta","type":"session.resume_hint","session_id":"k-1"}'
`);
  const server = net.createServer(); await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port; await new Promise(done => server.close(done));
  const env = { ...process.env }; delete env.KIMI_CODE_HOME; delete env.SHED_TEAM;
  const child = spawn(process.execPath, ['server/index.js'], { cwd:path.resolve('.'), env:{ ...env, HOME:home, USERPROFILE:home, PATH:testPath(bin), LAYA_DATA_DIR:data, LAYA_TOKEN:'secret', LAYA_PRELOAD:'0', SHED_LAYA:'0', PORT:String(port) }, stdio:'ignore' });
  try {
    const call = async (url, body, token = 'secret') => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, { headers:{ Authorization:`Bearer ${token}`, 'Content-Type':'application/json' }, ...(body ? { method:'POST', body:JSON.stringify(body) } : {}) });
      return { status:response.status, ...await response.json() };
    };
    const ended = id => until(async () => { const { team } = await call(`/api/teams/${id}`); return team.status !== 'working' && team; }, 'the team to finish');
    const read = name => fs.readFileSync(path.join(log, name), 'utf8').replaceAll('\r', '');
    await until(async () => { const { harnesses } = await call('/api/harness-health'); return harnesses.kimi.state === 'ready' && harnesses.claude.state === 'ready'; }, 'both to be ready');

    const ask = { prompt:'Make a tide table', lead:'claude', members:['claude', 'kimi', 'perplexity'], newWorkspace:'tides', skipPermissions:true };
    assert.match((await call('/api/teams', { ...ask, skipPermissions:false })).error, /Skip permissions/);
    assert.match((await call('/api/teams', { ...ask, members:['claude'] })).error, /at least 2/);
    assert.match((await call('/api/teams', { ...ask, lead:'kimi', members:['claude', 'perplexity'] })).error, /lead must be/);
    assert.equal(fs.readdirSync(log).length, 0, 'nothing ran');

    const started = await call('/api/teams', ask);
    assert.equal(started.status, 201, JSON.stringify(started));
    assert.equal(JSON.stringify(started).includes('token'), false, 'the token stays on the PC');
    const team = await ended(started.team.id);
    assert.equal(team.turns[0].output, 'All done', JSON.stringify(team));
    assert.deepEqual(team.messages.map(x => [x.from, x.to, x.status]), [['claude', 'kimi', 'answered'], ['kimi', 'perplexity', 'answered']]);
    assert.match(read('answer'), /Table made\. Two tides a day \(source: tides\.example\)/);
    assert.match(read('stranger'), /no gemini on this team/);
    assert.match(read('back'), /waiting for your answer/, 'two members never wait on each other');
    assert.match(read('claude'), /--dangerously-skip-permissions/);
    assert.match(read('perplexity'), /dontAsk/);
    assert.doesNotMatch(read('perplexity'), /dangerously/, 'web research never runs without limits');

    assert.equal((await call(`/api/teams/${team.id}/message`, { prompt:'the second message' })).status, 201);
    assert.equal((await ended(team.id)).turns.length, 2);
    assert.match(read('claude'), /--resume\nc-1/, 'the lead continues its own session');

    const agent = JSON.parse(fs.readFileSync(path.join(data, 'agent.json'), 'utf8'));
    const forged = await call('/api/agent/ask', { to:'kimi', message:'hi', team:`${team.id}.claude.wrong` }, agent.key);
    assert.ok(forged.status >= 400, JSON.stringify(forged));

    const planned = await call('/api/teams', { ...ask, mode:'plan', newWorkspace:'plan' });
    await ended(planned.team.id);
    assert.match(read('claude').split('PLAN MODE')[1], /--permission-mode\nplan/);
    assert.doesNotMatch(read('claude').split('PLAN MODE')[1], /dangerously/);
    assert.match(read('kimi'), /PLAN MODE/, 'the members only plan too');

    const slow = await call('/api/teams', { ...ask, prompt:'wait here', members:['claude', 'perplexity'], skipPermissions:false });
    await until(async () => fs.existsSync(path.join(log, 'waiting')), 'the lead to start');
    assert.equal((await call(`/api/teams/${slow.team.id}/message`, { prompt:'more' })).status, 409);
    await call(`/api/teams/${slow.team.id}/stop`, {});
    assert.equal((await ended(slow.team.id)).status, 'cancelled');
  } finally { const closed = new Promise(done => child.once('exit', done)); child.kill(); await closed; await removeDir(dir); }
});
