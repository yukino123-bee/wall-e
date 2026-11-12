'use strict';
// New mail in a local Maildir folder (the new/ part of a Maildir, as Thunderbird, mutt and most mail servers keep it).
// Only the headers of each new message are read, never the body, and no login or network is used. Pure functions here
// plus the folder reader; the timer and the chat message are in mail.js. No Electron.
const fs = require('fs');
const path = require('path');

const MAX_FIELD = 120; // characters kept for a sender or subject
const HEAD_BYTES = 16384; // the headers of a message are read from its first bytes only

// Reads From and Subject from the header block (up to the first empty line). Folded lines are joined.
function parseHeaders(text) {
  const head = String(text || '').split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
  const field = (name) => {
    const m = new RegExp('^' + name + ':[ \\t]*(.*)$', 'im').exec(head);
    return m ? clean(m[1]) : '';
  };
  return { from: field('From'), subject: field('Subject') };
}

// Removes control characters and whitespace runs, and caps the length.
function clean(s) {
  return String(s).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_FIELD);
}

// "Alice Smith <alice@example.com>" -> "Alice Smith"; a bare address stays as it is.
function displayName(raw) {
  const addr = /<([^>]*)>/.exec(raw);
  const name = raw.replace(/<[^>]*>/g, '').replace(/"/g, '').trim();
  return clean(name || (addr ? addr[1] : raw));
}

// The ids (file names) that were not seen before.
function newIds(seen, ids) {
  return ids.filter((id) => !seen.has(id));
}

// What the chat says about new mail. The first message is the latest one.
function notice(list) {
  if (!list.length) return null;
  const who = (m) => m.from || 'an unknown sender';
  const first = list[0];
  if (list.length === 1) return `New mail, Mark: from ${who(first)}: ${first.subject || '(no subject)'}`;
  const others = list.slice(1).map(who);
  const shown = others.slice(0, 3);
  const extra = others.length > 3 ? ` and ${others.length - 3} more` : '';
  const names = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  return `${list.length} new emails, Mark. Latest from ${who(first)}: ${first.subject || '(no subject)'}. Also from ${names}${extra}.`;
}

// Reads the headers of the messages in <dir>/new, sorted by file name. A missing folder or an unreadable file is skipped.
function readNew(dir) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, 'new')).filter((n) => !n.startsWith('.')).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const id of names) {
    try {
      const file = path.join(dir, 'new', id);
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(HEAD_BYTES);
      const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
      fs.closeSync(fd);
      const h = parseHeaders(buf.toString('utf8', 0, n));
      out.push({ id, from: displayName(h.from), subject: h.subject });
    } catch {
      // skip a file we cannot read
    }
  }
  return out;
}

module.exports = { MAX_FIELD, parseHeaders, displayName, newIds, notice, readNew };
