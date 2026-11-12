'use strict';
// "tell me when ~/Videos/out.mp4 finishes": a file counts as finished once its size and time stop changing for a
// while (a render, a download or a log that a long test run writes to). Pure functions here; the timer and the chat
// message are in watch-file.js. No Electron.
const path = require('path');

const QUIET_MS = 30000; // the size and time must stay the same this long
const MAX_MS = 12 * 3600000; // a watch gives up after this long
const MAX_PATH = 300; // characters of the path kept

const WATCH = /^(?:please\s+)?(?:tell me|let me know|notify me) when\s+(.+?)\s+(?:finishes|has finished|is finished|is done|is ready|is complete|has stopped changing|stops changing)\.?$/is;

// Returns { type: 'watch', path } for a chat message that names a file, or null for anything else.
// Only text that looks like a file path is taken (a slash, a home-folder sign or an extension), so "tell me when the
// build finishes" still goes to the agent.
function parseCommand(text) {
  const m = WATCH.exec(String(text || '').trim());
  if (!m) return null;
  const raw = m[1].trim().replace(/^["']|["']$/g, '').slice(0, MAX_PATH);
  const looksLikePath = /[/\\]/.test(raw) || raw.startsWith('~') || /\.[a-z0-9]{1,6}$/i.test(raw);
  return looksLikePath ? { type: 'watch', path: raw } : null;
}

// "~/x" is the home folder; a relative path is taken from the home folder too.
function resolvePath(raw, home) {
  let p = String(raw).trim();
  if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
  return path.resolve(home, p);
}

// prev is the state from the last check (or null). stat is { size, mtimeMs } or null when the file is not there.
// Returns the new state and whether the file has now been still for QUIET_MS.
function judge(prev, stat, now, quietMs = QUIET_MS) {
  const key = stat ? `${stat.size}:${stat.mtimeMs}` : 'missing';
  if (!prev || prev.key !== key) return { state: { key, since: now }, done: false };
  if (!stat) return { state: prev, done: false }; // still not there: keep waiting
  return { state: prev, done: now - prev.since >= quietMs };
}

function expired(startedAt, now) {
  return now - startedAt >= MAX_MS;
}

function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function confirm(p) {
  return `Watching ${p}. I will tell you here when it stops changing.`;
}

function finishedMessage(p, size) {
  return `${p} has stopped changing (${humanSize(size)}), so it is probably finished, Mark. Check it before you rely on it.`;
}

function giveUpMessage(p) {
  return `I gave up watching ${p} after 12 hours: it never appeared or kept changing.`;
}

module.exports = { QUIET_MS, MAX_MS, MAX_PATH, parseCommand, resolvePath, judge, expired, humanSize, confirm, finishedMessage, giveUpMessage };
