'use strict';
// Spots the agent's usage-limit message ("You've hit your session limit · resets 5:40pm (Asia/Manila)") and works out
// when it resets, so Wall-e can tell Mark and, if he says so, pick the task up by itself then. Pure: no timers, no I/O.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "limit ... resets 5:40pm", "limit reached ∙ resets Nov 3, 5pm", "limit will reset at 17:40"
const LIMIT = /limit\b[^\n]{0,80}?\breset(?:s)?(?: at)?\s+(?:([a-z]{3})[a-z]*\.? (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i;
const RESUME_GRACE_MS = 60000; // send a little after the reset, not on the second

// Returns { due (ms), label } when the end of `text` is a usage-limit message, else null.
function parseLimit(text, now = Date.now()) {
  const m = LIMIT.exec(String(text || '').slice(-400));
  if (!m) return null;
  let h = Number(m[3]);
  const min = m[4] ? Number(m[4]) : 0;
  const ap = (m[5] || '').toLowerCase();
  if (h > 23 || min > 59 || (ap && (h < 1 || h > 12))) return null;
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  const d = new Date(now);
  if (m[1]) {
    const mon = MONTHS.indexOf(m[1].toLowerCase());
    if (mon < 0) return null;
    d.setMonth(mon, Number(m[2]));
    if (d.getTime() < now - 86400000) d.setFullYear(d.getFullYear() + 1); // "Jan 2" seen in December
  }
  d.setHours(h, min, 0, 0);
  if (!m[1] && d.getTime() < now - 10 * 60000) d.setDate(d.getDate() + 1); // "resets 3am" seen at 11pm is tomorrow
  const label = (m[1] ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}, ` : '') +
    `${m[3]}${m[4] ? ':' + m[4] : ''}${ap}`;
  return { due: d.getTime() + RESUME_GRACE_MS, label };
}

// Only asked while a limit is waiting, so these words never take over a normal message.
function parseCommand(text, waiting) {
  if (!waiting) return null;
  const t = String(text || '').trim().toLowerCase().replace(/[.!?]+$/, '');
  if (/^(no|don'?t|do not|never mind|cancel)\b.*\b(continue|resume|pick|carry|reset|that)\b|^cancel( the)? resume$/.test(t)) {
    return { type: 'cancel' };
  }
  if (/^(please |yes,? )?(continue|resume|carry on|keep going|pick (it|this|that) (back )?up|finish (it|the task))\b.*\b(resets?|is back|comes back)$/.test(t)) {
    return { type: 'resume' };
  }
  return null;
}

const RESUME_PROMPT = 'The usage limit has reset. Please continue the task you were working on when the limit stopped you, ' +
  'from where you left off. If it was already finished, just say so.';

const noticeText = (label) => `Claude hit its usage limit. It resets at ${label}. ` +
  'Say "continue when it resets" and I will pick the task up by myself then, or "cancel resume" to drop it.';

module.exports = { parseLimit, parseCommand, RESUME_PROMPT, RESUME_GRACE_MS, noticeText };
