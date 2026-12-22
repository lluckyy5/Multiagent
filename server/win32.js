// The Win32 console, process and file-lock calls Shed needs. Loaded only inside console-host.js.
// A console plays the part a tty has on a Mac: every program in one window shares it, and its id is "win:<window handle>".
import koffi from 'koffi';

const kernel = koffi.load('kernel32.dll'), ntdll = koffi.load('ntdll.dll'), user = koffi.load('user32.dll');
const COORD = koffi.struct('COORD', { X:'int16_t', Y:'int16_t' });
const RECT = koffi.struct('SMALL_RECT', { Left:'int16_t', Top:'int16_t', Right:'int16_t', Bottom:'int16_t' });
koffi.struct('CSBI', { size:COORD, cursor:COORD, attributes:'uint16_t', window:RECT, max:COORD });
koffi.struct('STARTUPINFOW', { cb:'uint32_t', r:'void *', desktop:'void *', title:'str16', x:'uint32_t', y:'uint32_t', xs:'uint32_t', ys:'uint32_t', xc:'uint32_t', yc:'uint32_t', fill:'uint32_t', flags:'uint32_t', show:'uint16_t', cbr:'uint16_t', r2:'void *', in:'void *', out:'void *', err:'void *' });
koffi.struct('PROCESS_INFORMATION', { process:'intptr_t', thread:'intptr_t', pid:'uint32_t', tid:'uint32_t' });

const FreeConsole = kernel.func('int __stdcall FreeConsole()');
const AttachConsole = kernel.func('int __stdcall AttachConsole(uint32_t pid)');
const GetConsoleWindow = kernel.func('intptr_t __stdcall GetConsoleWindow()');
const GetConsoleProcessList = kernel.func('uint32_t __stdcall GetConsoleProcessList(void *list, uint32_t count)');
const SetConsoleCtrlHandler = kernel.func('int __stdcall SetConsoleCtrlHandler(void *handler, int add)');
const GenerateConsoleCtrlEvent = kernel.func('int __stdcall GenerateConsoleCtrlEvent(uint32_t event, uint32_t group)');
const CreateFileW = kernel.func('intptr_t __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *sa, uint32_t mode, uint32_t flags, intptr_t template)');
const CloseHandle = kernel.func('int __stdcall CloseHandle(intptr_t h)');
const GetConsoleScreenBufferInfo = kernel.func('int __stdcall GetConsoleScreenBufferInfo(intptr_t h, _Out_ CSBI *info)');
const ReadConsoleOutputW = kernel.func('int __stdcall ReadConsoleOutputW(intptr_t h, void *cells, COORD size, COORD at, _Inout_ SMALL_RECT *region)');
const WriteConsoleInputW = kernel.func('int __stdcall WriteConsoleInputW(intptr_t h, void *records, uint32_t count, _Out_ uint32_t *written)');
const GetConsoleMode = kernel.func('int __stdcall GetConsoleMode(intptr_t h, _Out_ uint32_t *mode)');
const CreateProcessW = kernel.func('int __stdcall CreateProcessW(void *app, void *cmd, void *pa, void *ta, int inherit, uint32_t flags, void *env, str16 cwd, STARTUPINFOW *si, _Out_ PROCESS_INFORMATION *pi)');
const CreateToolhelp32Snapshot = kernel.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)');
const Process32FirstW = kernel.func('int __stdcall Process32FirstW(intptr_t h, void *entry)');
const Process32NextW = kernel.func('int __stdcall Process32NextW(intptr_t h, void *entry)');
const OpenProcess = kernel.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
const GetProcessTimes = kernel.func('int __stdcall GetProcessTimes(intptr_t h, void *created, void *exited, void *kernel, void *user)');
const GetLastError = kernel.func('uint32_t __stdcall GetLastError()');
const NtQueryInformationProcess = ntdll.func('int __stdcall NtQueryInformationProcess(intptr_t h, int cls, void *out, uint32_t size, void *ret)');
void user;

