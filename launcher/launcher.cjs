// DSH Web Launcher
// Starts the DeepSeek Harness Web UI without a console window, captures the
// authenticated URL the server prints, opens it in an app-mode browser
// window, and stops the server when that window is closed.
//
// Two install modes are supported:
//   source - DSH built from a source checkout ("pnpm dsh web" works there)
//   npm    - DSH installed from npm ("dsh" / "npx @deepseek-ai/dsh" on PATH)
//
// Configuration: launcher.config.json next to this file (install.ps1 creates
// it), or the DSH_ROOT environment variable for source mode.

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const CONFIG_PATH = path.join(__dirname, 'launcher.config.json');
const LOG = path.join(os.tmpdir(), 'dsh-web-launcher.log');

// 2026-12-16 monorepo migration leftover: the old launcher directory could not
// be removed while the launcher.cjs started from it was still running (its
// CWD holds the directory). Now that a launcher runs from dsh-suite\launcher,
// retire the old copy and leave a junction to this directory. Idempotent;
// failures are only logged (the updater retries it on its next run).
const LEGACY_LAUNCHER_DIR = '%DSH_WORKSPACE%\\dsh\\launcher';

function finishMonorepoMigration() {
  try {
    const here = path.resolve(__dirname);
    if (here.toLowerCase() === LEGACY_LAUNCHER_DIR.toLowerCase()) return;
    let st = null;
    try { st = fs.lstatSync(LEGACY_LAUNCHER_DIR); } catch (e) { st = null; }
    if (st && st.isSymbolicLink()) return; // junction already in place
    if (st) fs.rmSync(LEGACY_LAUNCHER_DIR, { recursive: true, force: true });
    fs.symlinkSync(here, LEGACY_LAUNCHER_DIR, 'junction');
    log('monorepo migration: retired old launcher dir; junction ' + LEGACY_LAUNCHER_DIR + ' -> ' + here);
  } catch (e) {
    log('monorepo migration cleanup deferred: ' + e.message);
  }
}

function log(msg) {
  try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + msg + '\r\n'); } catch (e) {}
}

// The launch token is a full credential; never persist it in the log.
function redactUrl(value) {
  return String(value).replace(/([?&]token=)[^&\s]+/g, '$1***');
}

function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (e) {}
  const root = cfg.root || process.env.DSH_ROOT || null;
  const mode = cfg.mode || (root ? 'source' : 'npm');
  return {
    mode,
    root,
    pnpm: cfg.pnpm
      || path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
    args: Array.isArray(cfg.args) && cfg.args.length > 0 ? cfg.args : null,
  };
}

// Spawn plan per mode: [executable, arguments, cwd].
function serverPlan(cfg) {
  if (cfg.mode === 'source') {
    if (!cfg.root) return null;
    return [process.execPath, [cfg.pnpm, ...(cfg.args || ['dsh', 'web', '--no-open'])], cfg.root];
  }
  // npm mode: dsh is a .cmd shim, so it needs cmd.exe to launch.
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  return [cmd, ['/c', 'dsh', ...(cfg.args || ['web', '--no-open'])], os.homedir()];
}

