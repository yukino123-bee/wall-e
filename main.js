'use strict';
const { app, globalShortcut } = require('electron');
const path = require('path');

// Its own profile folder, so its chats and settings never mix with the original Wall-e.
app.setName('Wall-e 2');

const P = require('./src/platform');
const log = require('./src/log');
const settings = require('./src/settings');
const cli = require('./src/cli');
const chat = require('./src/chat');
const snip = require('./src/snip');
const toggle = require('./src/toggle');
const remote = require('./src/remote');
const { state } = require('./src/state');
const { createToggle, createChat, showChat } = require('./src/windows');

// On Wayland, windows cannot position themselves or stay on top reliably, so run through XWayland.
// The display backend is chosen before this file runs, so a plain launch restarts itself once with the flag.
const needsX11 = P.IS_WAYLAND && !process.argv.some((a) => a.startsWith('--ozone-platform'));
if (needsX11) {
  app.relaunch({ args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
}

function registerHotkey() {
  const key = settings.get('hotkey');
  try { state.hotkeyOk = globalShortcut.register(key, () => snip.startSnip()); } catch (err) { log.error(err.message); }
  if (!state.hotkeyOk) {
    log.warn(`Could not register hotkey ${key} (already in use, or not allowed on this desktop). `
      + 'Use the Snip button, or bind a system shortcut to: electron . --snip');
  }
}

if (needsX11) {
  // relaunching with the flag; nothing else to do in this process
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A second launch shows the panel, or with --snip starts a snip (usable as a system-wide shortcut).
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--snip')) snip.startSnip(); else showChat();
  });

  app.whenReady().then(() => {
    log.init(path.join(app.getPath('userData'), 'logs'));
    log.info(`Wall-e 2 starting on ${process.platform}${P.IS_WAYLAND ? ' (Wayland)' : ''}`);

    snip.register();
    chat.register();
    toggle.register();

    cli.ensureWorkdir();
    cli.purgeSnips(false); // anything left over from a crash
    createToggle();
    createChat();
    showChat();

    remote.start(cli);
    registerHotkey();
    if (process.argv.includes('--snip')) snip.startSnip();
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('before-quit', () => {
    state.quitting = true;
    remote.stop();
    cli.killCli(true);
    cli.purgeSnips(true);
  });
  app.on('window-all-closed', () => app.quit());
}
