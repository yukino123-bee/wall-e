'use strict';
// Background watcher: checks the disk now and then and tells Mark in the chat panel when it is nearly full.
const health = require('./health');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

let timer = null;
let level = null;

function check() {
  if (state.quitting) return;
  const r = health.diskAlert(level, health.disk());
  level = r.level;
  if (!r.message) return;
  emit({ type: 'text', text: r.message });
  showChat();
  log.info(`watch: disk alert at ${r.level}%`);
}

function start() {
  if (!settings.get('watchDisk') || timer) return;
  const ms = Math.max(1, Number(settings.get('watchMinutes')) || 10) * 60000;
  timer = setInterval(check, ms);
  setTimeout(check, 60000).unref(); // first look a minute after launch, after the startup card
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop };
