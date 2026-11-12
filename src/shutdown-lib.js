'use strict';
// "shut down the laptop when the battery is below 20%", "shut down after the update finishes", "shut down in 30
// minutes": Wall-e powers the laptop off later, after a 2-minute warning in the chat that "cancel shutdown", Stop or
// New can call off. Pure functions here; the timer and the poweroff are in shutdown.js. No Electron.

const WARN_MS = 120000;

const WHAT = String.raw`(?:\s+(?:the|my)\s+(?:laptop|computer|pc|system))?(?:\s+it)?`;
// "turn off" needs the laptop named ("turn off the wifi" is not a shutdown); nothing else may be named after it.
const OFF = String.raw`(?:(?:shut\s*(?:it\s+)?down|shutdown|power\s*off)${WHAT}|(?:turn|switch)\s+(?:it\s+off|off\s+(?:the|my)\s+(?:laptop|computer|pc|system)))(?!\s+(?:the|my|this|that|a|an|all|every|your)\b)`;
const INTENT = new RegExp(`\\b${OFF}`, 'i');
// Anything else asked in the same message goes to the agent, so a half-done order is never taken as the whole job.
const OTHER = /\b(?:clean|install|remove|uninstall|delete|upgrade|download|back\s*up|backup|save|copy|move|send|update (?:the|my|it)|restart|reboot|sleep mode|suspend|hibernate)\b/i;
const CANCEL = new RegExp(`^(?:please\\s+)?(?:cancel|stop|abort|call off|don'?t|do not|never mind)\\s+(?:the\\s+|my\\s+)?(?:${OFF}|shutdown)(?:\\s+(?:after all|anymore|any more))?\\s*[.!]*$`, 'i');
const IN = /\bin\s+(\d{1,4}|an?|one|half an?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)\b/i;
const NOW = new RegExp(`^(?:please\\s+)?${OFF}\\s+(?:right\\s+)?now\\s*[.!]*$`, 'i');
const BATT = /\bbattery\b[^\d]{0,40}?(\d{1,3})\s*(?:%|percent)|(\d{1,3})\s*(?:%|percent)[^.\d]{0,30}\bbattery\b/i;
const UPDATE = /\b(?:after|when|once)\b[^.]{0,30}\bupdat(?:e|es|ing)\b|\bupdat(?:e|es|ing)\b[^.]{0,20}\b(?:finish(?:es|ed)?|done|ends?|complete[sd]?|over)\b/i;

// Returns { type: 'cancel' } | { type: 'in', minutes } | { type: 'battery', percent } | { type: 'update' }, else null.
function parseCommand(text) {
  const s = String(text || '').trim().replace(/\s+/g, ' ');
  if (!s || s.length > 140) return null;
  if (CANCEL.test(s)) return { type: 'cancel' };
  if (!INTENT.test(s) || OTHER.test(s) || /\?\s*$/.test(s)) return null;
  if (NOW.test(s)) return { type: 'in', minutes: 0 };
  const b = BATT.exec(s);
  if (b) {
    const percent = Number(b[1] || b[2]);
    return percent >= 1 && percent <= 99 ? { type: 'battery', percent } : null;
  }
  if (UPDATE.test(s)) return { type: 'update' };
  const m = IN.exec(s);
  if (m) {
    const n = /^half/i.test(m[1]) ? 0.5 : /^(?:an?|one)$/i.test(m[1]) ? 1 : Number(m[1]);
    const minutes = Math.round(/^h/i.test(m[2]) ? n * 60 : n);
    return minutes >= 1 && minutes <= 24 * 60 ? { type: 'in', minutes } : null;
  }
  return null;
}

// Process names (from /proc/*/comm) that mean a system or app update is running.
// shortcut: GNOME Software updates through packagekitd, which also idles, so it is not counted; add a PackageKit
// D-Bus check if Mark updates from GNOME Software.
const UPDATERS = new Set(['dnf', 'dnf5', 'dnf-3', 'yum', 'rpm', 'flatpak', 'pkcon']);
const updateRunning = (comms) => comms.some((c) => UPDATERS.has(String(c).trim()));

const onBattery = (r) => !!r && r.percent != null && !['charging', 'full', 'not charging'].includes(r.status);

// Is the plan due now? ctx: { now, battery (health.battery() reading), updating (boolean) }.
function due(plan, ctx) {
  if (plan.type === 'in') return ctx.now >= plan.at;
  if (plan.type === 'battery') return onBattery(ctx.battery) && ctx.battery.percent <= plan.percent;
  if (plan.type === 'update') return !ctx.updating;
  return false;
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// What Wall-e says when the plan is set.
function setReply(plan) {
  const tail = ' I will warn you here 2 minutes before, and "cancel shutdown" keeps it on. Unsaved work in open apps is lost when it shuts down.';
  if (plan.type === 'in') return plan.minutes ? `OK, I will shut the laptop down at ${clock(plan.at)}.${tail}` : `Shutting the laptop down in 2 minutes. Say "cancel shutdown" or press Stop to keep it on. Unsaved work in open apps is lost.`;
  if (plan.type === 'battery') return `OK, I will shut the laptop down when it is on battery and drops to ${plan.percent}%.${tail}`;
  return `OK, I will shut the laptop down once the update has finished.${tail}`;
}

const why = (plan) => (plan.type === 'battery' ? `the battery is down to ${plan.percent}%` : plan.type === 'update' ? 'the update has finished' : plan.minutes ? 'it is time' : '');
const warnText = (plan) => `Mark, ${why(plan) ? why(plan) + ', so I' : 'I'} will shut the laptop down in 2 minutes. Save your work. Say "cancel shutdown" or press Stop to keep it on.`;

module.exports = { WARN_MS, parseCommand, updateRunning, due, setReply, warnText };
