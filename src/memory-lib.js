'use strict';
// Things Mark asks Wall-e to remember ("remember that I like tea"). Kept in a plain file in the workspace and sent
// with every agent message. Pure functions here; the file access is in memory.js. No Electron.

const MAX_NOTE = 500; // characters per note
const MAX_CONTEXT = 3000; // characters of notes sent with each message (the newest are kept)
const FILE_NAME = 'mark-notes.md';

// "remember that ...", "remember: ...", "please remember that ..." and "what do you remember about me?"
const ADD = /^(?:please\s+)?remember\s*(?:that\b|:)\s*(.+)$/is;
const LIST = /^what\s+do\s+you\s+(?:remember|know)\s+about\s+me\??$/i;

// Returns { type: 'add', note } or { type: 'list' } for a chat message handled by the app, otherwise null.
function parseCommand(text) {
  const t = String(text || '').trim();
  if (LIST.test(t)) return { type: 'list' };
  const m = ADD.exec(t);
  if (m) {
    const note = m[1].replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
    return note ? { type: 'add', note } : null;
  }
  return null;
}

// One dated line per note, e.g. "- 2026-10-27: Likes tea".
function formatNote(note, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const clean = String(note).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  return `- ${day}: ${clean}\n`;
}

// The notes to send with a message: the newest lines that fit in MAX_CONTEXT characters.
function context(md) {
  const lines = String(md || '').split('\n').filter((l) => l.startsWith('- '));
  const kept = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (size + lines[i].length + 1 > MAX_CONTEXT) break;
    kept.unshift(lines[i]);
    size += lines[i].length + 1;
  }
  if (!kept.length) return '';
  return 'Things Mark asked you to remember about him (use them when they help, and do not repeat them back unless asked):\n' + kept.join('\n');
}

// What the chat shows for "what do you remember about me?".
function listing(md) {
  const lines = String(md || '').split('\n').filter((l) => l.startsWith('- '));
  if (!lines.length) return 'I do not have anything saved about you yet. Say "remember that ..." and I will keep it.';
  return 'Here is what I remember about you:\n' + lines.join('\n');
}

module.exports = { FILE_NAME, MAX_NOTE, parseCommand, formatNote, context, listing };
