import test from 'node:test';
import assert from 'node:assert/strict';
import { listeningPorts, antigravityLiveState, antigravityLivePids, antigravityArgsPids, antigravityFooterMode, parseTerminalScreen } from '../server/live.js';

test('maps recent Antigravity DB statuses to live states only while Antigravity is running', () => {
  const now = Date.parse('2026-11-19T08:10:00Z');
  const recent = '2026-11-19T08:08:00Z';
  const stale = '2026-11-19T07:00:00Z';
  assert.equal(antigravityLiveState({ agStatus:'CASCADE_RUN_STATUS_RUNNING', updatedAt:recent }, true, now), 'working');
  assert.equal(antigravityLiveState({ agStatus:'CASCADE_RUN_STATUS_WAITING_FOR_USER', updatedAt:recent }, true, now), 'asking');
  assert.equal(antigravityLiveState({ agStatus:'CASCADE_RUN_STATUS_IDLE', updatedAt:recent }, true, now), '');
  assert.equal(antigravityLiveState({ agStatus:'CASCADE_RUN_STATUS_RUNNING', updatedAt:stale }, true, now), '');
  assert.equal(antigravityLiveState({ agStatus:'CASCADE_RUN_STATUS_RUNNING', updatedAt:recent }, false, now), '');
});

test('links live Antigravity CLI PIDs via presence lockfiles and conversation DBs', () => {
  const cli = 'C:\\Users\\dev\\.gemini\\antigravity-cli\\';
  const files = new Map([[`${cli}conversations\\conv-a.db`, 401], [`${cli}presence\\conv-a.lock`, 401], [`${cli}conversations\\conv-b.db`, 402], [`${cli}presence\\conv-c.lock`, 403]]);
  const processes = new Map([[401, 'antigravity'], [402, 'antigravity'], [403, 'claude']]);
  const pids = antigravityLivePids(files, processes);
  assert.equal(pids.get('conv-a'), 401);
  assert.equal(pids.get('conv-b'), 402);
  assert.equal(pids.has('conv-c'), false);
  assert.equal(antigravityFooterMode('some output\n auto · Gemini 4 Neon · high\n'), 'auto');
  assert.equal(antigravityFooterMode('some output\n plan · Gemini 4 Neon · high\n'), 'plan');
  assert.equal(antigravityFooterMode('some output\n accept-edits · Gemini 4 Neon · high\n'), 'edits');
});

test('links Antigravity PIDs from --conversation CLI args even without presence lockfiles', () => {
  const argsPids = antigravityArgsPids([
    { pid:70499, agent:'antigravity', args:'"C:\\Program Files\\Antigravity\\antigravity.exe" --conversation 36eb1d4b-1683-4f35-934b-bdfa48bcf4cb --model gemini-4-neon-high -i hi' },
    { pid:71042, agent:'agy', args:'agy --conversation=9dc5d8e4-a069-43c0-85e0-88295f014e07' },
    { pid:72000, agent:'', args:'node something.js --conversation 11111111-1111-1111-1111-111111111111' },
  ]);
  const processes = new Map([[70499, 'antigravity'], [71042, 'antigravity']]);
  const pids = antigravityLivePids(new Map(), processes, argsPids);
  assert.equal(pids.get('36eb1d4b-1683-4f35-934b-bdfa48bcf4cb'), 70499);
  assert.equal(pids.get('9dc5d8e4-a069-43c0-85e0-88295f014e07'), 71042);
  assert.equal(pids.has('11111111-1111-1111-1111-111111111111'), false);
});

test('classifies Antigravity terminal screens accurately as working, paused/open, or asking', () => {
  const runningScreen = [
    '○ Running (npm test) (ctrl+o to expand)',
    '⣻  Running command...',
    '────────────────────────────────────────────────────────────',
    '>',
    '────────────────────────────────────────────────────────────',
    'esc to cancel                               auto · Gemini 4 Neon · high',
  ].join('\n');
  assert.deepEqual(parseTerminalScreen(runningScreen, 'antigravity'), { asking:false, active:true, mode:'auto' });

  const pausedWithOldSpinner = [
    '○ Running (previous command)',
    'All done! Want me to continue?',
    '────────────────────────────────────────────────────────────',
    '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
    '────────────────────────────────────────────────────────────',
    '? for shortcuts                             auto · Gemini 4 Neon · high',
  ].join('\n');
  assert.deepEqual(parseTerminalScreen(pausedWithOldSpinner, 'antigravity'), { asking:false, active:false, mode:'auto' });

  const askingScreen = [
    'Allow running git push?',
    '  ❯ 1. Yes',
    '    2. No',
    'Enter to confirm · Esc to cancel',
  ].join('\n');
  assert.equal(parseTerminalScreen(askingScreen, 'antigravity').asking, true);
  assert.equal(parseTerminalScreen(askingScreen, 'antigravity').active, false);
});

test('finds the local ports an OpenCode process listens on', () => {
  const output = '  Proto  Local Address          Foreign Address        State           PID\r\n  TCP    127.0.0.1:4096         0.0.0.0:0              LISTENING       900\r\n  TCP    127.0.0.1:4378         0.0.0.0:0              LISTENING       901\r\n  TCP    127.0.0.1:5000         127.0.0.1:4096         ESTABLISHED     900\r\n';
  assert.deepEqual(listeningPorts(output, new Set([900])), [4096]);
});
