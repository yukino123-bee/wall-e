'use strict';
// Battery alerts: reads the battery once a minute and tells Mark in the chat panel when it runs low on battery power,
// or when it has charged to the level he asked for. Only /sys/class/power_supply is read.
const H = require('./health');
const L = require('./battery-lib');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 60000;
let timer = null;
let lowState = null;
let target = null; // shortcut: kept in memory only, a restart forgets it; save it if Mark misses that

function tick() {
  if (state.quitting) return stop();
  const r = L.check(lowState, H.battery(), target);
  lowState = r.state;
  target = r.state.target;
  if (!r.messages.length) return;
  for (const text of r.messages) emit({ type: 'text', text });
  showChat();
  log.info(`battery: ${r.messages.length} alert(s)`);
}

// Runs while low alerts are on or a charge target is waiting.
function ensure() {
  if (timer || state.quitting) return;
  if (!settings.get('batteryAlerts') && target == null) return;
  if (!H.battery()) return; // a desktop with no battery
  tick();
  timer = setInterval(tick, CHECK_MS);
  log.info('battery: watching');
}

function start() {
  lowState = null; // the first look only learns
  ensure();
}

function stop() {
  clearInterval(timer);
  timer = null;
}

// Handles a parsed chat command and returns the reply text.
function handle(cmd) {
  if (cmd.type === 'off') {
    settings.update({ batteryAlerts: false });
    if (target == null) stop();
    return 'Low battery alerts are off. Say "turn on battery alerts" to have them back.';
  }
  if (cmd.type === 'on') {
    settings.update({ batteryAlerts: true });
    ensure();
    if (!H.battery()) return 'Battery alerts are on, but I cannot find a battery on this computer.';
    return `Low battery alerts are on. I will tell you here at ${L.LEVELS.join(', ')} percent when the laptop is not plugged in.`;
  }
  if (cmd.type === 'cancel') {
    const had = target != null;
    target = null;
    if (!settings.get('batteryAlerts')) stop();
    return had ? 'OK, I will not tell you about the charge.' : 'There was no charge alert to cancel.';
  }
  const reading = H.battery();
  const reply = L.targetReply(reading, cmd.percent);
  if (reading && reading.percent != null && reading.percent < cmd.percent && reading.status !== 'full') {
    target = cmd.percent;
    ensure();
  }
  return reply;
}

module.exports = { start, stop, handle };
