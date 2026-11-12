'use strict';
// Reads the open windows for "what windows are open?" and the text of the front window for "read my screen", by
// running screen-list.py and screen-read.py (read-only, see there). Linux only for now; elsewhere, or when the
// accessibility service is off, the chat is told why.
const { execFile } = require('child_process');
const path = require('path');
const log = require('./log');
const S = require('./screen-lib');

const TIMEOUT_MS = 8000;

// Runs one of the helper scripts. Resolves to { data, error }: the parsed JSON, or the reason it failed. Never rejects.
function runHelper(script) {
  return new Promise((resolve) => {
    execFile('python3', ['-I', path.join(__dirname, script)], { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => {
      let data = null;
      try { data = JSON.parse(String(stdout).trim() || 'null'); } catch { data = null; }
      if (data && data.error) {
        resolve({ error: data.error });
        return;
      }
      if (err || !data) {
        resolve({ error: err ? err.message : 'bad output' });
        return;
      }
      resolve({ data });
    });
  });
}

// Resolves to { ok: true, windows } or { ok: false, reason }. Never rejects.
function openWindows() {
  if (process.platform !== 'linux') return Promise.resolve({ ok: false, reason: 'Listing open windows only works on Linux for now.' });
  return runHelper('screen-list.py').then(({ data, error }) => {
    if (error || !Array.isArray(data)) {
      log.warn('screens: could not read windows:', error || 'bad output');
      return { ok: false, reason: 'I could not read the open windows. Python with the AT-SPI accessibility bindings (gi) is needed.' };
    }
    return { ok: true, windows: S.valid(data) };
  });
}

// Resolves to { ok: true, text } (the chat text, see screen-lib readout) or { ok: false, reason }. Never rejects.
function frontText() {
  if (process.platform !== 'linux') return Promise.resolve({ ok: false, reason: 'Reading the screen only works on Linux for now.' });
  return runHelper('screen-read.py').then(({ data, error }) => {
    if (error || !data || typeof data !== 'object') {
      log.warn('screens: could not read the front window:', error || 'bad output');
      return { ok: false, reason: 'I could not read the front window. Python with the AT-SPI accessibility bindings (gi) is needed, and a window must be in front.' };
    }
    if (data.own) return { ok: false, reason: 'Wall-e\'s own window is in front. Click the window you want me to read, then ask me again.' };
    if (!Array.isArray(data.pieces)) return { ok: false, reason: 'I could not find a window in front to read.' };
    return { ok: true, text: S.readout(data.title, data.pieces) };
  });
}

// The raw front window for "operate: <task>": { own, title, pieces } or null when it cannot be read. Never rejects.
function frontWindow() {
  if (process.platform !== 'linux') return Promise.resolve(null);
  return runHelper('screen-read.py').then(({ data }) => (data && typeof data === 'object' ? {
    own: Boolean(data.own), title: String(data.title || ''), pieces: Array.isArray(data.pieces) ? data.pieces.filter((p) => typeof p === 'string') : [],
  } : null));
}

module.exports = { openWindows, frontText, frontWindow };
