'use strict';
// Reads the installed app menu entries (.desktop files) and starts one with gio, the same way the desktop does.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const appLib = require('./app-lib');

// Personal entries first, so a local copy overrides a system one with the same name.
function dirs() {
  return [
    path.join(os.homedir(), '.local/share/applications'),
    '/usr/local/share/applications',
    '/usr/share/applications',
  ];
}

// Every usable menu entry, read fresh each time so newly installed apps are found. Linux only; elsewhere the list is empty.
function list() {
  const entries = [];
  for (const dir of dirs()) {
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.desktop')) continue;
      const file = path.join(dir, f);
      try {
        const app = appLib.parseDesktop(fs.readFileSync(file, 'utf8'));
        if (app) entries.push({ ...app, path: file });
      } catch {
        // An unreadable entry is skipped.
      }
    }
  }
  return entries;
}

// Starts the app with gio. No shell is used, and the menu entry's own command runs, nothing typed by Mark.
function launch(app) {
  return new Promise((resolve, reject) => {
    execFile('gio', ['launch', app.path], { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()));
      else resolve();
    });
  });
}

module.exports = { list, launch };
