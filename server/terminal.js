import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { terminalCall } from './terminal-worker.js';
import { processTable, refreshProcesses } from './processes.js';
import { toKeys, actsAlone, RETURN } from './keys.js';
import { isShell } from './agents.js';
import { fitPrompt, killTree } from './platform.js';

// A window is known by its console id ("win:<number>"), which is what the rest of Shed calls a tty.
const CONSOLE = /^win:p?\d+$/;

// Claude Code writes ~/.claude/sessions/<pid>.json for each running interactive session, with its session ID and busy/idle status.
export function claudeLiveSessions() {
  const dir = path.join(os.homedir(), '.claude', 'sessions');
  const live = new Map();
  let names = [];
  try { names = fs.readdirSync(dir).filter(name => /^\d+\.json$/.test(name)); } catch { return live; }
  for (const name of names) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      // Windows reuses process numbers quickly, so the process must also still be Claude.
      if (!record.sessionId || !Number.isInteger(record.pid) || processTable().get(record.pid)?.agent !== 'claude') continue;
      live.set(record.sessionId, { pid:record.pid, status:record.status || '', statusUpdatedAt:record.statusUpdatedAt || 0, tty:ttyOf(record.pid) });
    } catch { /* A session may be writing its record. */ }
  }
  return live;
}

const namesOf = command => (Array.isArray(command) ? command : [command]).filter(Boolean);
export const ttyOf = pid => processTable().get(pid)?.con || '';
// When a process started (epoch ms), used to tell whether a window handle now belongs to a newer window.
export const processStartMs = pid => processTable().get(pid)?.started || 0;
export function pidOnTty(tty, command) {
  if (!tty) return null;
  const names = namesOf(command);
  for (const p of processTable().values()) if (p.con === tty && names.includes(p.agent)) return p.pid;
  return null;
}
// Windows has no foreground group: while an agent runs in a window, the shell under it waits, so the agent gets the
// keys. This is the last look (at most a second old); typing checks again inside the helper.
export const agentInForeground = (tty, command) => pidOnTty(tty, command) !== null;
// Whether a running Claude was started with skipping permissions on, or offered in its Shift+Tab cycle.
export const canSkipPermissions = pid => /(^|\s)--(allow-)?dangerously-skip-permissions(\s|$)/.test(processTable().get(pid)?.args || '');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function readTerminalAsync(tty, maxLines = 400) {
  return CONSOLE.test(tty) ? terminalCall('read', { con:tty, lines:maxLines }) : null;
}

// Types into the window. With `prompt`, the text goes first and Return a moment later, because agents treat a fast burst
// as a paste and a Return inside it as part of the text. With `agent`, the helper types only while that agent is in the
// window, and checks again before Return: if the agent has gone, the line is cleared instead of being run by the shell.
export async function typeIntoTerminalAsync(tty, text, { prompt = false, agent = '' } = {}) {
  const names = namesOf(agent);
  const send = async (keys, only = names) => {
    const result = await terminalCall('type', { con:tty, keys, agent:only });
    if (result === 'missing') throw new Error('That window is no longer open.');
    return result;
  };
  const gone = () => new Error(`${names[0]} is no longer running in that window.`);
  if (!prompt) {
    if (await send(actsAlone(text) ? toKeys(text) : [...toKeys(text), RETURN]) !== 'ok') throw gone();
    return;
  }
  // Claude reads pasted text between these marks as one block. Codex and Antigravity read keys on Windows, not marks.
  const block = names.includes('claude') ? `\u001b[200~${text.replaceAll('\u001b', '')}\u001b[201~` : text.replaceAll('\u001b', '');
  if (await send(toKeys(block)) !== 'ok') throw gone();
  await pause(600);
  if (await send([RETURN]) !== 'ok') {
    await send(toKeys('\u001b'), []).catch(() => {});
    throw new Error(`${names[0]} exited while the message was being typed.`);
  }
}

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-run.js');
const jobDir = () => { const dir = path.join(os.tmpdir(), 'shed-jobs'); fs.mkdirSync(dir, { recursive:true }); return dir; };
const quote = value => `'${String(value).replace(/'/g, "''")}'`;
function runnerLine(argv, promptFile) {
  let prompt = '';
  if (promptFile) {
    prompt = fitPrompt(fs.readFileSync(promptFile, 'utf8'), `${promptFile}.full.md`);
    fs.rmSync(promptFile, { force:true });
  }
  const job = path.join(jobDir(), `${crypto.randomUUID()}.json`);
  fs.writeFileSync(job, JSON.stringify({ argv, prompt }), { mode:0o600 });
  return `& ${quote(process.execPath)} ${quote(RUNNER)} ${quote(job)}`;
}
const opened = new Map(); // console id -> the shell Shed started in it
// Opens a new window running the command in cwd. The window stays at a PowerShell prompt when the agent ends.
export async function openTerminalAsync(cwd, argv, promptFile) {
  const line = runnerLine(argv, promptFile);
  const { con, pid } = await terminalCall('open', { command:`powershell.exe -NoLogo -NoExit -Command "${line}"`, cwd, title:`Shed: ${argv[0]}` });
  opened.set(con, pid);
  await refreshProcesses();
  return con;
}

