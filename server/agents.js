// Which agent a Windows process is. Installed with npm, an agent runs as node.exe, so its script says who it is.
const EXE = { codex:'codex', claude:'claude', gemini:'gemini', pi:'pi', opencode:'opencode', agy:'agy', antigravity:'antigravity' };
const SCRIPT = [[/[\\/]claude-code[\\/]/i, 'claude'], [/[\\/]@openai[\\/]codex[\\/]/i, 'codex'], [/[\\/]gemini-cli[\\/]/i, 'gemini'], [/[\\/]pi-coding-agent[\\/]/i, 'pi'], [/[\\/]opencode-ai[\\/]/i, 'opencode']];
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'fish', 'nu', 'wsl']);
export const baseName = exe => String(exe || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
export const isShell = exe => SHELLS.has(baseName(exe));

// Only the script's own path counts, never later arguments: a prompt can mention any agent.
export function agentName(exe, args = '') {
  const name = baseName(exe);
  if (Object.hasOwn(EXE, name)) return EXE[name];
  if (!['node', 'bun', 'deno'].includes(name)) return '';
  const words = [...String(args).matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]).slice(1);
  const script = words.find(word => !word.startsWith('-')) || '';
  return SCRIPT.find(([pattern]) => pattern.test(script))?.[1] || '';
}
