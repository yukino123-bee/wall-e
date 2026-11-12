'use strict';
// "what windows are open?" and "read my screen" answered from the desktop's accessibility tree. This is read-only:
// it lists window titles and reads text, and never clicks, types or changes anything. Pure functions here; the reading is in screens.js. No Electron.

const MAX_SHOWN = 40; // windows listed in the chat, the rest are counted
const MAX_FIELD = 120; // characters kept from an app or window name
const MAX_TEXT = 2000; // characters of on-screen text shown in the chat
const MAX_LINES = 300; // text pieces read from the window before stopping

const ASK = [
  /^(what|which)\s+(windows|apps|programs)\s+(are\s+)?(open|running)\s*\??$/i,
  /^what('s| is)\s+(open|running)\s*(on\s+(my|the)\s+(screen|desktop))?\s*\??$/i,
  /^what('s| is)\s+on\s+(my|the)\s+(screen|desktop)\s*\??$/i,
  /^list\s+(my\s+|the\s+)?(open\s+|running\s+)?(windows|apps|programs)\s*\??$/i,
];

const READ = [
  /^(please\s+)?read\s+(my|the|this)\s+(screen|window|page)\s*(to me|out loud)?\s*\??$/i,
  /^what\s+(does|do)\s+(this|the|my)\s+(window|screen|page)\s+say\s*\??$/i,
  /^what('s| is)\s+(written|shown|showing|on the text)\s+(on|in)\s+(my|the|this)\s+(screen|window|page)\s*\??$/i,
];

// Returns { type: 'list' } for a question about open windows, or null for anything else (the agent gets it).
function parseCommand(text) {
  const t = String(text || '').trim();
  return ASK.some((re) => re.test(t)) ? { type: 'list' } : null;
}

// Returns { type: 'read' } for "read my screen" (the text of the front window), or null for anything else.
function parseReadCommand(text) {
  const t = String(text || '').trim();
  return READ.some((re) => re.test(t)) ? { type: 'read' } : null;
}

// The chat text for the text read from the front window: pieces in order, no repeats in a row, capped.
function readout(title, pieces) {
  const name = String(title || '').trim().slice(0, MAX_FIELD) || 'the front window';
  const lines = [];
  for (const piece of Array.isArray(pieces) ? pieces.slice(0, MAX_LINES) : []) {
    if (typeof piece !== 'string') continue;
    const line = piece.replace(/\s+/g, ' ').trim();
    if (!line || line === lines[lines.length - 1]) continue;
    lines.push(line);
  }
  if (!lines.length) return `I could not find any text on "${name}".`;
  let body = lines.join('\n');
  let cut = '';
  if (body.length > MAX_TEXT) {
    body = body.slice(0, MAX_TEXT).replace(/\s+\S*$/, '');
    cut = '\n(cut short)';
  }
  return `Text on "${name}":\n${body}${cut}`;
}

// The chat text for a list of { app, title } windows.
function listing(windows) {
  const list = valid(windows);
  if (!list.length) return 'I cannot see any open windows. The desktop accessibility service may be off.';
  const shown = list.slice(0, MAX_SHOWN).map((w) => `- ${w.title} (${w.app})`);
  const more = list.length > MAX_SHOWN ? `\n...and ${list.length - MAX_SHOWN} more` : '';
  return 'Open windows:\n' + shown.join('\n') + more;
}

// Keeps only well-formed windows from the helper output, without repeats, and cuts long names.
function valid(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const w of list) {
    if (!w || typeof w.app !== 'string' || typeof w.title !== 'string' || !w.title.trim()) continue;
    const item = { app: w.app.trim().slice(0, MAX_FIELD) || 'unknown app', title: w.title.trim().slice(0, MAX_FIELD) };
    const key = item.app + '\u0000' + item.title;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

module.exports = { MAX_SHOWN, MAX_FIELD, MAX_TEXT, parseCommand, listing, valid, parseReadCommand, readout };
