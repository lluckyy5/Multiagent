import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toKeys, actsAlone } from '../server/keys.js';
import { agentName, isShell } from '../server/agents.js';
import { shimTarget, fitPrompt, writeFileAtomic, samePath } from '../server/platform.js';
import { queueStore } from '../server/queue.js';

test('text becomes key presses, and a line break never presses Return', () => {
  assert.deepEqual(toKeys('a\nb').map(k => k.char), [97, 10, 98]);
  assert.equal(toKeys('one\r\ntwo\rthree').some(k => k.char === 13 || k.vk === 13), false, 'a shell must not run a line of a message');
  assert.deepEqual(toKeys('\u001b[B\u001b[A').map(k => k.vk), [0x28, 0x26]);
  assert.deepEqual(toKeys('\u001b[Z'), [{ vk:9, char:9, ctrl:0x10 }]);
  assert.equal(toKeys('\u001b[200~x\u001b[201~').map(k => String.fromCharCode(k.char)).join(''), '\u001b[200~x\u001b[201~');
  assert.deepEqual(toKeys('\u0007'), [], 'other control characters are dropped');
  assert.equal(toKeys('😀').length, 2);
  assert.ok(actsAlone('\u0003') && !actsAlone('1'));
});

test('an agent is known by its program or its script, never by what a prompt mentions', () => {
  assert.equal(agentName('claude.exe'), 'claude');
  assert.equal(agentName('node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\a b\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js" --resume x'), 'claude');
  assert.equal(agentName('node.exe', 'node C:/npm/node_modules/@openai/codex/bin/codex.js resume'), 'codex');
  assert.equal(agentName('node.exe', 'node server.js "look at node_modules/@anthropic-ai/claude-code/cli.js"'), '');
  assert.equal(agentName('notepad.exe', 'claude'), '');
  assert.ok(isShell('C:\\Windows\\System32\\cmd.exe') && isShell('pwsh.exe') && !isShell('claude.exe'));
});

test('the program behind an npm command file is found', () => {
  const js = '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
  assert.equal(shimTarget(js), 'node_modules\\@openai\\codex\\bin\\codex.js');
  assert.equal(shimTarget('@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*'), 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe');
  assert.equal(shimTarget('@echo hello'), '');
});

test('a prompt too long for a Windows command line goes in a file and keeps its first words', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-fit-')), file = path.join(dir, 'p.md');
  try {
    assert.equal(fitPrompt('short', file), 'short');
    const long = 'Rework the billing page. '.repeat(1500), fitted = fitPrompt(long, file);
    assert.ok(fitted.length < 3000 && fitted.startsWith(long.slice(0, 80)) && fitted.includes(file));
    assert.equal(fs.readFileSync(file, 'utf8'), long);
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});

test('state files are replaced whole, and a queued message stays until it is taken', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-state-')), file = path.join(dir, 's.json');
  try {
    writeFileAtomic(file, 'one'); writeFileAtomic(file, 'two');
    assert.equal(fs.readFileSync(file, 'utf8'), 'two');
    assert.deepEqual(fs.readdirSync(dir), ['s.json']);
    assert.ok(samePath(dir, dir + path.sep));
    const queue = queueStore(dir), item = queue.enqueue({ sessionId:'claude:1', prompt:'next' });
    assert.equal(queue.forSession('claude:1')[0].id, item.id);
    assert.equal(queueStore(dir).forSession('claude:1').length, 1, 'still there after a restart');
    queue.takeById(item.id);
    assert.equal(queueStore(dir).forSession('claude:1').length, 0);
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});
