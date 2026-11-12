'use strict';
const { app, globalShortcut } = require('electron');
const path = require('path');

app.setName('Screen agent');

const P = require('./src/platform');
const log = require('./src/log');
const settings = require('./src/settings');
const autostart = require('./src/autostart');
const cli = require('./src/cli');
const chat = require('./src/chat');
const music = require('./src/music');
const evolve = require('./src/evolve');
const startup = require('./src/startup');
const network = require('./src/network');
const watch = require('./src/watch');
const healthHistory = require('./src/health-history');
const mail = require('./src/mail');
const reminders = require('./src/reminders');
const watchFile = require('./src/watch-file');
const jobs = require('./src/jobs');
const site = require('./src/site');
const downloads = require('./src/downloads');
const battery = require('./src/battery');
const limit = require('./src/limit');
const look = require('./src/look');
const study = require('./src/study');
const appUpdate = require('./src/app-update');
const dates = require('./src/dates');
const recap = require('./src/recap');
const snip = require('./src/snip');
const toggle = require('./src/toggle');
const control = require('./src/control');
const operate = require('./src/operate');
const pointer = require('./src/pointer');
const watchScreen = require('./src/watch-screen');
const screenAlert = require('./src/screen-alert');
const record = require('./src/record');
const listen = require('./src/listen');
const { state, emit } = require('./src/state');
const { createToggle, createChat, showChat } = require('./src/windows');

// On Wayland, windows cannot position themselves or stay on top reliably, so run through XWayland.
// Screenshots still use the desktop portal (see src/capture.js).
// The display backend is chosen before this file runs, so a plain launch restarts itself once with the flag.
const needsX11 = P.IS_WAYLAND && !process.argv.some((a) => a.startsWith('--ozone-platform'));
if (needsX11) {
  app.relaunch({ args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
}

// The emergency stop for computer control: it works while another window has focus.
function registerControlStop() {
  const key = settings.get('controlStopKey');
  try {
    const ok = globalShortcut.register(key, () => {
      const texts = [control.stop(), operate.stop()].filter(Boolean); // both always stop
      if (watchScreen.stop()) texts.push('Stopped watching your screen.');
      if (screenAlert.stop()) texts.push('Stopped the screen alert.');
      record.stop(); // says itself when the file is saved
      if (look.stopAct()) texts.push('Stopped the agent\'s mouse and keyboard.');
      for (const text of texts) emit({ type: 'text', text });
      if (texts.length || operate.status().running) showChat();
    });
    if (!ok) log.warn(`Could not register the computer control stop key ${key} (already in use).`);
  } catch (err) { log.error(err.message); }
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
    log.info(`Wall-e starting on ${process.platform}${P.IS_WAYLAND ? ' (Wayland)' : ''}`);


    snip.register();
    chat.register();
    music.register();
    evolve.register();
    toggle.register();

    cli.ensureWorkdir();
    cli.purgeSnips(false); // anything left over from a crash
    createToggle();
    createChat();

    // Start at login: on by default the first time, then whatever the user chose in the menu.
    if (settings.stored().autostart === undefined) {
      try { autostart.apply(true); settings.update({ autostart: true }); } catch (err) { log.error('autostart:', err.message); }
    }

    startup.run();
    network.start();
    watch.start();
    healthHistory.start();
    mail.start();
    reminders.start();
    dates.start();
    recap.start();
    downloads.start();
    battery.start();
    look.start();
    study.start();
    appUpdate.start();
    registerHotkey();
    registerControlStop();
    if (process.argv.includes('--snip')) snip.startSnip();
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('before-quit', () => {
    state.quitting = true;
    network.stop();
    watch.stop();
    healthHistory.stop();
    mail.stop();
    reminders.stop();
    watchFile.stop();
    jobs.stop();
    site.stop();
    downloads.stop();
    battery.stop();
    limit.stop();
    look.stop();
    study.stop();
    appUpdate.stop();
    dates.stop();
    evolve.stop();
    operate.stop();
    pointer.close();
    watchScreen.stop(true);
    screenAlert.stop();
    record.stop();
    listen.stop();
    cli.killCli(true);
    cli.purgeSnips(true);
  });
  app.on('window-all-closed', () => app.quit());
}