// True when only shells are left in the window (the agent has exited), so typing goes to the shell and closing loses nothing.
async function onlyShellsOnTty(tty) {
  const members = CONSOLE.test(tty) ? await terminalCall('members', { con:tty }) : null;
  return Boolean(members?.length) && members.every(p => isShell(p.exe));
}
// Closes a window whose agent has ended, by telling its shell to exit.
export async function closeTerminalTab(tty) {
  if (!await onlyShellsOnTty(tty)) return { closed:false, reason:'busy' };
  await typeIntoTerminalAsync(tty, 'exit');
  await pause(1500);
  const left = await terminalCall('members', { con:tty });
  return { closed:left === null, reason:left === null ? '' : 'still open' };
}
// The same, only for a window this Shed opened itself: window numbers are reused, so its own shell must still be there.
export async function closeOwnWindow(tty) {
  const shell = opened.get(tty);
  if (!shell || !(await terminalCall('members', { con:tty }))?.some(p => p.pid === shell)) return { closed:false, reason:'not ours' };
  return closeTerminalTab(tty);
}
// Starts a command in a window whose agent has just ended (to restart it with other flags). Typed only while nothing but
// the shell is left in it, so it never lands in a running program.
export async function runInTab(tty, cwd, argv) {
  for (let waited = 0; !await onlyShellsOnTty(tty); waited += 250) {
    if (waited >= 3000) throw new Error('Something is still running in that window.');
    await pause(250);
  }
  await typeIntoTerminalAsync(tty, `Set-Location -LiteralPath ${quote(cwd)}; ${runnerLine(argv)}`);
}

// Everything a process started, found through parent numbers. A child older than its parent has a reused number.
function descendants(pid) {
  const all = [...processTable().values()], out = [];
  const visit = id => { for (const p of all) if (p.ppid === id && !out.includes(p.pid) && p.pid !== pid) { out.push(p.pid); visit(p.pid); } };
  visit(pid);
  return out;
}
// Ends an agent and the commands it is running, without touching the shell around it. The process must still be that
// agent (process numbers get reused). In a window it gets Ctrl+C twice first, which agents answer by closing properly.
export async function stopAgent(pid, command, { graceMs = 5000 } = {}) {
  const names = namesOf(command);
  const owned = async () => { await refreshProcesses(); const p = processTable().get(pid); return p && names.includes(p.agent) ? p : null; };
  const info = await owned();
  if (!info) return { stopped:false, reason:'not-running' };
  const children = descendants(pid);
  if (info.con) {
    for (let i = 0; i < 2; i++) { await typeIntoTerminalAsync(info.con, '\u0003', { agent:names }).catch(() => {}); await pause(300); }
    for (let waited = 0; waited < graceMs; waited += 250) {
      if (!await owned()) {
        for (const child of children) if (processTable().has(child)) killTree(child);
        return { stopped:true, forced:false };
      }
      await pause(250);
    }
  }
  killTree(pid);
  await pause(300);
  return { stopped:!await owned(), forced:true };
}