const INVALID = -1;
const RW = 0xC0000000, SHARE = 3, OPEN_EXISTING = 3;
SetConsoleCtrlHandler(null, 1); // Ctrl+C pressed in a window Shed is reading must not end this helper

// Runs `work` while attached to the console of `pid`. One console at a time, always released, because closing a
// window ends every program attached to it.
function attached(pid, work) {
  FreeConsole();
  if (!AttachConsole(pid)) return null;
  try { return work(); } finally { FreeConsole(); }
}
function withHandle(name, work) {
  const h = CreateFileW(name, RW, SHARE, null, OPEN_EXISTING, 0, 0);
  if (h === INVALID || h === 0) throw new Error(`${name} is not available (${GetLastError()}).`);
  try { return work(h); } finally { CloseHandle(h); }
}
function members() {
  let list = Buffer.alloc(64 * 4), n = GetConsoleProcessList(list, 64);
  if (n > 64) { list = Buffer.alloc(n * 4); n = GetConsoleProcessList(list, n); }
  return Array.from({ length:n }, (_, i) => list.readUInt32LE(i * 4)).filter(pid => pid !== process.pid);
}
// Which console a program is in, and every program in it.
export function consoleOf(pid) {
  return attached(pid, () => {
    const pids = members(), hwnd = GetConsoleWindow();
    return { con:`win:${hwnd || `p${Math.min(...pids)}`}`, pids };
  });
}

// The text on a window's screen, plus what its buffer still holds above it.
export function readConsole(pid, maxLines = 400) {
  return attached(pid, () => withHandle('CONOUT$', h => {
    const info = {};
    if (!GetConsoleScreenBufferInfo(h, info)) throw new Error('The window could not be read.');
    const width = info.size.X, height = info.window.Bottom - info.window.Top + 1;
    const end = Math.min(info.size.Y - 1, Math.max(info.window.Bottom, info.cursor.Y + height - 1));
    const lines = [];
    for (let top = Math.max(0, end - maxLines - height); top <= end; top += 50) {
      const rows = Math.min(50, end - top + 1), cells = Buffer.alloc(rows * width * 4);
      const region = { Left:0, Top:top, Right:width - 1, Bottom:top + rows - 1 };
      if (!ReadConsoleOutputW(h, cells, { X:width, Y:rows }, { X:0, Y:0 }, region)) throw new Error('The window could not be read.');
      for (let y = 0; y < rows; y++) {
        let line = '';
        for (let x = 0; x < width; x++) {
          const at = (y * width + x) * 4;
          if (cells.readUInt16LE(at + 2) & 0x200) continue; // right half of a wide character
          line += String.fromCharCode(cells.readUInt16LE(at) || 32);
        }
        lines.push(line.trimEnd());
      }
    }
    return lines.join('\n').trimEnd().split('\n').slice(-maxLines).join('\n');
  }));
}

// Puts key presses in a window's input. `allowed` sees every program in the window first, while still attached, so
// nothing is typed once the agent has gone.
export function writeKeys(pid, keys, allowed) {
  return attached(pid, () => {
    if (!allowed(members())) return 'not-running';
    return withHandle('CONIN$', h => {
      const mode = [0];
      GetConsoleMode(h, mode);
      for (let i = 0; i < keys.length; i += 200) {
        const part = keys.slice(i, i + 200), records = Buffer.alloc(part.length * 40);
        // Ctrl+C is a signal, not a key, for a program that leaves Windows to handle it.
        if (part.length === 1 && part[0].char === 3 && (mode[0] & 1)) { GenerateConsoleCtrlEvent(0, 0); continue; }
        part.forEach((key, k) => [1, 0].forEach((down, d) => {
          const at = (k * 2 + d) * 20;
          records.writeUInt16LE(1, at); records.writeInt32LE(down, at + 4); records.writeUInt16LE(1, at + 8);
          records.writeUInt16LE(key.vk || 0, at + 10); records.writeUInt16LE(key.scan || 0, at + 12);
          records.writeUInt16LE(key.char || 0, at + 14); records.writeUInt32LE(key.ctrl || 0, at + 16);
        }));
        for (let done = 0; done < part.length * 2;) {
          const written = [0];
          if (!WriteConsoleInputW(h, records.subarray(done * 20), part.length * 2 - done, written) || !written[0]) throw new Error('The window did not take the text.');
          done += written[0];
        }
      }
      return 'ok';
    });
  });
}

