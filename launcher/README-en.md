<h1 align="center">DSH Win Quick Launcher</h1>
<p align="center">
  <strong>A handy Windows launcher for DeepSeek Harness: no terminal window, automatic auth token, service stops when the window closes</strong>
  <br />
  <em>Supports both source-built and npm-installed DSH · Agent-installable · Zero npm dependencies</em>
</p>

<p align="center">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/DeepSeek_Harness-4D6BFE?style=flat" alt="DeepSeek Harness" /></a>
  <img src="https://img.shields.io/badge/Node.js-339933?style=flat&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Windows-0078D6?style=flat&logo=windows&logoColor=white" alt="Windows" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow?style=flat" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="README.md">中文</a> · English
</p>

Using [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) means opening a terminal, running `pnpm dsh web` (or `dsh web`), and copying the tokenized URL from its output — every single time. This launcher compresses that routine into one double-click: desktop icon → server starts in the background → app window pops up → closing the window stops the service.

## Features

| Feature | Description |
|---|---|
| Windowless operation | Starts the server through a hidden WScript host; no console window ever appears |
| Automatic authentication | Captures the `dsh web: <url>?token=...` line from server output and uses the tokenized URL directly, skipping the authentication required page |
| Dual install modes | Works with both source-built DSH (`pnpm dsh web`) and npm-installed DSH (`dsh web`, i.e. `npm install -g @deepseek-ai/dsh` or `npx @deepseek-ai/dsh web`) |
| Agent-installable | Ships an [AGENTS.md](AGENTS.md) playbook — paste one prompt into your AI agent and it installs and verifies everything |
| App-mode window | Opens an independent Edge / Chrome `--app` window (no address bar, dedicated browser profile) |
| Close-to-stop | Watches the browser process and terminates the whole server process tree when the window closes |

