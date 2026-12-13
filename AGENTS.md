# AGENTS.md — playbook for AI agents installing DSH Win Launcher

This file is the machine-facing contract for AI agents (Codex, Claude Code,
Kimi, etc.) asked to install or troubleshoot this launcher. Humans should use
README.md instead.

> **Compatibility/maintenance work:** read `MAINTAINER-GUIDE.md` before
> changing any launcher or DSH client file, and run `verify-launcher.ps1`
> afterwards. That guide records the local patches, invariants, and
> version-specific anchors; this install playbook does not.

## What this project is

A Windows launcher for DeepSeek Harness (DSH). It starts `dsh web` without a
console window, captures the authenticated URL (`dsh web: <url>?token=...`)
from server stdout, opens it in an app-mode Edge/Chrome window, and kills the
server process tree when that window closes.

## Environment contract

- Windows 10/11. Node.js on PATH or at `C:\Program Files\nodejs\node.exe`.
- Exactly one DSH install mode:
  - `source`: a DSH source checkout where `pnpm run build` has completed and
    `pnpm dsh web` works.
  - `npm`: `dsh` on PATH (`npm install -g @deepseek-ai/dsh`).
- Edge or Chrome installed (app-mode window). If neither exists, the launcher
  logs "no browser found" and leaves the server running without supervision.

## Install procedure

1. Resolve the script directory (the folder containing this file).
2. Determine the mode: ask the user, or detect — source checkout path given →
   `source`; `Get-Command dsh` succeeds → `npm`.
3. Run `powershell -ExecutionPolicy Bypass -File install.ps1` with
   `-DshRoot <path>` (source) or `-Npm` (npm). The script writes
   `launcher.config.json` next to `launcher.cjs` and creates
   `%USERPROFILE%\Desktop\DSH Web.lnk` pointing at `start-web.vbs`.
4. Verify: double-click equivalent is
   `wscript.exe "<dir>\start-web.vbs"`; then poll `http://127.0.0.1:3080/`
   until it answers (any HTTP status), and confirm
   `%TEMP%\dsh-web-launcher.log` ends with `browser spawned`.
5. Report: mode, config path, shortcut path, and the log's last lines.

## Boundaries

- Never modify the DSH source checkout or its config; the launcher only
  spawns its CLI.
- Never kill processes by port/pattern without listing the exact PIDs and
  their command lines to the user first.
- Never add Windows Defender exclusions silently; if script files are
  quarantined, explain and ask the user to approve the exclusion.
- `launcher.config.json` contains a local absolute path; it is gitignored and
  must never be committed.

## Troubleshooting probes (read-only)

- Log: `%TEMP%\dsh-web-launcher.log` — one line per lifecycle event.
- Port: `Get-NetTCPConnection -LocalPort 3080 -State Listen` — orphan check.
- Config: parse `launcher.config.json`; `mode`/`root`/`pnpm`/`args` keys are
  documented in README.md.
