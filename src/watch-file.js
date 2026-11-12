'use strict';
// Watches one file at a time for "tell me when ~/Videos/out.mp4 finishes" and tells Mark in the chat panel once it stops
// changing. Only the file's size and time are read (no contents). Watches are kept in memory, so they end on a restart.
const fs = require('fs');
const os = require('os');
const L = require('./watch-file-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 5000;
const watches = new Map(); // resolved path -> { startedAt, state }
let timer = null;

function statOf(p) {
  try {
    const s = fs.statSync(p);
    return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
  } catch {
    return null;
  }
}

function say(text) {
  emit({ type: 'text', text });
  showChat();
}

function tick() {
  if (state.quitting) return stop();
  const now = Date.now();
  for (const [p, w] of watches) {
    const stat = statOf(p);
    const r = L.judge(w.state, stat, now);
    w.state = r.state;
    if (r.done) {
      watches.delete(p);
      say(L.finishedMessage(p, stat.size));
      log.info('watch: file stopped changing');
    } else if (L.expired(w.startedAt, now)) {
      watches.delete(p);
      say(L.giveUpMessage(p));
      log.info('watch: gave up');
    }
  }
  if (!watches.size) stop();
}

// Starts watching the file named in a chat message. Returns the resolved path.
function add(raw) {
  const p = L.resolvePath(raw, os.homedir());
  if (!watches.has(p)) watches.set(p, { startedAt: Date.now(), state: null });
  if (!timer) timer = setInterval(tick, CHECK_MS);
  log.info('watch: watching a file');
  return p;
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { add, stop };
