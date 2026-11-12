'use strict';
// "remind me in 20 minutes to ...", "remind me at 3pm to ...", "remind me tomorrow at 9 to ...", "remind me every day
// at 8 to ...", "what reminders do I have?" and "cancel reminder 2". Alarms ("wake me up every day at 5am") are reminders
// that ring with a sound and the voice until Mark stops them. Pure functions here; the timers and the file
// are in reminders.js. No Electron.

const MAX_MINUTES = 24 * 60; // "in N" waits longer than this are refused, so a timer reminder is always a short one
const MAX_TEXT = 300; // characters of the reminder text
const MAX_REMINDERS = 50;

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];

const LEAD = /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?remind\s+me\s+/i;
const IN = /^in\s+(\d{1,4})\s*(minutes?|mins?|hours?|hrs?)\s+to\b(.*)$/is;
// When: "at 15:30", "tomorrow at 9am", "every day at 8", "every weekday at 9:15 pm", "every monday at noon".
const AT = /^(today\s+|tonight\s+|tomorrow\s+|every\s*day\s+|daily\s+|every\s+weekday\s+|on\s+weekdays\s+|every\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+)?(?:at\s+)?(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(\s+(?:today|tomorrow|tonight))?\s+to\b(.*)$/is;
const LIST = /^(?:please\s+)?(?:(?:list|show)\s+(?:me\s+)?(?:my\s+|the\s+|all\s+)?(?:reminders|alarms)|what\s+(?:reminders|alarms)\s+(?:do\s+i\s+have|are\s+(?:there|set|waiting))|my\s+(?:reminders|alarms)|reminders|alarms)\s*[?.!]?$/i;
const CANCEL = /^(?:please\s+)?(?:cancel|delete|remove|stop|clear)\s+(?:(?:reminder|alarm)\s+(?:number\s+)?#?(\d{1,2})|(?:all\s+(?:my\s+|the\s+)?reminders|my\s+reminders|the\s+reminders))\s*[.!]?$/i;
// "wake me up every day at 5am", "wake me up every 5 AM", "set an alarm for 6:30 tomorrow", "alarm every weekday at 6".
const ALARM_LEAD = /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:wake\s+me(?:\s+up)?|set\s+(?:an?\s+|my\s+|the\s+)?alarm(?:\s+for)?|alarm)\s+/i;
const ALARM_AT = /^(today\s+|tonight\s+|tomorrow\s+|every\s*day\s+|daily\s+|every\s+weekday\s+|on\s+weekdays\s+|every\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+|every\s+)?(?:at\s+)?(noon|\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(\s+(?:today|tomorrow|tonight|every\s*day|daily))?(?:\s+(?:to|for)\b(.*))?\s*[.!?]?$/is;
const ALARM_OFF = /^(?:please\s+)?(?:(?:stop|turn\s+off|dismiss|silence|shut\s+off)\s+(?:the\s+|my\s+|that\s+)?alarm|i'?m\s+(?:up|awake)|i\s+am\s+(?:up|awake))\s*[.!]?$/i;

// "15:30", "9", "9am", "9:05 p.m.", "noon" -> { h, m, ambiguous } (ambiguous: a bare 1-12 hour with no am/pm), or null.
function parseTime(s) {
  const t = String(s || '').trim().toLowerCase().replace(/\./g, '');
  if (t === 'noon') return { h: 12, m: 0, ambiguous: false };
  if (t === 'midnight') return { h: 0, m: 0, ambiguous: false };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3] === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
    return { h, m: min, ambiguous: false };
  }
  if (h > 23) return null;
  return { h, m: min, ambiguous: h >= 1 && h <= 11 };
}

function repeatOf(word) {
  const w = String(word || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!w || w === 'tomorrow' || w === 'today' || w === 'tonight') return null;
  if (w === 'every day' || w === 'everyday' || w === 'daily') return EVERY_DAY.slice();
  if (w === 'every weekday' || w === 'on weekdays') return WEEKDAYS.slice();
  const day = DAY_NAMES.indexOf(w.replace(/^every\s+/, ''));
  return day >= 0 ? [day] : null;
}

// Returns one of (an alarm is an 'at' with alarm: true; 'alarm-off' stops one that is ringing)
//   { type: 'set', minutes, text }                        "in 20 minutes"
//   { type: 'at', h, m, ambiguous, tomorrow, days, text } a clock time; days is null (once) or the weekdays it repeats on
//   { type: 'list' }, { type: 'cancel', n } or { type: 'cancel', all: true }
//   { type: 'bad', reason }
// or null for a chat message that is not about reminders.
function parseCommand(text) {
  const s = String(text || '').trim();
  if (LIST.test(s)) return { type: 'list' };
  if (ALARM_OFF.test(s)) return { type: 'alarm-off' };
  if (ALARM_LEAD.test(s)) return alarm(s.replace(ALARM_LEAD, ''));
  const c = CANCEL.exec(s);
  if (c) return c[1] ? { type: 'cancel', n: Number(c[1]) } : { type: 'cancel', all: true };
  if (!LEAD.test(s)) return null;
  const rest = s.replace(LEAD, '');
  const i = IN.exec(rest);
  if (i) {
    const minutes = /^h/i.test(i[2]) ? Number(i[1]) * 60 : Number(i[1]);
    const what = clean(i[3]);
    if (minutes < 1 || minutes > MAX_MINUTES) {
      return { type: 'bad', reason: 'I can set an "in ..." reminder from 1 minute up to 24 hours ahead. For later, give a time, like "remind me tomorrow at 9 to ...".' };
    }
    if (!what) return { type: 'bad', reason: 'Tell me what to remind you about, for example "remind me in 20 minutes to stretch".' };
    return { type: 'set', minutes, text: what };
  }
  const a = AT.exec(rest);
  if (a) {
    const time = parseTime(a[2]);
    if (!time) return { type: 'bad', reason: `I did not understand the time "${a[2].trim()}". Try "at 15:30", "at 3pm" or "at 9:15 am".` };
    const what = clean(a[4]);
    if (!what) return { type: 'bad', reason: 'Tell me what to remind you about, for example "remind me at 3pm to call Ana".' };
    const when = String(a[1] || '').trim().toLowerCase();
    const after = String(a[3] || '').trim().toLowerCase();
    // "tonight at 8" / "at 8 tonight" means the evening one.
    if ((after === 'tonight' || when === 'tonight') && time.ambiguous) { time.h += 12; time.ambiguous = false; }
    return { type: 'at', h: time.h, m: time.m, ambiguous: time.ambiguous, tomorrow: when === 'tomorrow' || after === 'tomorrow', days: repeatOf(when), text: what };
  }
  if (/\bto\b/i.test(rest) && /^(?:tomorrow|tonight|later|every|daily|on\s|at\s)/i.test(rest)) {
    return { type: 'bad', reason: 'Give me a time, for example "remind me tomorrow at 9 to call Ana" or "remind me every day at 8 to take my pills".' };
  }
  return null;
}

// An alarm is a clock-time reminder with alarm: true. A bare hour means the morning one ("wake me up at 5" is 05:00),
// and "every 5 am" means every day.
function alarm(rest) {
  const a = ALARM_AT.exec(rest);
  if (!a && !/^(?:at|every|tomorrow|today|tonight|daily|on|\d)/i.test(rest.trim())) return null; // "wake me up when ..." goes to the agent
  if (!a) return { type: 'bad', reason: 'Give me a time for the alarm, for example "wake me up at 5am" or "wake me up every day at 5:30".' };
  const time = parseTime(a[2]);
  if (!time) return { type: 'bad', reason: `I did not understand the time "${a[2].trim()}". Try "at 5am" or "at 6:30".` };
  const when = String(a[1] || '').trim().toLowerCase();
  const after = String(a[3] || '').trim().toLowerCase();
  if ((when === 'tonight' || after === 'tonight') && time.ambiguous) time.h += 12;
  const repeat = repeatOf(when === 'every' ? 'every day' : when) || repeatOf(after);
  return { type: 'at', h: time.h, m: time.m, ambiguous: false, tomorrow: when === 'tomorrow' || after === 'tomorrow',
    days: repeat, text: clean(a[4]) || 'wake up', alarm: true };
}

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().replace(/[.!]$/, '').slice(0, MAX_TEXT);
}

