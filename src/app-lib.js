'use strict';
// "open the calculator" and "launch Files" start an app that is installed on this computer. Pure functions here;
// the menu entries are read and the app is started in apps.js. Only installed menu entries are started, never a
// command typed in the chat.

const MAX_NAME = 60; // characters of an app name that are kept

// "open", "launch" or "start" followed by a name. A name with a dot, slash, backslash or colon is a file or address
// (for example "notes.txt" or "github.com"), so it is left to the browser step or the agent.
const OPEN = /^(?:please\s+)?(?:open|launch|start)\s+(?:the\s+)?(?:app\s+)?(.+?)\s*[.!?]?$/i;

// Returns { type: 'app', name } or null for anything else.
function parseCommand(text) {
  const m = OPEN.exec(String(text || '').trim());
  if (!m) return null;
  const name = m[1].replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
  if (!name || /[./\\:]/.test(name)) return null;
  return { type: 'app', name };
}

// The app name from a .desktop menu entry text, or null when it is not a normal app shown in the menu.
function parseDesktop(text) {
  const fields = new Map();
  let inEntry = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inEntry || !line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!fields.has(key)) fields.set(key, line.slice(eq + 1).trim());
  }
  if (fields.get('Type') !== 'Application' || fields.get('Hidden') === 'true' || fields.get('NoDisplay') === 'true') return null;
  const name = fields.get('Name');
  return name ? { name } : null;
}

// Compares names loosely: case, extra spaces and a leading "the" do not matter. Exact match only, so "calc" is not "Calculator".
function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/^the /, '').trim();
}

// The first installed app with this name, or null.
function findApp(entries, name) {
  const want = norm(name);
  if (!want) return null;
  return (entries || []).find((e) => norm(e.name) === want) || null;
}

// The chat reply for the app being opened.
function confirm(app) {
  return `Opening ${app.name}.`;
}

module.exports = { MAX_NAME, parseCommand, parseDesktop, findApp, confirm };
