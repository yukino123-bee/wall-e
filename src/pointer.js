'use strict';
// Draws a ring on the real screen to show Mark where something is ("show me where the Save button is") or where an
// operate: step is about to click. The ring lives in a see-through, always-on-top window that lets every click
// through and can never take the focus, so it cannot be clicked or typed into. See point-lib.js.
const { BrowserWindow } = require('electron');
const path = require('path');
const PT = require('./point-lib');
const { webPrefs } = require('./windows');

let win = null;
let ready = null;
let hideTimer = null;
let finish = null; // resolves the show() that is on screen now

function ensure(bounds) {
  if (win && !win.isDestroyed()) {
    win.setBounds(bounds);
    return ready;
  }
  win = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    transparent: true, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false,
    backgroundColor: '#00000000', webPreferences: webPrefs(),
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.on('closed', () => { win = null; ready = null; });
  const w = win;
  ready = new Promise((resolve) => w.webContents.once('did-finish-load', resolve));
  win.loadFile(path.join(__dirname, '..', 'renderer', 'pointer.html'));
  return ready;
}

function hide() {
  clearTimeout(hideTimer);
  hideTimer = null;
  if (win && !win.isDestroyed()) win.hide();
  if (finish) { const f = finish; finish = null; f(); }
}

// Shows the ring at desktop point `pt` on the display with `bounds` for `ms` milliseconds. Resolves once it is gone
// (also when another ring replaces it or hide() is called).
async function show(pt, bounds, { label = '', ms = 6000 } = {}) {
  hide();
  await ensure(bounds);
  if (!win || win.isDestroyed()) return;
  const local = PT.toLocal(pt, bounds);
  win.webContents.send('pointer:show', { x: local.x, y: local.y, label: String(label).slice(0, 80) });
  win.showInactive();
  await new Promise((resolve) => {
    finish = resolve;
    hideTimer = setTimeout(hide, ms);
  });
}

function close() {
  hide();
  if (win && !win.isDestroyed()) win.destroy();
}

module.exports = { show, hide, close };