// Starts a command line in a console window of its own. Windows 11 shows it as a tab or window of Windows Terminal.
export function openConsole(commandLine, cwd, title) {
  const info = {};
  const cmd = Buffer.from(commandLine + '\0', 'utf16le');
  if (!CreateProcessW(null, cmd, null, null, 0, 0x10 | 0x400, null, cwd, { cb:koffi.sizeof('STARTUPINFOW'), title }, info)) throw new Error(`Windows could not open a new window (error ${GetLastError()}).`);
  CloseHandle(info.process); CloseHandle(info.thread);
  return info.pid;
}

const ENTRY = 568;
export function processes() {
  const snap = CreateToolhelp32Snapshot(2, 0), out = [];
  if (snap === INVALID) return out;
  try {
    const entry = Buffer.alloc(ENTRY);
    entry.writeUInt32LE(ENTRY, 0);
    for (let ok = Process32FirstW(snap, entry); ok; ok = Process32NextW(snap, entry)) {
      const name = entry.toString('utf16le', 44, 564);
      out.push({ pid:entry.readUInt32LE(8), ppid:entry.readUInt32LE(32), exe:name.slice(0, name.indexOf('\0')) });
    }
  } finally { CloseHandle(snap); }
  return out;
}
// When a process started (epoch ms) and its command line; blanks for one this account may not look at.
export function processDetail(pid) {
  const h = OpenProcess(0x1000, 0, pid);
  if (!h) return { started:0, args:'' };
  try {
    const time = Buffer.alloc(8), spare = Buffer.alloc(24);
    const started = GetProcessTimes(h, time, spare, spare.subarray(8), spare.subarray(16)) ? Number(time.readBigUInt64LE() / 10000n) - 11644473600000 : 0;
    const text = Buffer.alloc(66000), used = Buffer.alloc(4);
    const args = NtQueryInformationProcess(h, 60, text, text.length, used) === 0 ? text.toString('utf16le', 16, 16 + text.readUInt16LE(0)) : '';
    return { started, args };
  } finally { CloseHandle(h); }
}

// Which programs have a file open, through the Restart Manager (what `lsof` answers on a Mac).
let rm;
export function fileHolders(file) {
  rm ||= (lib => ({
    start:lib.func('uint32_t __stdcall RmStartSession(void *session, uint32_t flags, void *key)'),
    add:lib.func('uint32_t __stdcall RmRegisterResources(uint32_t session, uint32_t files, str16 *names, uint32_t apps, void *a, uint32_t services, void *s)'),
    list:lib.func('uint32_t __stdcall RmGetList(uint32_t session, void *needed, void *count, void *info, void *reasons)'),
    end:lib.func('uint32_t __stdcall RmEndSession(uint32_t session)'),
  }))(koffi.load('rstrtmgr.dll'));
  const session = Buffer.alloc(4), size = 668;
  if (rm.start(session, 0, Buffer.alloc(66)) !== 0) return [];
  const id = session.readUInt32LE();
  try {
    if (rm.add(id, 1, [file], 0, null, 0, null) !== 0) return [];
    const needed = Buffer.alloc(4), count = Buffer.alloc(4), info = Buffer.alloc(size * 16);
    count.writeUInt32LE(16);
    if (rm.list(id, needed, count, info, Buffer.alloc(4)) !== 0) return [];
    return Array.from({ length:count.readUInt32LE() }, (_, i) => info.readUInt32LE(i * size));
  } finally { rm.end(id); }
}
