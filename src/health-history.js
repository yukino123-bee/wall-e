'use strict';
// Notes battery health, temperature and disk use once an hour in health-history.json in the app's data folder, and
// tells Mark in the chat when one of them gets worse over days. Pure functions are in health-history-lib.js.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./health-history-lib');
const health = require('./health');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const SAMPLE_MS = 3600000;
let timer = null;
let data = { samples: [], said: {} };

const file = () => path.join(app.getPath('userData'), 'health-history.json');

function save() {
  try { fs.writeFileSync(file(), JSON.stringify(data)); } catch (err) { log.error('health history: could not save:', err.message); }
}

function sample() {
  if (state.quitting) return;
  const now = Date.now();
  const days = Math.max(14, Number(settings.get('healthHistoryDays')) || L.KEEP_DAYS);
  const d = { battery: health.battery(), temp: health.temperature(), disk: health.disk() };
  const before = data.samples.length;
  data.samples = L.record(data.samples, d, now, days);
  const r = L.alerts(data.samples, data.said, now);
  data.said = r.said;
  if (data.samples.length !== before || r.messages.length) save();
  if (!r.messages.length) return;
  r.messages.forEach((text) => emit({ type: 'text', text }));
  showChat();
  log.info(`health history: ${r.messages.length} warning(s) shown`);
}

// "how has my laptop been?"
function listing() {
  return L.listing(data.samples, Date.now());
}

function start() {
  if (!settings.get('healthHistory') || timer) return;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    data = { samples: L.valid(raw.samples), said: raw.said && typeof raw.said === 'object' ? raw.said : {} };
  } catch { data = { samples: [], said: {} }; }
  log.info(`health history: ${data.samples.length} samples`);
  timer = setInterval(sample, SAMPLE_MS);
  setTimeout(sample, 120000).unref(); // first sample two minutes after launch, after the startup card
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, listing };
