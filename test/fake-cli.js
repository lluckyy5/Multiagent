// Fake agents for tests: a shell script that stands in for a real command. On Windows it gets the same .cmd file npm
// makes for a command, and Git's sh runs the script.
import fs from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
export function fakeCli(bin, name, script) {
  fs.mkdirSync(bin, { recursive:true });
  if (!windows) return fs.writeFileSync(path.join(bin, name), script, { mode:0o755 });
  fs.writeFileSync(path.join(bin, `${name}.sh`), script);
  fs.writeFileSync(path.join(bin, `${name}.cjs`), `const r = require('child_process').spawnSync('sh', [${JSON.stringify(path.join(bin, `${name}.sh`))}, ...process.argv.slice(2)], { stdio:'inherit' }); process.exit(r.status ?? 1);`);
  fs.writeFileSync(path.join(bin, `${name}.cmd`), `@ECHO off\r\n"%~dp0\\${name}.cjs" %*\r\n`);
}
// The fakes first, then only what a server needs: git and the system's own tools.
export const testPath = (...dirs) => [...dirs, ...(windows ? [process.env.PATH] : ['/usr/bin', '/bin'])].join(path.delimiter);
// A path inside a shell script or a JSON string in one.
export const posix = file => file.replaceAll('\\', '/');
// Windows refuses to delete a folder while a program that a test started still stands in it. This waits for that program
// (the longest one sleeps 4 seconds), and then only warns: an error here would hide what the test itself found.
export async function removeDir(dir) {
  for (let tries = 0; ; tries++) {
    try { return fs.rmSync(dir, { recursive:true, force:true }); }
    catch (error) { if (tries >= 40) return console.warn(`Left behind: ${error.message}`); await new Promise(done => setTimeout(done, 250)); }
  }
}
