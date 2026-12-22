// Runs in the window Shed opens: starts one agent with its prompt, then leaves the window at its PowerShell prompt.
// The command and the prompt come from a private file, so no shell ever reads them.
import fs from 'node:fs';
import { spawnCommand } from './platform.js';

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
fs.rmSync(process.argv[2], { force:true });
process.on('SIGINT', () => {}); // Ctrl+C belongs to the agent
try {
  const [name, ...args] = job.argv;
  const child = spawnCommand(name, job.prompt ? [...args, job.prompt] : args, { stdio:'inherit', windowsHide:false });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} catch (error) { console.error(error.message); process.exitCode = 1; }
