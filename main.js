'use strict';
const { app, globalShortcut, ipcMain, Notification, shell } = require('electron');
const fs = require('fs');
const path = require('path');

// Keep Buddy's existing Electron profile separate from the LOQ tool's profile.
const profile = path.join(app.getPath('appData'), 'Wall-e 2');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setName('LOQ');

const P = require('./src/platform');
const log = require('./src/log');
const settings = require('./src/settings');
const cli = require('./src/cli');
const chat = require('./src/chat');
const snip = require('./src/snip');
const toggle = require('./src/toggle');
const brain = require('./src/brain');
const { createLoqBridge } = require('./src/loqBridge');
const { state, fromWindow } = require('./src/state');
const { createToggle, createChat, showChat } = require('./src/windows');

let loqBridge = null;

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
    log.info(`LOQ starting on ${process.platform}${P.IS_WAYLAND ? ' (Wayland)' : ''}`);

    snip.register();
    chat.register();
    toggle.register();

    cli.ensureWorkdir();
    cli.purgeSnips(false); // anything left over from a crash
    createToggle();
    createChat();
    showChat();

    registerHotkey();
    if (process.argv.includes('--snip')) snip.startSnip();

    ipcMain.handle('shell:reveal', async (e, targetPath) => {
      if (!fromWindow(e, state.chatWin) || typeof targetPath !== 'string' || !targetPath.trim()) {
        return { ok: false };
      }
      const p = targetPath.trim();
      try {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
          shell.showItemInFolder(p);
          return { ok: true };
        }
        const errMsg = await shell.openPath(p);
        return { ok: !errMsg, error: errMsg || undefined };
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });

    loqBridge = createLoqBridge({
      port: settings.get('errorBridgePort'),
      isEnabled: () => settings.get('loqAutoFix') !== false,
      isNotifyEnabled: () => settings.get('loqNotifyOnComplete') !== false,
      logger: log,
      onReport: ({ report, summary, prompt }) => {
        log.warn(`LOQ auto-error received (${report.kind}): ${summary}`);
        showChat();
        const sendToRenderer = () => {
          if (state.chatWin && !state.chatWin.isDestroyed()) {
            state.chatWin.webContents.send('chat:auto-message', {
              summary,
              prompt,
              report,
              mode: 'chat',
            });
          }
        };
        if (state.chatWin && !state.chatWin.isDestroyed() && state.chatWin.webContents.isLoading()) {
          state.chatWin.webContents.once('did-finish-load', sendToRenderer);
        } else {
          sendToRenderer();
        }
      },
      onComplete: ({ completion, notice }) => {
        log.info(`LOQ completion received (${completion.workspace}): ${notice.headline}`);
        brain.recordExchange({
          agent: 'loq-notify',
          mode: 'chat',
          userText: '',
          assistantText: notice.brainNote,
        });
        try {
          if (Notification.isSupported()) {
            const n = new Notification({
              title: notice.title,
              body: notice.notificationBody,
            });
            n.on('click', () => showChat());
            n.show();
          }
        } catch (err) {
          log.warn('Desktop notification failed:', err.message || String(err));
        }
        showChat();
        const sendToRenderer = () => {
          if (state.chatWin && !state.chatWin.isDestroyed()) {
            state.chatWin.webContents.send('chat:loq-complete', {
              completion,
              notice,
            });
          }
        };
        if (state.chatWin && !state.chatWin.isDestroyed() && state.chatWin.webContents.isLoading()) {
          state.chatWin.webContents.once('did-finish-load', sendToRenderer);
        } else {
          sendToRenderer();
        }
      },
    });
    loqBridge.start().catch((err) => log.warn('loqBridge start error:', err.message));
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('before-quit', () => {
    state.quitting = true;
    if (loqBridge) loqBridge.stop().catch(() => {});
    cli.killCli(true);
    cli.purgeSnips(true);
  });
  app.on('window-all-closed', () => app.quit());
}
