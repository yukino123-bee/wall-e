'use strict';
// Shuts the laptop down later, when Mark asked for it in the chat: checks the condition every 30 seconds, warns in the
// chat 2 minutes before, then runs "systemctl poweroff" (logind lets the logged-in user do it without a password).
const fs = require('fs');
const { execFile } = require('child_process');
const H = require('./health');
const L = require('./shutdown-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 30000;
let plan = null; // shortcut: in memory only, a restart forgets it (and says nothing); save it if Mark needs that
let timer = null;
let warnTimer = null;

function processNames() {
  const out = [];
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { out.push(fs.readFileSync(`/proc/${pid}/comm`, 'utf8')); } catch { /* the process ended */ }
  }
  return out;
}
const updating = () => L.updateRunning(processNames());

function clear() {
  const had = !!plan;
  clearInterval(timer);
  clearTimeout(warnTimer);
  timer = warnTimer = null;
  plan = null;
  return had;
}

function powerOff() {
  plan = null;
  log.info('shutdown: powering off');
  execFile('systemctl', ['poweroff'], (err) => {
    if (!err) return;
    log.error(`shutdown: ${err.message}`);
    emit({ type: 'text', text: `I could not shut the laptop down: ${err.message.split('\n')[0]}` });
    showChat();
  });
}

function warn(say = true) {
  clearInterval(timer);
  timer = null;
  if (say) emit({ type: 'text', text: L.warnText(plan) });
  showChat();
  log.info('shutdown: warning, 2 minutes');
  warnTimer = setTimeout(powerOff, L.WARN_MS);
}

function tick() {
  if (state.quitting) return clear();
  if (plan && L.due(plan, { now: Date.now(), battery: H.battery(), updating: plan.type === 'update' && updating() })) warn();
}

// Handles a parsed chat command and returns the reply text.
function handle(cmd) {
  if (cmd.type === 'cancel') return clear() ? 'OK, I will not shut the laptop down.' : 'There was no shutdown planned.';
  if (cmd.type === 'battery' && !H.battery()) return 'I cannot find a battery on this computer, so I did not set it.';
  if (cmd.type === 'update' && !updating()) return 'I do not see an update running right now (dnf, rpm or flatpak), so I did not set it. Say "shut down in 30 minutes" instead if you like.';
  clear();
  plan = { ...cmd, at: Date.now() + (cmd.minutes || 0) * 60000 };
  log.info(`shutdown: planned (${cmd.type})`);
  const reply = L.setReply(plan);
  if (cmd.type === 'in' && !cmd.minutes) warn(false);
  else timer = setInterval(tick, CHECK_MS);
  return reply;
}

const pending = () => !!plan;

module.exports = { handle, cancel: clear, pending };
