'use strict';
// When an agent stops on its usage limit, Wall-e says when it resets. At the reset it tells Mark the agent is back, and
// if he said "continue when it resets", it sends the task on by itself through the chat panel (so it queues behind
// anything running). Only Mark's own chat message can turn the resume on.
// shortcut: kept in memory only, so a restart before the reset forgets it; save it like reminders.json if Mark misses it.
const L = require('./limit-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_MS = 10 * 60000; // a timer does not count time asleep, so long waits are re-checked
let waiting = null; // { due, label, agent, mode, resume }
let timer = null;

function clear() {
  clearTimeout(timer);
  timer = null;
  waiting = null;
}

// `selected()` gives the agent picked in the chat now; the task only goes on if it is still the one that hit the limit.
function fire(selected) {
  const w = waiting;
  clear();
  if (state.quitting || !w) return;
  if (w.resume && selected() === w.agent) {
    emit({ type: 'text', text: 'The usage limit has reset. Picking the task up where it stopped.' });
    emit({ type: 'auto-send', text: L.RESUME_PROMPT, mode: w.mode });
    log.info('limit: reset, task resumed');
  } else {
    emit({ type: 'text', text: w.resume
      ? 'The usage limit has reset, but you switched agents, so I did not send the task on. Switch back and say "continue" to go on.'
      : 'The usage limit has reset. You can carry on now.' });
    log.info('limit: reset');
  }
  showChat();
}

function arm(selected) {
  const left = waiting.due - Date.now();
  timer = setTimeout(() => (Date.now() >= waiting.due - 500 ? fire(selected) : arm(selected)), Math.max(0, Math.min(left, CHECK_MS)));
}

// Called after a failed agent run; returns the line for the chat, or null when it was not the usage limit.
function noticed(text, agent, mode, selected) {
  const hit = L.parseLimit(text);
  if (!hit) return null;
  clearTimeout(timer);
  waiting = { ...hit, agent, mode, resume: false };
  arm(selected);
  log.info('limit: usage limit, resets', hit.label);
  return L.noticeText(hit.label);
}

function handle(cmd) {
  if (cmd.type === 'cancel') { clear(); return 'Okay, I will not send the task on at the reset.'; }
  waiting.resume = true;
  return `Okay. At ${waiting.label} I will send the task back to the agent and it will carry on. "cancel resume" stops that.`;
}

const isWaiting = () => Boolean(waiting);

module.exports = { noticed, handle, isWaiting, stop: clear };
