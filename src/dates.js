'use strict';
// Dates Mark mentions in the chat ("remember that my exam is on 2026-11-05"). The chat panel is told the day before,
// at 09:00. They are kept in dates.json in the app's data folder, so they survive a restart. Pure functions are in
// date-lib.js.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./date-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 60000; // a check every minute: it also catches a warning after the computer slept
let timer = null;
let pending = []; // { id, date, text }

const file = () => path.join(app.getPath('userData'), 'dates.json');

function save() {
  try { fs.writeFileSync(file(), JSON.stringify(pending, null, 2)); } catch (err) { log.error('dates: could not save:', err.message); }
}

function check() {
  if (state.quitting) return;
  const due = L.dueItems(pending, Date.now());
  if (!due.length) return;
  pending = pending.filter((d) => !due.includes(d));
  save();
  due.forEach((d) => emit({ type: 'text', text: L.warningText(d.text, d.date) }));
  showChat();
  log.info(`dates: ${due.length} warning(s) shown`);
}

function add(text, date) {
  const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), date, text };
  pending.push(item);
  save();
  return item;
}

// The dates still waiting for their warning (a copy, so the caller cannot change the list).
function list() {
  return pending.slice();
}

// Removes the saved dates with these ids.
function remove(ids) {
  pending = pending.filter((d) => !ids.includes(d.id));
  save();
}

// A warning that was due while the app was closed is shown shortly after launch, once the panel is ready.
function start() {
  try { pending = L.valid(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { pending = []; }
  if (pending.length) log.info(`dates: ${pending.length} waiting`);
  timer = setInterval(check, CHECK_MS);
  setTimeout(check, 15000).unref();
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { add, list, remove, start, stop };
