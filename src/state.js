'use strict';
// Window handles and flags shared between the main-process modules.
const state = {
  toggleWin: null,
  chatWin: null,
  snipWin: null,
  quitting: false,
  hotkeyOk: false,
};

const taps = new Set(); // main-process listeners that also see every chat event (talk-back in listen.js)

function emit(ev) {
  for (const f of taps) f(ev);
  const w = state.chatWin;
  if (w && !w.isDestroyed()) w.webContents.send('chat:event', ev);
}

function fromWindow(e, win) {
  return !!win && !win.isDestroyed() && e.sender === win.webContents;
}

const tap = (f) => taps.add(f);

module.exports = { state, emit, fromWindow, tap };
