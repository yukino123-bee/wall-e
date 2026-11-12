'use strict';
// Works out how much of Claude's session and weekly limit is used, from the message usage in the session logs.
// Pure: no files, no timers. src/quota.js reads the logs and calls these.

const SESSION_MS = 5 * 3600000; // a session lasts 5 hours from its first message
// Calibrated 2026-11-09 against the Claude usage page (session 12%, week 6%). Tokens per window at 100%.
// shortcut: one-point calibration, the real weighting is not public; recalibrate when the page and this disagree a lot.
const LIMITS = { session: 4200000, week: 28500000 };

// Tokens that count toward the limit. Cache reads are left out, so long sessions don't swamp the number.
function tokensOf(usage) {
  return (usage.input_tokens || 0) + (usage.output_tokens || 0) + (usage.cache_creation_input_tokens || 0);
}

// Start of the session that is running at `now`, or null if none is running. `times` is sorted ascending (ms).
function sessionStart(times, now) {
  let start = null;
  for (const t of times) {
    if (start === null || t >= start + SESSION_MS) start = t;
  }
  return start !== null && now < start + SESSION_MS ? start : null;
}

// The weekly limit resets on Saturday at 11 PM local time (as the usage page shows).
function weekStart(now) {
  const d = new Date(now);
  const sinceSat = (d.getDay() + 1) % 7;
  const start = new Date(d);
  start.setDate(d.getDate() - sinceSat);
  start.setHours(23, 0, 0, 0);
  if (start.getTime() > now) start.setDate(start.getDate() - 7);
  return start.getTime();
}

// records: [{ t (ms), tokens }] from all Claude sessions on this machine. Returns the percent used and the reset time.
function summarize(records, now, limits = LIMITS) {
  const sorted = records.map((r) => r.t).sort((a, b) => a - b);
  const sStart = sessionStart(sorted, now);
  const wStart = weekStart(now);
  const sUsed = sStart === null ? 0 : sumSince(records, sStart, now);
  const wUsed = sumSince(records, wStart, now);
  return {
    session: { pct: pct(sUsed, limits.session), resetsAt: sStart === null ? null : sStart + SESSION_MS },
    week: { pct: pct(wUsed, limits.week), resetsAt: wStart + 7 * 86400000 },
  };
}

function sumSince(records, from, to) {
  let total = 0;
  for (const r of records) if (r.t >= from && r.t <= to) total += r.tokens;
  return total;
}

function pct(used, limit) {
  return Math.min(100, Math.round((used / limit) * 100));
}

// One line of a session log -> { id, t, tokens } when it is an assistant message with usage, else null.
function parseLine(line) {
  if (!line || line.indexOf('"usage"') < 0) return null;
  let d;
  try { d = JSON.parse(line); } catch { return null; }
  const m = d && d.message;
  if (!m || !m.usage || !d.timestamp) return null;
  const t = Date.parse(d.timestamp);
  return Number.isNaN(t) ? null : { id: m.id || '', t, tokens: tokensOf(m.usage) };
}

module.exports = { LIMITS, SESSION_MS, tokensOf, sessionStart, weekStart, summarize, parseLine };
