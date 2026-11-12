'use strict';
// "Where did I leave off?" Wall-e keeps the start of Mark's last request and whether the reply finished, so it can tell
// him where he left off when he comes back. Pure functions here; the file is in recap.js. No Electron.

const MAX_TEXT = 160; // characters of the last request that are kept

const ASK = /^(?:please\s+)?(?:where\s+(?:did\s+(?:i|we)\s+leave\s+off|was\s+i)|what\s+was\s+i\s+(?:doing|working\s+on))\s*[?.!]?$/i;

// "where did I leave off?" -> { type: 'ask' }; anything else returns null and goes on as an ordinary message.
function parseCommand(text) {
  return ASK.test(String(text || '').trim()) ? { type: 'ask' } : null;
}

// The record for a request Mark has just sent: { at, text, done }. done becomes true when the reply has finished.
function record(text, now = Date.now()) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!clean) return null;
  return { at: now, text: clean, done: false };
}

function ymd(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// The chat message: what Mark asked last, when, and whether the reply had finished.
function listing(rec, now = Date.now()) {
  if (!rec) return 'I have no record of an earlier chat yet. Ask me something and I will keep track of it.';
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const at = new Date(rec.at);
  const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
  const dayStart = new Date(at);
  dayStart.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - dayStart.getTime()) / 86400000);
  const when = days === 0 ? 'today' : days === 1 ? 'yesterday' : ymd(rec.at);
  const tail = rec.done ? '' : ' It had not finished when I last saw it.';
  return `You left off ${when} at ${hhmm}, asking: "${rec.text}".${tail}`;
}

// Keeps only a well-formed record read back from the file.
function valid(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (typeof rec.at !== 'number' || !Number.isFinite(rec.at)) return null;
  if (typeof rec.text !== 'string' || !rec.text.trim()) return null;
  return { at: rec.at, text: rec.text.slice(0, MAX_TEXT), done: rec.done === true };
}

module.exports = { MAX_TEXT, parseCommand, record, listing, valid };