> ⚠️ Pick **one** of this launcher and the sister plugin [dsh-web-window-companion](https://github.com/big0lives/dsh-web-window-companion): both share the same dedicated browser profile, and enabling both makes the windows kick each other off (flash-close) and stops the server by mistake. If you use the desktop icon, do not install the plugin.

## Quick Start

### Delegate to your AI agent (recommended)

Paste this prompt into the AI agent you use (Codex, Claude Code, Kimi, etc.):

```
Install DSH Win Quick Launcher for me. The repository is https://github.com/big0lives/dsh-win-quick-launcher. First read AGENTS.md and the README, confirm my machine meets the prerequisites (Windows, Node.js, DSH install mode), then follow the AGENTS.md steps to install and verify. Before acting, tell me exactly what you will change; stop and ask me first for antivirus exclusions, killing processes, credentials, or overwriting existing files.
```

The agent only reads and writes this repository's directory and creates one desktop shortcut; it does not touch your DSH checkout or your antivirus settings.

### Manual install

Prerequisites: Windows 10 / 11, Node.js, and one of the following — a DSH source checkout with `pnpm run build` completed, or an npm install (`npm install -g @deepseek-ai/dsh`, with the `dsh` command on PATH).

```bash
git clone https://github.com/big0lives/dsh-win-quick-launcher.git
cd dsh-win-quick-launcher
```

```powershell
# Source-built DSH: point at the source checkout
powershell -ExecutionPolicy Bypass -File install.ps1 -DshRoot D:\path\to\deepseek-harness

# npm-installed DSH:
powershell -ExecutionPolicy Bypass -File install.ps1 -Npm
```

Double-click the `DSH Web` icon on your desktop to start.

## Usage

Daily use after installation is zero-touch: double-click the desktop icon, wait a few seconds, and the app window opens already authenticated. Close the window and the service stops with it. The only signals you will ever perceive are the app window itself and log lines in `%TEMP%\dsh-web-launcher.log`.

### Troubleshooting & maintenance

| Symptom | Cause and remedy |
|---|---|
| Nothing happens after double-click | Inspect `%TEMP%\dsh-web-launcher.log`; every step is recorded |
| Page shows `dsh web authentication required` | The URL lacks the `?token=` parameter. The token is generated randomly per launch; entry is only possible through the launcher or the full URL printed in the terminal |
| Startup fails with `EADDRINUSE` in the log | Port 3080 is held by a previously orphaned server; end the corresponding node process in Task Manager and retry |
| Launcher scripts deleted by Windows Defender | The hidden-process plus process-management pattern can trigger a false positive; add this directory to the Defender exclusion list and reinstall |
| DSH build fails at `git rev-parse HEAD` | The DSH build script requires the source directory to be a git repository; for an extracted release archive run `git init && git commit` first, or set the `DSH_CLIENT_COMMIT_HASH` environment variable (7-40 hex characters) |

Rollback: delete the desktop shortcut and `launcher.config.json` to uninstall completely; the launcher writes no registry keys and never modifies DSH itself.

## Architecture & Principles

When each component triggers: `start-web.vbs` runs only on a shortcut double-click and merely attaches `launcher.cjs` to a hidden host; `launcher.cjs` spawns the DSH server and then watches exactly two things — the authenticated URL on stdout and the browser process lifetime. Window close is the sole stop signal, carried out by a synchronous `taskkill /T /F` from the launcher.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontSize': '14px', 'lineColor': '#64748B'}}}%%
flowchart TD
    A[Desktop shortcut<br/>DSH Web.lnk] --> B[start-web.vbs<br/>hidden WScript host]
    B --> C[launcher.cjs<br/>Node.js]
    C -->|spawn --no-open| D[dsh web server process<br/>pnpm in source mode / dsh in npm mode]
    D --> E{stdout captured<br/>dsh web: URL?}
    E -->|yes| F[app-mode browser window<br/>Edge / Chrome]
    E -->|240s timeout| G[taskkill /T /F<br/>kill process tree]
    F --> H{window closed?}
    H -->|yes| G

    classDef start fill:#3B82F6,stroke:#2563EB,color:#fff,stroke-width:2px
    classDef process fill:#10B981,stroke:#059669,color:#fff,stroke-width:2px
    classDef decision fill:#F59E0B,stroke:#D97706,color:#fff,stroke-width:2px
    classDef stop fill:#8B5CF6,stroke:#7C3AED,color:#fff,stroke-width:2px

    class A start
    class B,C,D,F process
    class E,H decision
    class G stop
```

Token mechanism: the DSH server generates a random in-memory token on every launch and prints `http://127.0.0.1:3080/?token=...` to stdout. The launcher passes `--no-open` to stop the server from opening a browser itself, captures that address, and opens it in app mode instead — yielding a monitorable browser process handle whose window-close event becomes the server stop signal.

### Agent protocol (automated — not for humans)

The machine-readable contract for installation and troubleshooting lives in [AGENTS.md](AGENTS.md): environment checks, per-mode install steps, verification (poll port 3080 and check the log's final `browser spawned` line), and boundaries (never modify DSH itself, list processes before killing any, Defender exclusions require user approval). This part is executed by the agent; users do not need to read it.

## Configuration

`launcher.config.json` is generated by `install.ps1` next to `launcher.cjs` (gitignored):

| Key | Description | Default |
|---|---|---|
| `mode` | `source` (source build) or `npm` (npm install) | `source` when `root` is set, otherwise `npm` |
| `root` | DSH source directory (required in source mode) | `DSH_ROOT` environment variable |
| `pnpm` | Path to the pnpm JS entry (source mode) | `%APPDATA%\npm\node_modules\pnpm\bin\pnpm.cjs` |
| `args` | Extra launch arguments | source: `["dsh", "web", "--no-open"]`; npm: `["web", "--no-open"]` |

## Project Structure

```
dsh-win-quick-launcher/
├── launcher.cjs          # Core launcher: spawn server, capture auth URL, watch window, stop server
├── start-web.vbs         # Windowless entry point invoked by the desktop shortcut
├── install.ps1           # Installer: config and desktop shortcut
├── AGENTS.md             # Install/troubleshoot playbook for AI agents
├── assets/
│   └── dsh-whale.ico     # Shortcut icon (DeepSeek whale)
├── .gitignore
├── LICENSE               # MIT
├── README.md             # 中文文档
└── README-en.md          # English documentation
```

## Tech Stack

| Technology | Purpose |
|---|---|
| Node.js `child_process` | Server spawn, stdout capture, browser process watch, process-tree termination |
| VBScript `WScript.Shell` | Hidden host that avoids a console window |
| PowerShell + WScript.Shell COM | Installation and desktop shortcut creation |

No npm dependencies. The icon is a DeepSeek brand asset taken from the [deepseek.com](https://www.deepseek.com) site icon, used only to identify the desktop shortcut.

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing`)
3. Commit your changes (`git commit -m 'feat: add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing`)
5. Open a Pull Request

## License

[MIT](LICENSE)

Maintained by @big0lives
