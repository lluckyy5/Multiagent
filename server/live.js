import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { claudeLiveSessions, ttyOf, readTerminalAsync, canSkipPermissions } from './terminal.js';
import { processTable, watchOpenFiles } from './processes.js';
import { parseMenu } from './menu.js';

// Approval prompts and menus end with these lines; a session showing one is waiting on the user.
// Note: Antigravity CLI shows "esc to cancel" in its footer while *actively running* (the equivalent of Claude's
// "esc to interrupt"), so bare "esc to cancel" must NOT be treated as an approval prompt for Antigravity.
const askingPatterns = {
  claude:/Do you want to|Esc to cancel|Enter to confirm|❯\s*1\./,
  codex:/Would you like to|Allow .*\?|Press enter to confirm|esc to cancel|[›❯]\s*1\.\s/i,
  antigravity:/Do you want to|Allow .*\?|trust this|Proceed\?|\[y\/n\]|\(y\/n\)|enter Confirm|enter Toggle|Enter to confirm|Terms of Service|Choose your color scheme|[›❯]\s*1\.\s/i,
};
// Mid-turn, CLIs show "esc to interrupt" / "Working (" (Claude/Codex) or "esc to cancel" / braille spinner (Antigravity).
const activePattern = /esc to interrupt|Working \(/i;
const agActivePattern = /(?:^|\s)esc to cancel(?:\s|$)|esc to interrupt|Working \(|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⡿⣟⣯⣷⣾⣽⣻⢿]\s+\S|○\s+(?:Running|Thinking)\b/im;
const agIdleFooterPattern = /\?\s*for shortcuts/i;
const agCancelFooterPattern = /(?:^|\s)esc to cancel(?:\s|$)/i;
export const activeOnScreen = screen => activePattern.test(screen || '');
// Claude's footer names its permission mode (Shift+Tab changes it mid-session); with no mode named it asks first.
// Only a screen showing the input box counts, since a question or menu hides the footer.
export function footerMode(screen) {
  const text = String(screen || '');
  if (/bypass permissions on/i.test(text)) return 'skip';
  if (/auto mode on/i.test(text)) return 'auto';
  if (/accept edits on/i.test(text)) return 'edits';
  if (/plan mode on/i.test(text)) return 'plan';
  return /[─━]{10,}\s*\n\s*❯/.test(text) && /\n\s*❯[^\n]*\n\s*[─━]{10,}/.test(text) ? 'ask' : '';
}
export function antigravityFooterMode(screen) {
  const tail = String(screen || '').split('\n').map(l => l.trim()).filter(Boolean).slice(-4).join('\n');
  if (/(?:^|\s)plan\s*·/i.test(tail)) return 'plan';
  if (/(?:^|\s)accept-edits\s*·/i.test(tail)) return 'edits';
  if (/(?:^|\s)auto\s*·/i.test(tail)) return 'auto';
  return '';
}
export function parseTerminalScreen(screen, harness) {
  const text = String(screen || '');
  if (!harness || !askingPatterns[harness]) return { asking:false, active:false, mode:'' };
  if (harness === 'antigravity') {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const footer = lines.slice(-3).join('\n');
    const tail = lines.slice(-14).join('\n');
    const runningInputBox = agCancelFooterPattern.test(footer) && /[─━]{8,}\n>\s*\n[─━]{8,}/m.test(lines.slice(-6).join('\n'));
    const menu = runningInputBox ? null : parseMenu(text);
    const asking = !runningInputBox && (Boolean(menu) || askingPatterns.antigravity.test(tail));
    let active = false;
    if (!asking) {
      // Antigravity's bottom footer is authoritative: "esc to cancel" = actively running, "? for shortcuts" = idle/paused.
      if (agCancelFooterPattern.test(footer)) active = true;
      else if (agIdleFooterPattern.test(footer)) active = false;
      else active = agActivePattern.test(tail);
    }
    return { asking, active, mode:antigravityFooterMode(text) };
  }
  return {
    asking: askingPatterns[harness].test(text),
    active: activePattern.test(text),
    mode: harness === 'claude' ? footerMode(text) : '',
  };
}
// Reading a Terminal window takes about 0.3 seconds. Readings are refreshed in the background (at most every
// 1.8 seconds per window) and the last one is returned straight away, so session discovery never waits on Terminal.
const screenCache = new Map();
export function terminalState(tty, harness) {
  if (!tty || !askingPatterns[harness]) return { asking:false, active:false };
  const key = `${tty}:${harness}`;
  let entry = screenCache.get(key);
  if (!entry) { entry = { at:0, state:{ asking:false, active:false }, pending:false }; screenCache.set(key, entry); }
  if (!entry.pending && Date.now() - entry.at > 1800) {
    entry.pending = true;
    readTerminalAsync(tty, 18)
      .then(screen => { entry.state = parseTerminalScreen(screen, harness); })
      .catch(() => {})
      .finally(() => { entry.at = Date.now(); entry.pending = false; });
  }
  return entry.state;
}
export const terminalIsAsking = (tty, harness) => terminalState(tty, harness).asking;
// Claude's own status: busy (mid-turn), waiting (needs the person's input) or idle. Its footer covers the gaps,
// such as a turn that is waiting on its own background work.
export function claudeLiveState(info) {
  if (info.status === 'waiting') return 'asking';
  const screen = terminalState(info.tty, 'claude');
  if (screen.asking) return 'asking';
  return info.status === 'busy' || screen.active ? 'working' : 'open';
}

const processHarness = { codex:'codex', claude:'claude', gemini:'gemini', pi:'pi', opencode:'opencode', agy:'antigravity', antigravity:'antigravity' };

export function antigravityLiveState(session, running, now = Date.now()) {
  if (!running || !session?.agStatus) return '';
  if (now - Date.parse(session.updatedAt) > 30 * 60 * 1000) return '';
  if (/WAITING/i.test(session.agStatus)) return 'asking';
  if (session.agStatus === 'CASCADE_RUN_STATUS_RUNNING') return 'working';
  return '';
}

// Antigravity processes started with `--conversation <id>`.
export function antigravityArgsPids(processes = processTable().values()) {
  const map = new Map();
  for (const { pid, agent, args } of processes) {
    if (!['agy', 'antigravity'].includes(agent)) continue;
    const conv = String(args || '').match(/--conversation(?:=|\s+)"?([0-9a-f-]{8,64})/i)?.[1];
    if (conv) map.set(conv, pid);
  }
  return map;
}

// Antigravity CLI keeps open ~/.gemini/antigravity-cli/presence/<id>.lock and conversations/<id>.db (not transcript.jsonl),
// and also receives `--conversation <id>` on its command line when resumed.
export function antigravityLivePids(files, processes = null, argsPids = null) {
  const best = new Map();
  for (const [filePath, pid] of files) {
    if (processes && processes.get(pid) !== 'antigravity') continue;
    const match = filePath.match(/[/\\]antigravity-cli[/\\](presence|conversations|brain)[/\\]([^/\\]+)$/);
    if (!match) continue;
    let id = '', priority = 0;
    if (match[1] === 'presence' && match[2].endsWith('.lock')) { id = match[2].slice(0, -5); priority = 3; }
    else if (match[1] === 'conversations' && match[2].endsWith('.db')) { id = match[2].slice(0, -3); priority = 2; }
    else if (match[1] === 'brain') { id = match[2]; priority = 1; }
    if (!id) continue;
    const prev = best.get(id);
    if (!prev || priority > prev.priority) best.set(id, { pid, priority });
  }
  if (argsPids) {
    for (const [id, pid] of argsPids) {
      if (processes && processes.get(pid) !== 'antigravity') continue;
      if (!best.has(id)) best.set(id, { pid, priority: 2 });
    }
  }
  return new Map([...best].map(([id, info]) => [id, info.pid]));
}

export function antigravityConversationForPid(pid) {
  if (!pid) return '';
  const files = new Map([...openFiles()].filter(([, holder]) => holder === pid));
  let chosen = '', bestPriority = 0;
  for (const [filePath] of files) {
    const match = filePath.match(/[/\\]antigravity-cli[/\\](presence|conversations|brain)[/\\]([^/\\]+)$/);
    if (!match) continue;
    let id = '', priority = 0;
    if (match[1] === 'presence' && match[2].endsWith('.lock')) { id = match[2].slice(0, -5); priority = 3; }
    else if (match[1] === 'conversations' && match[2].endsWith('.db')) { id = match[2].slice(0, -3); priority = 2; }
    else if (match[1] === 'brain') { id = match[2]; priority = 1; }
    if (id && priority > bestPriority) { chosen = id; bestPriority = priority; }
  }
  if (chosen) return chosen;
  return [...antigravityArgsPids([processTable().get(pid) || {}])][0]?.[0] || '';
}

const agentPids = () => new Map([...processTable().values()].filter(p => p.agent).map(p => [p.pid, processHarness[p.agent]]));

// The files whose holder says which session a process has open: recent transcripts, and Antigravity's lock and database files.
const WEEK = 7 * 24 * 3600 * 1000;
let candidates = [];
function newest(dir, extension, limit) {
  try {
    return fs.readdirSync(dir).filter(name => name.endsWith(extension)).map(name => path.join(dir, name))
      .map(file => ({ file, at:fs.statSync(file).mtimeMs })).filter(x => Date.now() - x.at < WEEK).sort((a, b) => b.at - a.at).slice(0, limit).map(x => x.file);
  } catch { return []; }
}
function chooseCandidates(sessions) {
  const cli = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const transcripts = sessions.filter(s => s.file && ['codex', 'gemini', 'pi'].includes(s.harness) && Date.now() - Date.parse(s.updatedAt) < WEEK)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 40).map(s => s.file);
  candidates = [...newest(path.join(cli, 'presence'), '.lock', 20), ...newest(path.join(cli, 'conversations'), '.db', 20), ...transcripts];
}
const openFiles = () => watchOpenFiles(candidates);

export function codexWorkState(file) {
  try {
    const fd = fs.openSync(file, 'r');
    let text;
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, 128 * 1024);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally { fs.closeSync(fd); }
    let last = '';
    for (const line of text.split('\n')) {
      if (!line.includes('task_started') && !line.includes('task_complete') && !line.includes('turn_aborted')) continue;
      try {
        const row = JSON.parse(line);
        if (row.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(row.payload?.type)) last = row.payload.type;
      } catch { /* A live write may be incomplete. */ }
    }
    return last === 'task_started' ? 'working' : 'open';
  } catch { return 'open'; }
}

