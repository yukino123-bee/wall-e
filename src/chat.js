'use strict';
// Chat IPC: sending messages to the selected agent, stopping, resetting.
const { ipcMain } = require('electron');
const P = require('./platform');
const cli = require('./cli');
const { showChat } = require('./windows');
const settings = require('./settings');
const { state, emit, fromWindow } = require('./state');

let busy = false;
let selectedAgent = P.commandExists('claude') ? 'claude' : 'agy';

function setToggleWorking(on) {
  const w = state.toggleWin;
  if (w && !w.isDestroyed()) w.webContents.send('toggle:working', on);
}

function newChat() {
  busy = false;
  setToggleWorking(false);
  cli.resetChat();
  cli.purgeSnips(true); // the conversation is gone, so are the screenshots
  if (state.chatWin && !state.chatWin.isDestroyed()) state.chatWin.webContents.send('chat:reset');
}

function register() {
  ipcMain.handle('app:info', (e) => {
    if (!fromWindow(e, state.chatWin)) return null;
    return {
      workdir: cli.WORKDIR, agents: cli.agentList(), selected: selectedAgent,
      hotkey: state.hotkeyOk ? settings.get('hotkey') : '', modeAgents: settings.get('modeAgents'),
    };
  });

  ipcMain.handle('agent:select', async (e, id) => {
    if (!fromWindow(e, state.chatWin)) return { ok: false, id: selectedAgent };
    if (!cli.agentList().some((a) => a.id === id)) return { ok: false, id: selectedAgent };
    if (!(await cli.confirmCli(id))) return { ok: false, id: selectedAgent };
    selectedAgent = id;
    return { ok: true, id };
  });

  ipcMain.on('chat:close', (e) => { if (fromWindow(e, state.chatWin)) state.chatWin.hide(); });
  ipcMain.on('chat:new', (e) => { if (fromWindow(e, state.chatWin)) newChat(); });
  ipcMain.on('chat:stop', (e) => {
    if (!fromWindow(e, state.chatWin)) return;
    cli.killCli(true);
  });
  ipcMain.on('chat:show', (e) => { if (fromWindow(e, state.chatWin)) showChat(); });

  ipcMain.handle('chat:send', async (e, payload) => {
    if (!fromWindow(e, state.chatWin) || busy || !payload) return;
    const text = String(payload.text || '').trim();
    const images = (Array.isArray(payload.images) ? payload.images : [])
      .filter((s) => typeof s === 'string' && s.startsWith('data:image/png;base64,'));
    if (!text && !images.length) return;
    const mode = cli.MODES.includes(payload.mode) ? payload.mode : 'chat';

    busy = true;
    setToggleWorking(true);
    const gen = cli.currentGen();
    try {
      await cli.runCli(selectedAgent, text, images, mode);
    } catch (err) {
      if (gen === cli.currentGen()) emit({ type: 'error', message: err.message || String(err) });
    } finally {
      if (gen === cli.currentGen()) { busy = false; emit({ type: 'done' }); }
      if (!busy) setToggleWorking(false);
    }
  });
}

const isBusy = () => busy;

module.exports = { register, newChat, isBusy };
