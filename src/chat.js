'use strict';
// Chat IPC: sending messages to the selected agent, stopping, resetting.
const { ipcMain } = require('electron');
const cli = require('./cli');
const { showChat } = require('./windows');
const settings = require('./settings');
const { state, emit, fromWindow } = require('./state');

let busy = false;
let selectedAgent = '';

function pickValidAgent(agents) {
  const list = agents || cli.agentList();
  if (list.some((a) => a.id === selectedAgent)) return selectedAgent;
  const saved = settings.get('selectedAgent');
  if (saved && list.some((a) => a.id === saved)) {
    selectedAgent = saved;
    return selectedAgent;
  }
  selectedAgent = list[0] ? list[0].id : '';
  return selectedAgent;
}

async function detectAndNotify() {
  const agents = await cli.refreshAgents();
  pickValidAgent(agents);
  if (state.chatWin && !state.chatWin.isDestroyed()) {
    state.chatWin.webContents.send('agents:updated', {
      agents, selected: selectedAgent, detecting: false,
    });
  }
  return { agents, selected: selectedAgent, detecting: false };
}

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
  pickValidAgent();
  detectAndNotify().catch(() => {});

  ipcMain.handle('app:info', (e) => {
    if (!fromWindow(e, state.chatWin)) return null;
    const agents = cli.agentList();
    pickValidAgent(agents);
    const allSkills = cli.listSkills();
    const validNames = new Set(allSkills.map((s) => s.name));
    const enabledSkills = (settings.get('enabledSkills') || []).filter((n) => validNames.has(n));
    return {
      workdir: cli.WORKDIR, agents, selected: selectedAgent,
      detecting: cli.isDetecting(),
      skills: allSkills, enabledSkills,
      hotkey: state.hotkeyOk ? settings.get('hotkey') : '', modeAgents: settings.get('modeAgents'),
    };
  });

  ipcMain.handle('skills:set', (e, names) => {
    if (!fromWindow(e, state.chatWin)) return [];
    const valid = new Set(cli.listSkills().map((s) => s.name));
    const clean = Array.isArray(names) ? [...new Set(names.filter((n) => valid.has(n)))] : [];
    settings.update({ enabledSkills: clean });
    return clean;
  });

  ipcMain.handle('agents:refresh', async (e) => {
    if (!fromWindow(e, state.chatWin)) return null;
    return detectAndNotify();
  });

  ipcMain.handle('agent:select', async (e, id) => {
    if (!fromWindow(e, state.chatWin)) return { ok: false, id: selectedAgent };
    if (!cli.agentList().some((a) => a.id === id)) return { ok: false, id: selectedAgent };
    if (!(await cli.confirmCli(id))) return { ok: false, id: selectedAgent };
    selectedAgent = id;
    settings.update({ selectedAgent: id });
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
