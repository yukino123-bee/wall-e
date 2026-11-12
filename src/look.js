'use strict';
// Serves the agent's screenshot requests (src/look.sh creates <workdir>/look/request; the answer goes to look/done).
// Only while a task Mark sent is running, up to 5 per task, each one shown in the chat. Shots are saved with the
// snips, so New, quitting and the snip retention clear them.
// A request with a JSON step in it is a mouse or keyboard step instead (look-lib.checkStep): Mark allows it once per
// task with a card in the chat, then each step goes through operate's portal input and shows a line in the chat.
// Stop, New, the stop key and the end of the task close the input at once.
// A request "remind: <command>" sets or lists reminders and alarms for Mark (look-lib.checkRemind), and
// "date: <command>" saves or lists dates he is warned about the day before (look-lib.checkDate).
const { screen, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./look-lib');
const P = require('./platform');
const log = require('./log');
const settings = require('./settings');
const { WORKDIR } = require('./cli');
const { captureDisplay } = require('./capture');
const pointer = require('./pointer');
const { state, emit } = require('./state');
const operate = require('./operate');
const PT = require('./point-lib');
const OL = require('./operate-lib');
const { showChat } = require('./windows');
const reminders = require('./reminders');
const dates = require('./dates');
const DL = require('./date-lib');

const DIR = path.join(WORKDIR, 'look');
const REQUEST = path.join(DIR, 'request');
const DONE = path.join(DIR, 'done');
const MAX_WIDTH = 1568;

let running = false;
let used = 0;
let taking = false;
let watcher = null;
let last = null; // { size, bounds } of the last screenshot in this task: act positions are its pixels
let acts = 0;
let allowed = false;
let refused = false;
let asking = null; // { id, resolve } while the card waits for Mark
let hands = null; // the portal input helper, open from the first allowed step until the task ends
const ASK_MS = 2 * 60000;

// Ends input for this task at once: the waiting card says no and the helper is killed.
function stopAct() {
  const active = Boolean(asking || hands);
  refused = true;
  if (asking) asking.resolve(false);
  if (hands) { hands.kill(); hands = null; }
  return active;
}

function begin() { running = true; used = 0; acts = 0; last = null; allowed = false; refused = false; }
function end() { running = false; stopAct(); }

function askMark(step) {
  return new Promise((resolve) => {
    const id = Date.now();
    const timer = setTimeout(() => done(false), ASK_MS);
    function done(yes) {
      clearTimeout(timer);
      if (asking && asking.id === id) asking = null;
      emit({ type: 'act-ask-end', id });
      resolve(yes);
    }
    asking = { id, resolve: done };
    emit({ type: 'act-ask', id, text: L.askText(step) });
    showChat();
  });
}

async function act(json) {
  const d = L.decideAct({ enabled: settings.get('agentAct'), running, size: last && last.size, acts, refused, operating: operate.status().running });
  if (!d.ok) return 'no ' + d.reason;
  const own = [state.chatWin, state.toggleWin].filter((w) => w && !w.isDestroyed() && w.isVisible())
    .map((w) => OL.toImageRect(w.getBounds(), last.bounds, last.size));
  const chatFocused = Boolean(state.chatWin && !state.chatWin.isDestroyed() && state.chatWin.isFocused());
  const c = L.checkStep(json, last.size, own, chatFocused);
  if (c.error) return 'no ' + c.error;
  if (!allowed) {
    if (!(await askMark(c.step))) { refused = true; return 'no Mark did not allow it for this task. Do not ask again; tell him in your reply what to do.'; }
    if (!running || refused) return 'no it was stopped.';
    allowed = true;
  }
  if (!hands) {
    try { hands = await operate.openInput(); } catch (err) { refused = true; return 'no the desktop did not allow input: ' + err.message; }
    if (!running || refused) { hands.kill(); hands = null; return 'no it was stopped.'; }
  }
  acts++;
  emit({ type: 'text', text: L.actText(c.step, acts) });
  const p = OL.previewPoint(c.step);
  // shortcut: the portal places positions on the screen Mark shared; with two monitors that may not be the one in the screenshot
  if (p) await pointer.show(PT.toScreen(p, last.size, last.bounds), last.bounds, { label: c.step.target, ms: 600 }).catch(() => {});
  if (!running || refused || !hands) return 'no it was stopped.';
  await hands.send(OL.portalOps(c.step, last.size));
  log.info('look: agent input step', acts);
  return 'ok done; take a screenshot to see the result';
}

function answer(line) {
  fs.writeFileSync(DONE + '.tmp', line + '\n');
  fs.renameSync(DONE + '.tmp', DONE); // the script never reads half a line
}

async function shot() {
  const chat = state.chatWin && state.chatWin.isVisible() ? state.chatWin : null;
  const toggle = state.toggleWin && state.toggleWin.isVisible() ? state.toggleWin : null;
  if (chat) chat.hide();
  if (toggle) toggle.hide();
  try {
    await P.sleep(250);
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    let img = await captureDisplay(display);
    if (img.getSize().width > MAX_WIDTH) img = img.resize({ width: MAX_WIDTH, quality: 'best' });
    last = { size: img.getSize(), bounds: display.bounds };
    const file = path.join(WORKDIR, 'snips', `snip-look-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, img.toPNG());
    return file;
  } finally {
    // showInactive: Mark's window keeps the focus
    if (toggle && !toggle.isDestroyed()) toggle.showInactive();
    if (chat && !chat.isDestroyed()) chat.showInactive();
  }
}

async function serve() {
  if (taking || !fs.existsSync(REQUEST)) return;
  taking = true;
  try {
    const body = fs.readFileSync(REQUEST, 'utf8').trim();
    fs.rmSync(REQUEST, { force: true });
    if (body.startsWith('remind:')) {
      const r = L.checkRemind(body.slice(7).trim(), running);
      if (r.error) { answer('no ' + r.error); return; }
      const text = reminders.handle(r.cmd);
      emit({ type: 'text', text });
      log.info('look: reminder command from the agent,', r.cmd.type);
      answer('ok ' + text.replace(/\s+/g, ' '));
      return;
    }
    if (body.startsWith('date:')) {
      const r = L.checkDate(body.slice(5).trim(), running);
      if (r.error) { answer('no ' + r.error); return; }
      if (r.cmd.type === 'set') dates.add(r.cmd.text, r.cmd.date);
      const text = r.cmd.type === 'set' ? DL.confirm(r.cmd.date, r.cmd.text) : DL.listing(dates.list(), Date.now());
      emit({ type: 'text', text });
      log.info('look: date command from the agent,', r.cmd.type);
      answer('ok ' + text.replace(/\s+/g, ' '));
      return;
    }
    if (body) { answer(await act(body)); return; }
    const d = L.decide({ enabled: settings.get('agentLook'), running, used });
    if (!d.ok) { answer('no ' + d.reason); log.info('look: refused,', d.reason); return; }
    used++;
    const file = await shot();
    answer('ok ' + file);
    emit({ type: 'text', text: L.shownText(used) });
    log.info('look: screenshot for the agent', used);
  } catch (err) {
    log.warn('look failed:', err.message);
    try { answer('no it failed: ' + err.message); } catch { /* folder gone */ }
  } finally {
    taking = false;
    if (fs.existsSync(REQUEST)) serve(); // a request that came while this one waited for Mark
  }
}

function start() {
  fs.mkdirSync(DIR, { recursive: true });
  fs.rmSync(REQUEST, { force: true });
  try { watcher = fs.watch(DIR, () => { serve(); }); } catch (err) { log.warn('look: cannot watch', err.message); }
  ipcMain.on('look:act-answer', (e, { id, yes }) => {
    if (!state.chatWin || e.sender !== state.chatWin.webContents) return;
    if (asking && asking.id === id) asking.resolve(yes === true);
  });
}

function stop() { if (watcher) watcher.close(); watcher = null; }

module.exports = { begin, end, start, stop, stopAct };
