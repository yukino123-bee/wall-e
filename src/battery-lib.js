'use strict';
// Battery alerts: Wall-e reads the battery every minute and tells Mark by itself when it runs low on battery power
// (20, 10 and 5 percent), and, when he asks, when it has charged to a level ("tell me when the battery is at 80%").
// Pure functions here; the reading and the chat message are in battery.js. No Electron.

const LEVELS = [20, 10, 5];

const OFF = /^(?:please\s+)?(?:(?:turn|switch) off|stop|disable|mute|pause)\s+(?:the\s+|my\s+)?(?:low\s+)?battery\s+(?:alerts?|warnings?|notifications?)\s*[.!]*$/i;
const ON = /^(?:please\s+)?(?:(?:turn|switch) on|start|enable|unmute|resume)\s+(?:the\s+|my\s+)?(?:low\s+)?battery\s+(?:alerts?|warnings?|notifications?)\s*[.!]*$|^(?:please\s+)?(?:warn|tell) me when (?:the |my )?battery (?:is|gets|runs) low\s*[.!]*$/i;
const CANCEL = /^(?:please\s+)?(?:cancel|stop|forget|clear)\s+(?:the\s+|my\s+)?(?:battery\s+charge|charge|charging|battery\s+charging)\s+(?:alert|watch|reminder)\s*[.!]*$/i;
const TARGET = /^(?:please\s+)?(?:tell me|let me know|warn me|ping me|notify me)\s+(?:when|once)\s+(?:the\s+|my\s+)?(?:laptop|battery)(?:'s|\s+is)?\s*(?:battery\s+)?(?:is\s+|has\s+|gets\s+|hits\s+|reaches\s+)?(?:(?:fully\s+)?charged|full|(?:charged\s+)?(?:to\s+|at\s+)?(\d{1,3})\s*(?:%|percent))\s*[.!]*$/i;

// Returns { type: 'on' | 'off' | 'cancel' } or { type: 'target', percent } for a battery chat message, else null.
function parseCommand(text) {
  const s = String(text || '').trim().replace(/\s+/g, ' ');
  if (!s || s.length > 120) return null;
  if (OFF.test(s)) return { type: 'off' };
  if (ON.test(s)) return { type: 'on' };
  if (CANCEL.test(s)) return { type: 'cancel' };
  const m = TARGET.exec(s);
  if (m) {
    const percent = m[1] ? Number(m[1]) : 100;
    if (percent < 1 || percent > 100) return null;
    return { type: 'target', percent };
  }
  return null;
}

const plugged = (status) => status === 'charging' || status === 'full' || status === 'not charging';

// One look. prev is the last state (null on the first look, which only learns: the startup check already says when
// it is low). Returns { state, messages }. Each low level is said once per discharge; plugging in resets them.
function check(prev, reading, target) {
  const st = { warned: prev ? prev.warned.slice() : [], target };
  const messages = [];
  if (!reading || reading.percent == null) return { state: st, messages };
  const pct = reading.percent;
  const onPower = plugged(reading.status);
  if (onPower) st.warned = [];
  else {
    const crossed = LEVELS.filter((l) => pct <= l && !st.warned.includes(l));
    if (crossed.length) {
      st.warned.push(...crossed);
      if (prev) {
        const worst = Math.min(...crossed);
        messages.push(worst <= 5
          ? `Battery is at ${pct} percent, Mark. Plug in now or save your work: the laptop will shut down soon.`
          : `Heads-up, Mark: the battery is down to ${pct} percent and not charging. Time to plug in.`);
      }
    }
  }
  if (target != null && (pct >= target || reading.status === 'full')) {
    messages.push(target >= 100 || reading.status === 'full'
      ? `The battery is fully charged, Mark (${pct} percent). You can unplug.`
      : `The battery has reached ${pct} percent, Mark, as you asked (${target}). You can unplug.`);
    st.target = null;
  } else if (target != null && reading.status === 'not charging') {
    // A laptop with a charge limit stops below 100 and says "Not charging"; it will not get further.
    messages.push(`The battery stopped charging at ${pct} percent, Mark, before ${target}. A charge limit may be set.`);
    st.target = null;
  }
  return { state: st, messages };
}

// The reply when Mark sets a charge target.
function targetReply(reading, percent) {
  if (!reading || reading.percent == null) return 'I cannot read a battery on this computer, so I cannot watch the charge.';
  const want = percent >= 100 ? 'fully charged' : `at ${percent} percent`;
  if (reading.percent >= percent || reading.status === 'full') return `The battery is already at ${reading.percent} percent.`;
  const note = plugged(reading.status) ? '' : ' It is not charging right now, so plug it in.';
  return `OK, I will tell you here when the battery is ${want}. It is at ${reading.percent} percent now.${note}`;
}

module.exports = { LEVELS, parseCommand, check, targetReply };
