import fs from 'node:fs';
import path from 'node:path';
import { exec, spawn, spawnSync } from 'node:child_process';

// What differs between Windows and the Mac that Shed was first written for: finding and starting programs, stopping
// them with everything they started, shell commands and replacing files.
const windows = process.platform === 'win32';

// Where a command lives. PATH is read again on each call, so a tool installed later is found.
export function which(name) {
  const extensions = windows ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of String(process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const file = path.join(dir.replace(/^"|"$/g, ''), name + (path.extname(name).toLowerCase() === extension ? '' : extension));
      try { if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
    }
  }
  return '';
}

// npm installs a command as a .cmd file. Running one passes the arguments through cmd.exe, where a prompt could be read
// as commands, so Shed starts the program the .cmd file points to instead.
export function resolveCommand(name) {
  if (!windows) return { file:name, args:[] };
  const file = path.isAbsolute(name) ? name : which(name);
  if (!file) throw Object.assign(new Error(`${name} is not installed on this PC.`), { code:'ENOENT' });
  if (/\.exe$/i.test(file)) return { file, args:[] };
  const target = shimTarget(fs.readFileSync(file, 'utf8'));
  if (!target) throw new Error(`Shed cannot start ${path.basename(file)} safely, because it is a script and not a program.`);
  const program = path.resolve(path.dirname(file), target);
  return /\.exe$/i.test(program) ? { file:program, args:[] } : { file:process.execPath, args:[program] };
}
export function shimTarget(text) {
  const found = [...String(text).matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:c?js|mjs|exe))"/gi)].map(m => m[1]).filter(file => !/^node\.exe$/i.test(file));
  return found.at(-1) || '';
}
export function spawnCommand(name, args, options = {}) {
  const { file, args:before } = resolveCommand(name);
  return spawn(file, [...before, ...args], { windowsHide:true, ...options });
}
export function runCommandSync(name, args, options = {}) {
  try {
    const { file, args:before } = resolveCommand(name);
    return spawnSync(file, [...before, ...args], { windowsHide:true, ...options });
  } catch (error) { return { status:-1, stdout:'', stderr:error.message, error }; }
}

// Windows has no signal that a program can answer: ending an agent means ending it and every program it started.
export function killTree(pid) {
  if (!pid) return;
  if (windows) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide:true, timeout:10000 });
  else { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
}

// A command line from the project's own configuration, in cmd.exe (sh elsewhere), ended as a whole when time is up.
export function runShell(command, { cwd, env = process.env, timeout, maxBuffer = 4 * 1024 * 1024 }) {
  return new Promise(resolve => {
    let timedOut = false;
    const child = exec(command, { cwd, env, maxBuffer, encoding:'utf8', windowsHide:true }, (error, stdout, stderr) => {
      clearTimeout(timer);
      resolve({ error, stdout:stdout || '', stderr:stderr || '', timedOut });
    });
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeout);
  });
}

// Replaces a file in one step, so a crash or a reader never meets half of it. Windows refuses while another program
// has the file open, usually for a few milliseconds.
export function writeFileAtomic(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode:0o600 });
  for (let tries = 0; ; tries++) {
    try { return fs.renameSync(temp, file); }
    catch (error) {
      if (tries >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) { fs.rmSync(temp, { force:true }); throw error; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}
// Whether a window stands in this folder or a program has a file in it open. Windows then refuses to rename it, so
// renaming it and back is the test. Elsewhere such a folder can be deleted.
export function folderInUse(dir) {
  if (!windows) return false;
  const moved = `${dir}.shed-check`;
  try { fs.renameSync(dir, moved); } catch { return true; }
  for (let tries = 0; ; tries++) {
    try { fs.renameSync(moved, dir); return false; }
    catch (error) { if (tries >= 50) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  }
}
// Windows treats C:\Work and c:\work\ as the same folder.
export function samePath(a, b) {
  const plain = value => { const full = path.resolve(value || ''); return windows ? full.toLowerCase() : full; };
  return Boolean(a && b) && plain(a) === plain(b);
}
// Windows allows 32,767 characters on a command line. A longer prompt goes in a file; the start stays in place, because
// Shed finds the message in the transcript by its first words.
const LONGEST_PROMPT = 24000;
export function fitPrompt(text, file) {
  if (text.length <= LONGEST_PROMPT) return text;
  fs.mkdirSync(path.dirname(file), { recursive:true });
  fs.writeFileSync(file, text, { mode:0o600 });
  return `${text.slice(0, 2000)}\n\n[This message is longer. Read all of it first, in this file: ${file}]`;
}
