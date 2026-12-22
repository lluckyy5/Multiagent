# Multiagent

Control the coding agents on your Windows PC from your phone. The app is named **Shed for Windows**.

This is an unofficial Windows version of [Shed](https://github.com/IAmUnbounded/shed) by IAmUnbounded (commit `298ba86`, MIT licence). The architecture is the same. The Mac parts are replaced with Windows parts.

Shed shows the sessions of Claude Code, Codex, Gemini, Pi, OpenCode, Antigravity and Kimi. You can send a message, answer a question, look at the changes, and open a pull request. The agents run in normal windows on the PC, so you can continue there at any time.

## Install

You need Windows 10 (version 1809 or newer) or Windows 11. You do not need administrator rights for Shed itself.

```powershell
git clone https://github.com/lluckyy5/Multiagent.git
cd Multiagent
powershell -ExecutionPolicy Bypass -File install.ps1
```

The installer does these steps:

1. It installs Git, Node.js and `cloudflared` with `winget`, if they are missing.
2. It installs the npm packages.
3. It starts Shed in the background, and again at each sign-in.
4. It opens `http://localhost:4378`. Set your password there. Then scan the QR code with your phone.

| Option | Purpose |
|---|---|
| `-Port 4400` | Use a different port |
| `-Laya on` or `-Laya off` | Use the local AI model or not. It needs about 2 GB of memory. The default is off if the PC has less than 12 GB |
| `-NoOpen` | Do not open the browser |
| `-Uninstall` | Stop Shed and remove it from sign-in |

To update, run `git pull` and then run the installer again.

To run Shed manually: `npm ci`, `npm start`, and `npm run tunnel` in a second window.

## What replaces each Mac part

| Part | Mac version | This version |
|---|---|---|
| Terminal control | AppleScript and Terminal.app | Windows console functions, through one helper process (`console-host.js`, `win32.js`) |
| Name of a window | tty, for example `/dev/ttys004` | Console id, for example `win:196686` |
| Start of an agent | `do script` | A new PowerShell window that runs `agent-run.js` |
| Process list | `ps` | Toolhelp snapshot, one time each second (`processes.js`) |
| Files that a process has open | `lsof` | Restart Manager |
| Stop an agent | SIGTERM, then SIGKILL | Ctrl+C two times, then `taskkill` |
| npm commands | Scripts | Shed reads the `.cmd` file and starts the real program |
| Linked folders in a worktree | Symlink | Junction |
| Start at sign-in | launchd | `Run` registry entry and `service.js` |
| Start before sign-in | `shed-boot` | `bin/shed-boot.ps1` and Task Scheduler |

All other parts are the same: the security gate, routing, sessions, notifications, Git tools, checkpoints, comparison, queue, voice and agent-to-agent messages.

## What is different

- **iPhone Shortcut:** Windows cannot sign a Shortcut file. You make the Shortcut by hand one time. The steps are in **Settings → Share from iPhone**.
- **Codex desktop app:** Shed sends messages through `codex queue`. Shed cannot stop a turn. Stop it in the Codex app.
- **Agents in WSL:** Shed does not see them. It reads only the Windows home folder.
- **Windows Terminal:** the Terminal view shows the visible part of the window. Older lines are only in the window.
- **Agents that run as administrator:** Shed cannot read or type into these windows.

## Corrections to the original design

- State files are replaced in one step. A crash cannot remove your password or device list.
- A queued message stays in the queue until its task starts.
- Shed also saves a checkpoint after a turn in a window.
- Old checkpoints also remove their hidden Git reference.
- A line break in a message can never make a shell run a part of that message.
- A request counts as local only if it also uses the name `localhost` or `127.0.0.1`.
- A Git repository that is your full home folder is never a project. Shed does not commit or rewind there.
- A rewind stops if the backup before it fails. It does not delete a repository that is inside the project.
- Files from the phone stay out of commits in worktrees too.
- Hindi text and emoji arrive correctly in long messages.
- Wrong passwords from other addresses cannot stop your sign-in on the PC.
- Shed unlinks shared folders (for example `node_modules`) before it removes a worktree.

## Security

A person who can reach your agents can run code on your PC. Read these points:

- Shed listens only on this PC. Phones use the HTTPS link.
- A new device needs your password. It also needs a pairing code or your approval on the PC.
- Shed types only while the agent is in that window. It checks again before Return.
- **Repository setup commands:** if a repository has a `.shed.yaml` with `setup` commands, Shed runs them for each new worktree. `cmd.exe` runs them, so write them for Windows. Use only repositories that you trust.
- **Your own reverse proxy:** it must send `X-Forwarded-For`. Without this header, Shed can think that a remote device is local and skip the approval.
- **Data folder:** `.jev-data` is readable only by your account, administrators and Windows.

## Remote access

Select the mode in **Settings → Remote access** on the PC.

| Mode | Address | Note |
|---|---|---|
| Tailscale | Private and permanent | Recommended |
| Cloudflare Tunnel | Your own domain, permanent | Needs a tunnel token |
| Quick Tunnel | Temporary | No account. It does not support live events, so the page refreshes each 5 seconds |
| Custom or off | Your own proxy, or local only | See the security note |

The PC must be on and awake.

## Settings

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 4378 | Server port |
| `SHED_LAN` | off | 1 = allow plain HTTP on Wi-Fi |
| `SHED_LAYA` | on | 0 = do not use the AI model |
| `LAYA_DATA_DIR` | `.jev-data` | Data folder |
| `LAYA_HEADLESS_CLAUDE`, `_CODEX`, `_ANTIGRAVITY` | off | 1 = run without a window |
| `SHED_REMOTE_MODE` | auto | auto, tailscale, cloudflare, quick, custom, off |

The installer writes `PORT` and `SHED_LAYA` to `.jev-data\service.json`. Logs are in `.jev-data\server.log` and `.jev-data\tunnel.log`.

## Private data

This repository contains only source code. Shed writes private data on your PC when it runs. `.gitignore` keeps these files out of Git:

- `.jev-data\` has the password hash, device keys, push keys, tunnel token, messages and logs.
- `.laya-token` has the master token.
- `.shed\` has files that you sent from the phone.

Do not force these files into a commit with `git add -f`.

## Status

All tests and the installer pass on GitHub's Windows computers, with Node.js 20 and 24. These tests use stand-ins for the agents. Tests with real agents are not complete.

## Tests

```powershell
npm test
```

`test/terminal.test.js` opens real windows. It uses a stand-in for Claude, so it uses no tokens. The GitHub workflow in `.github/workflows/windows.yml` runs all tests and the installer on Windows.

## Licence

MIT. See [LICENSE](LICENSE). The copyright of the original work stays with its author.
