'use strict';
// Reminders Mark sets in the chat ("remind me in 20 minutes to ...", "remind me at 3pm to ...", "remind me every day
// at 8 to ..."). They are kept in reminders.json in the app's data folder, so they survive a restart. When one comes
// due, the chat panel opens and shows it; a repeating one is then set for its next day. An alarm ("wake me up every day
// at 5am") also rings: a sound and the voice every RING_GAP_MS until "stop alarm", Stop or New, for up to RING_MS. While
// an alarm is due within AWAKE_MS, idle sleep is blocked (GNOME suspends after 15 minutes idle, and a sleeping laptop
// cannot ring); a closed lid still suspends.
const { app, powerSaveBlocker } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./reminder-lib');
const log = require('./log');
const speech = require('./speech');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const timers = new Map(); // id -> timeout
let pending = []; // { id, due (ms), text, days?, h?, m? } (days, h and m only for a repeating reminder)
const CHECK_MS = 10 * 60000; // timers are re-checked at least this often, so a laptop that slept still fires on time

const RING_MS = 10 * 60000;
const RING_GAP_MS = 20000;
const AWAKE_MS = 12 * 3600000;
const SOUND = '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga'; // shortcut: freedesktop sound theme path, Linux only
let ringTimer = null;
let ringUntil = 0;
let awake = null; // powerSaveBlocker id

const file = () => path.join(app.getPath('userData'), 'reminders.json');

function save() {
  try { fs.writeFileSync(file(), JSON.stringify(pending, null, 2)); } catch (err) { log.error('reminders: could not save:', err.message); }
  keepAwake();
}

function keepAwake() {
  const soon = pending.some((p) => p.alarm && p.due - Date.now() < AWAKE_MS);
  if (soon && awake === null) { awake = powerSaveBlocker.start('prevent-app-suspension'); log.info('reminders: alarm due, idle sleep blocked'); }
  if (!soon && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}

function ring(line) {
  ringTimer = null;
  if (state.quitting || Date.now() > ringUntil) { ringUntil = 0; return; }
  speech.stop();
  const say = () => { if (ringUntil) speech.speak(line); };
  if (fs.existsSync(SOUND)) speech.play(SOUND, say); else say();
  ringTimer = setTimeout(() => ring(line), RING_GAP_MS);
}

// Ends a ringing alarm. Returns true if one was ringing.
function stopAlarm() {
  const was = ringUntil > 0;
  ringUntil = 0;
  clearTimeout(ringTimer);
  ringTimer = null;
  if (was) { speech.stop(); log.info('reminders: alarm stopped'); }
  return was;
}

function fire(item) {
  timers.delete(item.id);
  if (state.quitting) return;
  const now = Date.now();
  const next = L.nextAfter(item, now);
  pending = pending.filter((p) => p.id !== item.id);
  if (next) {
    const again = { ...item, due: next };
    pending.push(again);
    arm(again);
  }
  save();
  emit({ type: 'text', text: L.dueMessage(item.text, item.due, now, item.alarm) });
  showChat();
  log.info(`reminders: ${item.alarm ? 'alarm ringing' : 'reminder shown'}${next ? ', repeats' : ''}`);
  // An alarm that was due more than an hour ago (the app was closed) is only shown, not rung.
  if (item.alarm && now - item.due < 3600000) {
    stopAlarm();
    ringUntil = now + RING_MS;
    ring(`Good morning, Mark. It is ${L.clock(now)}. Time to ${item.text}.`);
  }
}

// A reminder that was due while the app was closed is shown a few seconds after launch, once the panel is ready.
// Long waits are split into checks, because a timer does not count the time the laptop was asleep.
function arm(item, first = true) {
  const left = item.due - Date.now();
  if (left <= 0) {
    timers.set(item.id, setTimeout(() => fire(item), first ? 15000 : 0));
    return;
  }
  timers.set(item.id, setTimeout(() => {
    keepAwake();
    if (Date.now() >= item.due - 500) fire(item);
    else arm(item, false);
  }, Math.min(left, CHECK_MS)));
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function insert(item) {
  pending.push(item);
  save();
  arm(item, false);
  return item;
}

// "in N minutes" reminders.
function add(text, minutes) {
  return insert({ id: newId(), due: Date.now() + minutes * 60000, text });
}

// Clock-time reminders, once or repeating; `cmd` comes from reminder-lib parseCommand (type 'at').
function addAt(cmd) {
  const item = { id: newId(), due: L.firstDue(cmd, Date.now()), text: cmd.text };
  if (cmd.alarm) item.alarm = true;
  if (cmd.days) Object.assign(item, { days: cmd.days, h: cmd.h, m: cmd.m });
  return insert(item);
}

function full() {
  return pending.length >= L.MAX_REMINDERS;
}

function list() {
  return pending.map((p) => ({ ...p }));
}

function remove(ids) {
  for (const id of ids) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }
  pending = pending.filter((p) => !ids.includes(p.id));
  save();
}

// Carries out a parsed chat command (reminder-lib parseCommand) and returns the text to show.
function handle(cmd) {
  if ((cmd.type === 'set' || cmd.type === 'at') && full()) {
    return `You already have ${L.MAX_REMINDERS} reminders. Say "my reminders" and cancel some first.`;
  }
  if (cmd.type === 'set') {
    const item = add(cmd.text, cmd.minutes);
    log.info('reminders: set for', cmd.minutes, 'minutes');
    return L.confirm(item.due, item.text);
  }
  if (cmd.type === 'at') {
    const item = addAt(cmd);
    log.info(`reminders: ${item.alarm ? 'alarm' : 'reminder'} set for a clock time${item.days ? ', repeating' : ''}`);
    return L.confirm(item.due, item.text, item.days, Date.now(), item.alarm);
  }
  if (cmd.type === 'alarm-off') return stopAlarm() ? 'Alarm off. Good morning, Mark!' : 'No alarm is ringing right now.';
  if (cmd.type === 'list') return L.listing(list(), Date.now());
  if (cmd.type === 'cancel') {
    const r = L.cancel(list(), cmd);
    if (r.remove.length) remove(r.remove);
    return r.reply;
  }
  return cmd.reason;
}

function start() {
  let saved = [];
  try { saved = L.valid(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { saved = []; }
  pending = saved;
  pending.forEach((item) => arm(item, true));
  keepAwake();
  if (saved.length) log.info(`reminders: ${saved.length} waiting`);
}

function stop() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  stopAlarm();
  if (awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}

module.exports = { add, addAt, full, handle, list, remove, start, stop, stopAlarm };
