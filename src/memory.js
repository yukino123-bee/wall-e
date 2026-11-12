'use strict';
// Reads and appends Mark's notes (see memory-lib.js). The file lives in the workspace folder.
const fs = require('fs');
const path = require('path');
const L = require('./memory-lib');

const file = (dir) => path.join(dir, L.FILE_NAME);

function read(dir) {
  try { return fs.readFileSync(file(dir), 'utf8'); } catch { return ''; }
}

function add(dir, note, now) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file(dir), L.formatNote(note, now));
}

module.exports = { read, add };
