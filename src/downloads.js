'use strict';
// Download alerts: looks at the Downloads folder every few seconds and tells Mark in the chat panel when a long
// download has finished, stopped before the end, or stopped growing. Only file names, sizes and times are read (no
// contents), nothing is moved or deleted, and only the top of the folder is looked at.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const L = require('./downloads-lib');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 5000;
const MAX_FILES = 3000; // a huge folder is only partly looked at
let timer = null;
let scanState = null;

function folder() {
  const set = String(settings.get('downloadsDir') || '').trim();
  if (set) return set === '~' || set.startsWith('~/') ? os.homedir() + set.slice(1) : path.resolve(os.homedir(), set);
  try { return app.getPath('downloads'); } catch { return path.join(os.homedir(), 'Downloads'); }
}

function shortName(dir) {
  const home = os.homedir();
  return dir === home || dir.startsWith(home + path.sep) ? '~' + dir.slice(home.length) : dir;
}

// The regular files at the top of the folder, or null when it cannot be read.
function entries(dir) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const out = [];
  for (const d of names) {
    if (out.length >= MAX_FILES) break;
    if (!d.isFile() || d.name.startsWith('.')) continue;
    try {
      const s = fs.statSync(path.join(dir, d.name));
      out.push({ name: d.name, size: s.size, mtimeMs: s.mtimeMs });
    } catch { /* gone between the listing and the look */ }
  }
  return out;
}

function tick() {
  if (state.quitting) return stop();
  const list = entries(folder());
  if (!list) return;
  const r = L.scan(scanState, list, Date.now());
  scanState = r.state;
  if (!r.messages.length) return;
  for (const text of r.messages) emit({ type: 'text', text });
  showChat();
  log.info(`downloads: ${r.messages.length} alert(s)`);
}

function start() {
  if (timer || !settings.get('downloadAlerts')) return;
  scanState = null; // the first look only learns what is already there
  tick();
  timer = setInterval(tick, CHECK_MS);
  log.info('downloads: watching the downloads folder');
}

function stop() {
  clearInterval(timer);
  timer = null;
}

// Handles a parsed chat command and returns the reply text.
function handle(cmd) {
  const where = shortName(folder());
  if (cmd.type === 'off') {
    settings.update({ downloadAlerts: false });
    stop();
    scanState = null;
    return 'Download alerts are off. Say "turn on download alerts" to have them back.';
  }
  if (cmd.type === 'on') {
    settings.update({ downloadAlerts: true });
    start();
    if (!fs.existsSync(folder())) return `Download alerts are on, but ${where} does not exist. Set downloadsDir in settings.json.`;
    return `Download alerts are on. I will tell you here when a long download in ${where} finishes, fails or gets stuck.`;
  }
  return L.status(scanState, Date.now(), Boolean(settings.get('downloadAlerts')) && Boolean(timer), where);
}

module.exports = { start, stop, handle };
