'use strict';
// Dates Mark mentions ("remember that my exam is on 2026-11-05"). Wall-e warns him in the chat the day before, at
// 09:00. Pure functions here; the file and the timer are in dates.js. No Electron.

const MAX_TEXT = 300; // characters of the date's name
const MAX_AHEAD_DAYS = 730; // dates further away are refused, so a warning is never years off by mistake
const WARN_HOUR = 9;
const DAY = 86400000;

const SET = /^(?:please\s+)?(?:remember|note|add)\s+(?:(?:that|the\s+date)\s*:?\s*)?(.+?)\s+(?:is\s+)?on\s+(\d{4}-\d{2}-\d{2})\.?$/i;
const FORGET = /^(?:please\s+)?(?:cancel|delete|remove|forget|clear)\s+(?:(?:the\s+)?date\s+(?:number\s+)?#?(\d{1,2})|all\s+(?:my\s+|the\s+)?dates|my\s+dates)\s*[.!]?$/i;
const LIST = /^(?:please\s+)?(?:(?:list|show)\s+(?:me\s+)?(?:my\s+|the\s+)?dates|what\s+dates\s+(?:do\s+i\s+have|are\s+coming\s+up|are\s+there)|my\s+dates|dates\s+coming\s+up)\s*[?.!]?$/i;

// "2026-11-05" -> local midnight, or null when it is not a real calendar date.
function midnight(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(y, mo - 1, d);
  if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null;
  return t.getTime();
}

// Returns { type: 'set', date, text }, { type: 'bad', reason } for a date that is not real or too far ahead,
// or null for a message that is not a date warning (including dates that are today or already past, which go on
// as ordinary notes or to the agent).
function parseCommand(text, now = Date.now()) {
  const m = SET.exec(String(text || '').trim());
  if (!m) return null;
  const date = m[2];
  const name = m[1].replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  const day = midnight(date);
  if (day === null) return { type: 'bad', reason: `${date} is not a real date. Please use the form 2026-11-05.` };
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const ahead = Math.round((day - today.getTime()) / DAY);
  if (ahead < 1) return null;
  if (ahead > MAX_AHEAD_DAYS) return { type: 'bad', reason: 'I can warn you about dates up to two years ahead.' };
  if (!name) return { type: 'bad', reason: `Tell me what the date is for, for example "remember that my exam is on ${date}".` };
  return { type: 'set', date, text: name };
}

// "Is this a list request?" ("what dates are coming up?"). Anything else returns null and goes on to the agent.
function parseListCommand(text) {
  return LIST.test(String(text || '').trim()) ? { type: 'list' } : null;
}

// "forget date 2" -> { type: 'forget', n: 2 }, "cancel all dates" -> { type: 'forget', all: true }, otherwise null.
function parseForgetCommand(text) {
  const m = FORGET.exec(String(text || '').trim());
  if (!m) return null;
  return m[1] ? { type: 'forget', n: Number(m[1]) } : { type: 'forget', all: true };
}

// The moment the warning goes out: 09:00 on the day before the date (local time).
function warnAt(iso) {
  const day = midnight(iso);
  const d = new Date(day);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, WARN_HOUR, 0, 0, 0).getTime();
}

// "2026-11-04" for a time in local time.
function ymd(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// The chat message when a date warning is set.
function confirm(iso, text) {
  return `Okay, I will warn you on ${ymd(warnAt(iso))} at ${String(WARN_HOUR).padStart(2, '0')}:00 about ${text} (${iso}).`;
}

// Dates from today on, soonest first: the numbers in the listing are the ones "forget date N" uses.
function upcoming(list, now) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return valid(list).filter((d) => midnight(d.date) >= today.getTime())
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// The chat message listing dates from today on, soonest first, with the days to go and the warning time.
function listing(list, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const items = upcoming(list, now);
  if (!items.length) {
    return 'You have no dates saved. Say "remember that my exam is on 2026-11-05" and I will warn you the day before.';
  }
  const lines = items.map((d, i) => {
    const ahead = Math.round((midnight(d.date) - today.getTime()) / DAY);
    const when = ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : `in ${ahead} days`;
    return `${i + 1}. ${d.date}: ${d.text} (${when}, warning on ${ymd(warnAt(d.date))} at ${String(WARN_HOUR).padStart(2, '0')}:00)`;
  });
  return ['Coming up, Mark:', ...lines, '', 'Say "forget date 1" to remove one.'].join('\n');
}

// Which saved dates a forget command removes: { remove: [ids], reply }.
function forget(list, cmd, now = Date.now()) {
  const items = upcoming(list, now);
  if (!items.length) return { remove: [], reply: 'You have no dates to forget.' };
  if (cmd.all) return { remove: items.map((d) => d.id), reply: `Forgot all ${items.length} date${items.length === 1 ? '' : 's'}. No warnings will go out for them.` };
  const item = items[cmd.n - 1];
  if (!item) return { remove: [], reply: `There is no date ${cmd.n}. Say "my dates" to see the list.` };
  return { remove: [item.id], reply: `Forgot date ${cmd.n}: ${item.text} (${item.date}). No warning will go out for it.` };
}

// The chat message shown on the day before.
function warningText(text, iso) {
  return `Heads-up, Mark: ${text} is tomorrow (${iso}).`;
}

// The saved items whose warning time has come.
function dueItems(list, now) {
  return list.filter((d) => now >= warnAt(d.date));
}

// Keeps only well-formed saved items (the file is read back at launch).
function valid(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((d) => d && typeof d.id === 'string' && midnight(d.date) !== null
    && typeof d.text === 'string' && d.text.trim())
    .map((d) => ({ id: d.id, date: d.date, text: d.text.slice(0, MAX_TEXT) }));
}

module.exports = { MAX_AHEAD_DAYS, parseCommand, parseListCommand, parseForgetCommand, forget, warnAt, confirm, listing, warningText, dueItems, valid };
