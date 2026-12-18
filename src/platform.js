'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const IS_WAYLAND = IS_LINUX && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);
const WINDOWS_PATH_REFRESH_MS = 30_000;
let windowsPathCheckedAt = -Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function readWindowsPath() {
  const helper = path.join(__dirname, '..', 'native', 'windows-path', 'target', 'release', 'loq-windows-path.exe')
    .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  const options = { windowsHide: true, encoding: 'utf8', timeout: 4000 };
  if (fs.existsSync(helper)) {
    const result = spawnSync(helper, [], options);
    if (result.status === 0) return result.stdout;
  }
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")',
  ], options);
  return result.status === 0 ? result.stdout : '';
}

function syncWindowsPath() {
  const now = performance.now();
  if (now - windowsPathCheckedAt < WINDOWS_PATH_REFRESH_MS) return false;
  const extra = readWindowsPath().trim().split(';');
  windowsPathCheckedAt = performance.now();
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  extra.push(
    path.join(localApp, 'Programs', 'OpenAI', 'Codex', 'bin'),
    path.join(localApp, 'agy', 'bin'),
    path.join(appData, 'npm'),
  );
  const current = (process.env.PATH || process.env.Path || '').split(';').filter(Boolean);
  const seen = new Set(current.map((p) => p.toLowerCase()));
  let changed = false;
  for (const dir of extra) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!clean || seen.has(clean.toLowerCase())) continue;
    if (fs.existsSync(clean)) {
      current.push(clean);
      seen.add(clean.toLowerCase());
      changed = true;
    }
  }
  if (changed) process.env.PATH = current.join(';');
  return changed;
}

function isFile(file) {
  try {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false; // PATH can contain inaccessible drives or malformed entries.
  }
}

function findWindowsCommand(name) {
  if (/[:*?]/.test(name)) {
    return spawnSync('where.exe', [name], { windowsHide: true, stdio: 'ignore' }).status === 0;
  }
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const names = [name, ...extensions.map((ext) => name + ext)];
  const dirs = [process.cwd(), ...(process.env.PATH || '').split(';')];
  for (const entry of dirs) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (dir && names.some((file) => isFile(path.join(dir, file)))) {
      return true;
    }
  }
  return false;
}

// True when `cmd` can be started: a path that exists, or a name found on PATH.
function commandExists(cmd) {
  const bare = String(cmd).trim().replace(/^"(.*)"$/, '$1');
  if (!bare) return false;
  if (/[\\/]/.test(bare)) return fs.existsSync(bare);
  if (IS_WIN) {
    return findWindowsCommand(bare) || (syncWindowsPath() && findWindowsCommand(bare));
  }
  const r = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', bare], { stdio: 'ignore' });
  return r.status === 0;
}

module.exports = { IS_WIN, IS_MAC, IS_LINUX, IS_WAYLAND, sleep, killTree, commandExists };