// The first time from now that the command means, in ms. A bare hour like "at 7" is 07:00 or 19:00, whichever comes
// first (once only; a repeat takes it as written). "tomorrow" is that time tomorrow. A repeat picks the next allowed day.
function firstDue(cmd, now) {
  const at = (base, h) => { const d = new Date(base); d.setHours(h, cmd.m, 0, 0); return d.getTime(); };
  if (cmd.days) return nextOn(cmd.days, cmd.h, cmd.m, now);
  if (cmd.tomorrow) {
    const d = new Date(now); d.setDate(d.getDate() + 1);
    return at(d.getTime(), cmd.h);
  }
  const hours = cmd.ambiguous && cmd.h < 12 ? [cmd.h, cmd.h + 12] : [cmd.h];
  const today = hours.map((h) => at(now, h)).filter((t) => t > now);
  if (today.length) return Math.min(...today);
  const d = new Date(now); d.setDate(d.getDate() + 1);
  return at(d.getTime(), cmd.h);
}

// The next time after `now` that falls on one of `days` (0 = Sunday) at h:m local time.
function nextOn(days, h, m, now) {
  for (let i = 0; i <= 7; i++) {
    const d = new Date(now); d.setDate(d.getDate() + i); d.setHours(h, m, 0, 0);
    if (d.getTime() > now && days.includes(d.getDay())) return d.getTime();
  }
  return null;
}

