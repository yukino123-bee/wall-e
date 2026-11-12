'use strict';
// Background watcher: when new mail arrives in the Maildir folder set in settings (mailDir), tells Mark in the chat
// panel. Only the sender and subject are shown; nothing is read from the body, sent anywhere or marked as read.
const M = require('./mail-lib');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

let timer = null;
let seen = new Set();

function check() {
  if (state.quitting) return;
  const list = M.readNew(settings.get('mailDir'));
  const fresh = new Set(M.newIds(seen, list.map((m) => m.id)));
  list.forEach((m) => seen.add(m.id));
  if (!fresh.size) return;
  const text = M.notice(list.filter((m) => fresh.has(m.id)).reverse());
  emit({ type: 'text', text });
  showChat();
  log.info(`mail: ${fresh.size} new message(s)`);
}

function start() {
  const dir = settings.get('mailDir');
  if (!dir || timer) return;
  seen = new Set(M.readNew(dir).map((m) => m.id)); // what is already there at launch is not announced
  const ms = Math.max(1, Number(settings.get('mailMinutes')) || 2) * 60000;
  timer = setInterval(check, ms);
  log.info('mail: watching the new folder');
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop };
