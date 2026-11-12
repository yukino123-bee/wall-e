'use strict';
// On every launch: check the internet and the device, show (and say) the result, and ask for today's plan.
const { net } = require('electron');
const health = require('./health');
const log = require('./log');
const { speak } = require('./speech');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const SETTLE_MS = 8000; // at login the CPU is busy and the network may not be up yet
const PING_URL = 'https://www.gstatic.com/generate_204'; // the same tiny page browsers use to test a connection

let context = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// { online, pingMs }. The network can still be coming up, so try a few times.
async function checkInternet() {
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    try {
      const res = await net.fetch(PING_URL, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
      if (res.status < 500) return { online: true, pingMs: Date.now() - t };
    } catch { /* not reachable yet */ }
    if (i < 2) await sleep(3000);
  }
  return { online: false, pingMs: 0 };
}

async function chatLoaded() {
  const w = state.chatWin;
  if (w && !w.isDestroyed() && w.webContents.isLoading()) {
    await new Promise((r) => w.webContents.once('did-finish-load', r));
  }
}

async function run() {
  if (!settings.get('startupBrief')) return;
  try {
    await sleep(SETTLE_MS);
    const data = { ...(await health.collect()), ...(await checkInternet()) };
    const rep = health.report(data);
    context = 'Background (not part of my message): when Wall-e started, it showed me this device check and asked what my plan is for today\'s session. '
      + 'If my message below is about the plan for today, treat it as that and keep it in mind for the session. Otherwise just answer my message normally '
      + 'and do not bring up the check unless it matters.\n' + rep.text;
    await chatLoaded();
    if (state.quitting) return;
    emit({ type: 'health', data: health.visual(data) });
    emit({ type: 'text', text: 'What is our plan for today’s session?' });
    showChat();
    if (settings.get('startupSpeak')) speak(rep.spoken);
    log.info(`startup: check shown (online=${data.online}, warnings=${rep.warnings.length})`);
  } catch (err) {
    log.error('startup: check failed:', err.message);
  }
}

// Handed to the agent once, with Mark's first message after launch.
function takeContext() {
  const c = context;
  context = '';
  return c;
}

module.exports = { run, takeContext };