function findBrowser() {
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pfx = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const candidates = [
    pfx + '\\Microsoft\\Edge\\Application\\msedge.exe',
    pf + '\\Microsoft\\Edge\\Application\\msedge.exe',
    pf + '\\Google\\Chrome\\Application\\chrome.exe',
    pfx + '\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find(p => { try { fs.accessSync(p); return true; } catch (e) { return false; } }) || null;
}

function killTree(pid) {
  // Synchronous on purpose: callers exit right after, and an async spawn
  // would be cancelled by process.exit() before taskkill even starts.
  const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  try { execFileSync(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) {}
}

// --- update-in-progress lock ------------------------------------------------
// update-dsh.ps1 writes update.lock while it may replace the DSH package. If
// the user reopens the launcher inside that window, DSH must NOT start yet: a
// fresh server loads native CUA binaries that npm is trying to rename (EBUSY,
// observed 2026-12-15). Wait for the lock to disappear, then start DSH.
const UPDATE_LOCK = path.join(__dirname, 'update.lock');
const UPDATE_LOCK_MAX_WAIT_MS = 5 * 60 * 1000;
const UPDATE_LOCK_STALE_MS = 15 * 60 * 1000;

function readUpdateLockInfo() {
  try { return JSON.parse(fs.readFileSync(UPDATE_LOCK, 'utf8')); } catch (e) { return null; }
}

function updateLockActive() {
  let stat;
  try { stat = fs.statSync(UPDATE_LOCK); } catch (e) { return false; }
  let started = stat.mtimeMs;
  let pid = null;
  const info = readUpdateLockInfo();
  if (info && typeof info === 'object') {
    if (info.pid) pid = info.pid;
    if (typeof info.startedAt === 'string') {
      const parsed = Date.parse(info.startedAt);
      if (Number.isFinite(parsed)) started = parsed;
    }
  }
  if (!Number.isFinite(started) || Date.now() - started > UPDATE_LOCK_STALE_MS) {
    log('update.lock is stale; ignoring it');
    try { fs.unlinkSync(UPDATE_LOCK); } catch (e) {}
    return false;
  }
  if (pid) {
    let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
    if (!alive) {
      log('update.lock owner pid ' + pid + ' is gone; ignoring it');
      try { fs.unlinkSync(UPDATE_LOCK); } catch (e) {}
      return false;
    }
  }
  return true;
}

async function waitForUpdateLock() {
  if (!updateLockActive()) return;
  const info = readUpdateLockInfo() || {};
  const started = Date.now();
  log('update in progress (update.lock pid=' + (info.pid || '?') + '); waiting before starting DSH');
  while (Date.now() - started < UPDATE_LOCK_MAX_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (!fs.existsSync(UPDATE_LOCK)) {
      log('update lock released after ' + Math.round((Date.now() - started) / 1000) + 's; continuing');
      return;
    }
  }
  log('update.lock still present after ' + Math.round((Date.now() - started) / 1000) + 's; continuing anyway');
}

(async () => {
  const cfg = loadConfig();
  log('launcher start, pid=' + process.pid + ', mode=' + cfg.mode);
  // Finish the monorepo migration once the previous launcher has exited.
  finishMonorepoMigration();

  const plan = serverPlan(cfg);
  if (!plan) {
    log('no DSH source root configured; create launcher.config.json or set DSH_ROOT');
    process.exit(1);
  }
  if (cfg.mode === 'source' && !fs.existsSync(cfg.pnpm)) {
    log('pnpm entry not found at ' + cfg.pnpm + '; set "pnpm" in launcher.config.json');
    process.exit(1);
  }
  process.env.PATH = process.env.PATH + ';' + path.join(process.env.APPDATA || '', 'npm');

  // If an update is being applied right now, let it finish first (bounded).
  await waitForUpdateLock();

  // 1. Start the dsh server hidden. --no-open: the launcher opens the browser
  //    itself once it sees the authenticated URL on stdout.
  let server;
  try {
    server = spawn(plan[0], plan[1], { cwd: plan[2], windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    log('spawn server FAILED: ' + e.message);
    process.exit(1);
  }
  server.on('error', (e) => log('server process error: ' + e.message));
  server.on('exit', (code) => log('server exited, code=' + code));
  log('server spawned, pid=' + server.pid);

  // 2. Watch server output for the line "dsh web: http://...?token=...".
  const url = await new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish(null), 240000);
    server.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/dsh web:\s*(https?:\/\/\S+)/);
      if (m) finish(m[1]);
      if (buf.length > 65536) buf = buf.slice(-32768);
    });
    server.stderr.on('data', (chunk) => {
      log('server stderr: ' + redactUrl(chunk.toString('utf8').slice(0, 500).trim()));
    });
    server.on('exit', () => finish(null));
  });

  if (!url) {
    log('no authenticated URL seen within 240s; stopping server');
    killTree(server.pid);
    process.exit(1);
  }
  log('got url: ' + redactUrl(url));

  // 3. Open the authenticated URL in an app-mode browser window running on a
  //    dedicated profile, so the process lifetime matches the window.
  const browser = findBrowser();
  log('browser: ' + browser);
  let app = null;
  if (browser) {
    const profile = path.join(os.tmpdir(), 'dsh-web-browser-profile');
    try {
      app = spawn(browser, [
        '--app=' + url,
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--start-maximized',
      ], { stdio: 'ignore' });
    } catch (e) {
      log('spawn browser FAILED: ' + e.message);
    }
    if (app) {
      app.on('error', (e) => log('browser process error: ' + e.message));
      log('browser spawned, pid=' + app.pid);
    }
  }
  if (!app) { log('no browser found; leaving server running'); process.exit(0); }

  // 4. When the app window closes, stop the server.
  await new Promise(r => app.on('exit', r));
  log('browser closed, stopping server');
  killTree(server.pid);

  // 5. Check the configured channel after the server is gone. The next launch
  //    then starts the newer build without delaying this window. The updater
  //    itself refuses to touch a running DSH instance.
  try {
    const updater = path.join(__dirname, 'update-dsh.vbs');
    const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
    if (fs.existsSync(updater)) {
      const checker = spawn(wscript, [updater], { detached: true, stdio: 'ignore', windowsHide: true });
      checker.unref();
      log('update check spawned after close');
    }
  } catch (e) {
    log('update check spawn failed: ' + e.message);
  }

  process.exit(0);
})();