// OpenCode answers which sessions are busy on a local port. Asked in the background, at most every 5 seconds; the last
// answer is used meanwhile.
let opencode = { at:0, pending:false, statuses:new Map() };
function opencodeStatuses(processes) {
  const pids = new Set([...processes].filter(([, name]) => name === 'opencode').map(([pid]) => pid));
  if (!pids.size) return new Map();
  if (!opencode.pending && Date.now() - opencode.at > 5000) {
    opencode.pending = true;
    askOpencode(pids).then(statuses => { opencode.statuses = statuses; }).catch(() => {}).finally(() => { opencode.at = Date.now(); opencode.pending = false; });
  }
  return opencode.statuses;
}
// `netstat -ano` rows end with the process number; a listening socket has the foreign address 0.0.0.0:0 or [::]:0.
export function listeningPorts(output, pids) {
  return [...new Set(String(output).split('\n').flatMap(line => {
    const m = line.trim().match(/^TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)$/);
    return m && pids.has(Number(m[2])) ? [Number(m[1])] : [];
  }))];
}
async function askOpencode(pids) {
  const output = await new Promise(resolve => execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide:true, timeout:5000, maxBuffer:4 * 1024 * 1024 }, (error, stdout) => resolve(stdout || '')));
  for (const port of listeningPorts(output, pids)) for (const endpoint of ['/session/status', '/api/session/status']) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, { signal:AbortSignal.timeout(2000) });
      const data = response.ok && await response.json();
      if (data && typeof data === 'object' && !Array.isArray(data)) return new Map(Object.entries(data));
    } catch { /* Try another local OpenCode endpoint. */ }
  }
  return new Map();
}