// The time as HH:MM on this computer.
function clock(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function dayWord(due, now) {
  const a = new Date(now); a.setHours(0, 0, 0, 0);
  const b = new Date(due); b.setHours(0, 0, 0, 0);
  const n = Math.round((b - a) / 86400000);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  return 'on ' + DAY_NAMES[b.getDay()].replace(/^./, (x) => x.toUpperCase());
}

function repeatWords(days) {
  if (!days) return '';
  const set = [...days].sort().join(',');
  if (set === EVERY_DAY.join(',')) return 'every day';
  if (set === WEEKDAYS.join(',')) return 'every weekday';
  return 'every ' + days.map((d) => DAY_NAMES[d].replace(/^./, (x) => x.toUpperCase())).join(', ');
}

// What the chat says when a reminder is set. `now` is only needed for clock-time reminders (today / tomorrow).
function confirm(due, text, days, now, alarm) {
  if (alarm) {
    const when = days ? `${repeatWords(days)} at ${clock(due)}. The first one is ${dayWord(due, now)}` : `${dayWord(due, now)} at ${clock(due)}`;
    return `Okay, I will wake you up ${when}, with a sound and my voice until you say "stop alarm" or press Stop. `
      + 'Until then I keep the laptop from going to sleep by itself, but closing the lid still puts it to sleep, so leave it open and plugged in.';
  }
  if (days) return `Okay, I will remind you ${repeatWords(days)} at ${clock(due)} to ${text}. The first one is ${dayWord(due, now)}.`;
  if (now === undefined) return `Okay, I will remind you at ${clock(due)} to ${text}.`;
  return `Okay, I will remind you ${dayWord(due, now)} at ${clock(due)} to ${text}.`;
}

// What the chat shows when a reminder comes due. One that came due while the app was closed says so.
function dueMessage(text, due, now, alarm) {
  const late = now - due > 60000 ? ` (it was due at ${clock(due)} while I was closed)` : '';
  if (alarm) return `\u23F0 Alarm, Mark: it is ${clock(now)}, time to ${text}${late}. Say "stop alarm" (or "I'm up") or press Stop.`;
  return `Reminder, Mark: ${text}${late}`;
}

// When a reminder has fired: the next time a repeating one is due (never in the past, so missed days are skipped,
// not shown one after another), or null for a one-time reminder.
function nextAfter(item, now) {
  if (!item.days) return null;
  return nextOn(item.days, item.h, item.m, Math.max(now, item.due));
}

// Soonest first, so the numbers in the list are the ones "cancel reminder N" uses.
function sorted(list) {
  return [...list].sort((a, b) => a.due - b.due);
}

function listing(list, now) {
  if (!list.length) return 'You have no reminders. Say "remind me at 3pm to ..." or "remind me every day at 8 to ..." to set one.';
  const lines = sorted(list).map((r, i) => {
    const rep = (r.days ? ` (${repeatWords(r.days)})` : '') + (r.alarm ? ' alarm' : '');
    return `${i + 1}. ${dayWord(r.due, now)} at ${clock(r.due)}${rep}: ${r.text}`;
  });
  return `Your reminders and alarms, soonest first:\n${lines.join('\n')}\n\nSay "cancel reminder 2" to remove one.`;
}

// Which saved reminders a cancel command removes: { remove: [ids], reply }.
function cancel(list, cmd) {
  if (cmd.all) {
    if (!list.length) return { remove: [], reply: 'You have no reminders to cancel.' };
    return { remove: list.map((r) => r.id), reply: `Cancelled all ${list.length} reminder${list.length === 1 ? '' : 's'}.` };
  }
  const item = sorted(list)[cmd.n - 1];
  if (!item) return { remove: [], reply: list.length ? `There is no reminder ${cmd.n}. Say "my reminders" to see the list.` : 'You have no reminders to cancel.' };
  return { remove: [item.id], reply: `Cancelled reminder ${cmd.n}: ${item.text}${item.days ? ` (${repeatWords(item.days)})` : ''}.` };
}

// Keeps only well-formed saved reminders (the file is read back at launch).
function valid(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((r) => r && typeof r.id === 'string' && Number.isFinite(r.due)
    && typeof r.text === 'string' && r.text.trim()).map((r) => {
    const out = { id: r.id, due: r.due, text: r.text.slice(0, MAX_TEXT) };
    if (r.alarm === true) out.alarm = true;
    const days = Array.isArray(r.days) ? r.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
    if (days.length && Number.isInteger(r.h) && r.h >= 0 && r.h <= 23 && Number.isInteger(r.m) && r.m >= 0 && r.m <= 59) {
      Object.assign(out, { days: [...new Set(days)], h: r.h, m: r.m });
    }
    return out;
  });
}

module.exports = { MAX_MINUTES, MAX_REMINDERS, parseCommand, parseTime, firstDue, nextAfter, clock, confirm, dueMessage, listing, cancel, sorted, valid };
