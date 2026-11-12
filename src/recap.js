'use strict';
// The last request Mark sent and whether its reply finished, kept in recap.json in the app's data folder, so
// "where did I leave off?" still works after a restart. Pure functions are in recap-lib.js.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./recap-lib');
const log = require('./log');

let current = null; // { at, text, done }

const file = () => path.join(app.getPath('userData'), 'recap.json');

function save() {
  try { fs.writeFileSync(file(), JSON.stringify(current, null, 2)); } catch (err) { log.error('recap: could not save:', err.message); }
}

// Called when Mark sends a request to an agent.
function begin(text) {
  const rec = L.record(text, Date.now());
  if (!rec) return;
  current = rec;
  save();
}

// Called when the agent's reply has finished.
function finish() {
  if (!current || current.done) return;
  current = { ...current, done: true };
  save();
}

// New clears the conversation, so the record goes too.
function clear() {
  current = null;
  save();
}

// The last request, or null when there is none yet.
function get() {
  return current ? { ...current } : null;
}

function start() {
  try { current = L.valid(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { current = null; }
}

module.exports = { begin, finish, get, clear, start };