export function liveSessionStates(sessions) {
  const processes = agentPids();
  chooseCandidates(sessions);
  const files = openFiles();
  const statuses = opencodeStatuses(processes);
  const claude = claudeLiveSessions();
  const hasAntigravity = [...processes.values()].includes('antigravity');
  const agPids = antigravityLivePids(files, processes, hasAntigravity ? antigravityArgsPids() : null);
  const states = new Map();
  for (const session of sessions) {
    const pid = session.file && files.get(session.file);
    const claudeLive = session.harness === 'claude' && claude.get(session.nativeId);
    const agPid = session.harness === 'antigravity' && !session.agAppOnly ? agPids.get(session.nativeId) : null;
    if (claudeLive) {
      const mode = terminalState(claudeLive.tty, 'claude').mode;
      states.set(session.id, { liveState:claudeLiveState(claudeLive), livePid:claudeLive.pid, tty:claudeLive.tty, ...(mode ? { permissions:mode } : {}) });
    } else if (agPid) {
      const tty = ttyOf(agPid);
      const dbState = antigravityLiveState(session, true);
      if (tty) {
        const screen = terminalState(tty, 'antigravity');
        const liveState = screen.asking ? 'asking' : dbState || (screen.active ? 'working' : 'open');
        const permissions = canSkipPermissions(agPid) ? 'skip' : screen.mode || '';
        states.set(session.id, { liveState, livePid:agPid, tty, ...(permissions ? { permissions } : {}) });
      } else {
        states.set(session.id, { liveState:dbState || 'working', livePid:agPid, tty:'' });
      }
    } else if (pid && processes.get(pid) === session.harness) {
      const tty = ttyOf(pid);
      const screen = session.harness === 'codex' ? terminalState(tty, 'codex') : null;
      const liveState = session.harness === 'codex' ? (screen.asking ? 'asking' : screen.active ? 'working' : codexWorkState(session.file))
        : session.harness === 'antigravity' ? (antigravityLiveState(session, true) || (Date.now() - Date.parse(session.updatedAt) < 90000 ? 'working' : 'open'))
        : Date.now() - Date.parse(session.updatedAt) < 90000 ? 'working' : 'open';
      states.set(session.id, { liveState, livePid:pid, tty });
    } else if (session.harness === 'opencode' && statuses.has(session.nativeId)) {
      const status = statuses.get(session.nativeId);
      states.set(session.id, { liveState:status?.type === 'busy' ? 'working' : 'open' });
    } else if (session.harness === 'antigravity') {
      const liveState = antigravityLiveState(session, hasAntigravity);
      if (liveState) states.set(session.id, { liveState });
    }
  }
  return states;
}
