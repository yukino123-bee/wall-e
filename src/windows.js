'use strict';
const { BrowserWindow, Menu, screen } = require('electron');
const path = require('path');
const P = require('./platform');
const settings = require('./settings');
const { state } = require('./state');

const TOGGLE_SIZE = 56;
const chatW = () => settings.get('chatWidth');
const chatH = () => settings.get('chatHeight');

function webPrefs() {
  return {
    preload: path.join(__dirname, '..', 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  };
}

const page = (name) => path.join(__dirname, '..', 'renderer', name);
const icon = page('loq-icon.png');

function pinAboveFullscreen(win) {
  if (!win || win.isDestroyed()) return;
  win.setAlwaysOnTop(true, 'screen-saver');
  if (typeof win.moveTop === 'function') win.moveTop();
}

function makeAlwaysOnTop(win) {
  win.setAlwaysOnTop(true, 'screen-saver');
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch { /* ignored where unsupported */ }
}

function createToggle() {
  const wa = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    title: 'LOQ launcher', icon,
    width: TOGGLE_SIZE, height: TOGGLE_SIZE,
    x: wa.x + wa.width - TOGGLE_SIZE - 24,
    y: wa.y + wa.height - TOGGLE_SIZE - 24,
    frame: false, transparent: true, resizable: false, maximizable: false,
    minimizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, show: false, webPreferences: webPrefs(),
  });
  state.toggleWin = win;
  makeAlwaysOnTop(win);
  win.loadFile(page('toggle.html'));
  win.once('ready-to-show', () => {
    win.show();
    pinAboveFullscreen(win);
  });
  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
      pinAboveFullscreen(win);
    }
  });
  // On Windows, browsers entering HTML5 fullscreen can push existing topmost windows behind them.
  // Re-asserting screen-saver z-order without stealing focus keeps the floating button visible.
  let topTimer = null;
  if (P.IS_WIN) {
    win.on('blur', () => { if (win.isVisible()) pinAboveFullscreen(win); });
    topTimer = setInterval(() => {
      if (win.isDestroyed()) return;
      if (win.isVisible()) pinAboveFullscreen(win);
      if (state.chatWin && !state.chatWin.isDestroyed() && state.chatWin.isVisible()) {
        pinAboveFullscreen(state.chatWin);
      }
    }, 1000);
  }
  win.on('closed', () => {
    if (topTimer) { clearInterval(topTimer); topTimer = null; }
    state.toggleWin = null;
  });
}

function attachContextMenu(win) {
  win.webContents.on('context-menu', (_e, params) => {
    const items = [];
    if (params.misspelledWord) {
      if (params.dictionarySuggestions.length) {
        for (const suggestion of params.dictionarySuggestions) {
          items.push({
            label: suggestion,
            click: () => win.webContents.replaceMisspelling(suggestion),
          });
        }
      } else {
        items.push({ label: 'No spelling suggestions', enabled: false });
      }
      items.push(
        { type: 'separator' },
        {
          label: 'Add to dictionary',
          click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push(
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

function createChat() {
  const win = new BrowserWindow({
    title: 'LOQ', icon,
    width: chatW(), height: chatH(), frame: false, resizable: false,
    maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: false, alwaysOnTop: true, show: false,
    transparent: true, hasShadow: false, backgroundColor: '#00000000',
    webPreferences: { ...webPrefs(), backgroundThrottling: false, spellcheck: true }, // keep running while hidden
  });
  state.chatWin = win;
  makeAlwaysOnTop(win);
  attachContextMenu(win);
  win.loadFile(page('chat.html'));
  // Closing the panel only hides it, so the agent session keeps running.
  win.on('close', (e) => { if (!state.quitting) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => {
    state.chatWin = null;
    if (!state.quitting) { createChat(); showChat(); } // never leave the app without its panel
  });
}

function positionChat() {
  const { chatWin, toggleWin } = state;
  if (!chatWin || chatWin.isDestroyed() || !toggleWin || toggleWin.isDestroyed()) return;
  const tb = toggleWin.getBounds();
  const wa = screen.getDisplayMatching(tb).workArea;
  const W = Math.min(chatW(), Math.max(360, wa.width - 32));
  const H = Math.min(chatH(), Math.max(460, wa.height - 32));
  const gap = 8;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const leftX = tb.x - gap - W;
  const rightX = tb.x + tb.width + gap;
  let x;
  let y;
  if (leftX >= wa.x || rightX + W <= wa.x + wa.width) {
    // Beside the toggle (left if there is room, else right), so the toggle is never covered.
    x = leftX >= wa.x ? leftX : rightX;
    y = clamp(tb.y + tb.height - H, wa.y, wa.y + wa.height - H); // bottom edges aligned
  } else {
    // Screen too narrow for a side placement: above the toggle, or below if there is no room.
    x = clamp(tb.x + tb.width - W, wa.x, wa.x + wa.width - W);
    y = tb.y - H - gap;
    if (y < wa.y) y = clamp(tb.y + tb.height + gap, wa.y, wa.y + wa.height - H);
  }
  chatWin.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
}

function showChat() {
  const { chatWin } = state;
  if (!chatWin || chatWin.isDestroyed()) return;
  positionChat();
  pinAboveFullscreen(chatWin);
  chatWin.show();
  chatWin.focus();
}

function toggleChat() {
  const { chatWin } = state;
  if (!chatWin) return;
  if (chatWin.isVisible()) chatWin.hide(); else showChat();
}

module.exports = { TOGGLE_SIZE, webPrefs, createToggle, createChat, positionChat, showChat, toggleChat };
