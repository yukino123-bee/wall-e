'use strict';
// "tell me when <something> shows on my screen" (see screen-alert-lib.js for the rules). The live view comes from
// screen-view.py; each check is one Claude call with the frame inline and no tools, so the model can only answer.
const { app, screen } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const L = require('./screen-alert-lib');
const view = require('./screen-view');
const A = require('./agents');
const P = require('./platform');
const cli = require('./cli');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const CHECK_TIMEOUT_MS = 45 * 1000;

let active = null; // { target, view, stop, wake, child }

const hoursSetting = () => {
  const h = Number(settings.get('screenAlertHours'));
  return Number.isFinite(h) && h > 0 ? Math.min(h, 12) : 2;
};

// One question to the model about one frame. The process is kept in run so a stop can kill it at once. Also used by
// "watch my screen" in picture mode (watch-screen.js), with its own model.
function check(run, prompt, frame, model = settings.get('screenAlertModel')) {
  const def = cli.getAgent('claude');
  const command = def ? def.command : 'claude';
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--no-session-persistence', '--model', model];
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(command, args, { cwd: cli.WORKDIR, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !P.IS_WIN }); } catch (err) { reject(err); return; }
    run.child = child;
    const parser = A.createStreamParser();
    let text = '';
    let result = '';
    const take = (evs) => evs.forEach((ev) => {
      if (ev.type === 'text') text += ev.text;
      if (ev.type === 'result' && ev.text) result = ev.text;
    });
    const timer = setTimeout(() => P.killTree(child), CHECK_TIMEOUT_MS);
    child.stdout.on('data', (d) => take(parser.feed(String(d))));
    child.stderr.on('data', () => { /* not needed */ });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      take(parser.flush());
      if (run.child === child) run.child = null;
      const reply = result || text;
      if (reply) resolve(reply); else reject(new Error(`no answer from the model (exit ${code})`));
    });
    child.stdin.on('error', () => { /* exited early */ });
    child.stdin.end(JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.jpeg } },
          { type: 'text', text: prompt },
        ],
      },
    }) + '\n');
  });
}

// Wall-e's own visible windows, blacked out in every frame so the chat (which holds Mark's words) never matches.
function ownMasks() {
  const display = screen.getPrimaryDisplay();
  const rects = [state.chatWin, state.toggleWin]
    .filter((w) => w && !w.isDestroyed() && w.isVisible())
    .map((w) => w.getBounds());
  return L.masks(rects, display.bounds);
}

async function run(target) {
  const hours = hoursSetting();
  const r0 = { target, view: null, stop: false, wake: null, child: null };
  active = r0;
  emit({ type: 'watching', source: 'alert', on: true });
  log.info('screen-alert: started');
  let result;
  try {
    r0.view = await view.open([path.join(app.getPath('userData'), 'screen-view-token')], () => {
      if (active === r0 && !r0.stop) log.info('screen-alert: the screen is no longer shared');
    });
    if (r0.stop) result = { end: 'stopped', checks: 0 };
    else {
      const prompt = L.buildPrompt(target);
      result = await L.runAlert({
        frame: () => r0.view.frame(ownMasks()),
        check: (f) => check(r0, prompt, f),
        stopped: () => r0.stop,
        sleep: (ms) => new Promise((resolve) => {
          const timer = setTimeout(() => { r0.wake = null; resolve(); }, ms);
          r0.wake = () => { clearTimeout(timer); r0.wake = null; resolve(); };
        }),
        now: () => Date.now(),
        maxMs: hours * 3600000,
      });
    }
  } catch (err) {
    result = { end: 'error', checks: 0, message: `I could not get a live view of the screen (${err.message}). GNOME has to allow screen sharing in its dialog, and it does not while the screen is locked` };
  } finally {
    if (r0.view) r0.view.close();
    if (active === r0) active = null;
    emit({ type: 'watching', source: 'alert', on: false });
  }
  log.info(`screen-alert: ended (${result.end}) after ${result.checks} check(s)`);
  if (result.end !== 'stopped') {
    emit({ type: 'text', text: L.endText(result, target, hours) });
    showChat();
  }
}

// Ends the alert at once. Returns true when one was running.
function stop() {
  const r0 = active;
  if (!r0) return false;
  r0.stop = true;
  active = null;
  if (r0.child) P.killTree(r0.child);
  if (r0.view) r0.view.kill();
  if (r0.wake) r0.wake();
  log.info('screen-alert: stopped');
  return true;
}

// Answers a parsed chat command (screen-alert-lib.parseCommand). Returns the text to show.
function handle(cmd) {
  if (cmd.type === 'bad') return cmd.reason;
  if (cmd.type === 'stop') return stop() ? 'Stopped the screen alert.' : 'No screen alert is running.';
  if (cmd.type === 'status') return active ? `I'm looking for: ${active.target}.` : 'No screen alert is running.';
  if (process.platform !== 'linux') return 'Screen alerts only work on Linux for now.';
  if (active) return `I'm already looking for "${active.target}". Say "stop the screen alert" first.`;
  run(cmd.target).catch((err) => { active = null; log.error('screen-alert:', err.message); });
  return L.startText(cmd.target, hoursSetting());
}

const status = () => ({ active: Boolean(active) });

module.exports = { handle, stop, status, check, ownMasks };
