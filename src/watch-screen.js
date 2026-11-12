'use strict';
// "watch my screen" (see watch-screen-lib.js for the rules). Every few seconds screen-focus.py says which window is in
// front; when it cannot (accessibility off) the live view from screen-view.py and a one-line model answer are used
// instead. The timeline lives in this process only and is gone after New or quitting.
const { execFile } = require('child_process');
const path = require('path');
const L = require('./watch-screen-lib');
const log = require('./log');
const settings = require('./settings');
const P = require('./platform');
const { emit } = require('./state');

const TIMEOUT_MS = 4000;

let timeline = [];
const hoursSetting = () => {
  const h = Number(settings.get('watchScreenHours'));
  return Number.isFinite(h) && h > 0 ? Math.min(h, 24) : 4;
};
let watching = false;
let stopFlag = false;
let wake = null; // ends the current pause at once when stopped
let pics = null; // picture mode: { view, child } so a stop can end the live view and a model call at once

function glance() {
  return new Promise((resolve, reject) => {
    execFile('python3', ['-I', path.join(__dirname, 'screen-focus.py')], { timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      let data = null;
      try { data = JSON.parse(String(stdout).trim() || 'null'); } catch { data = null; }
      if (!data || data.error) reject(new Error((data && data.error) || (err && err.message) || 'bad output'));
      else resolve(data);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  });
}

const gapSeconds = () => {
  const s = Number(settings.get('watchScreenDescribeSeconds'));
  return Number.isFinite(s) && s >= 30 ? s : L.DESCRIBE_GAP_MS / 1000;
};

// Picture mode: opens the live view on first use (GNOME's dialog the first time; the answer is kept in its own token
// file), then asks the model about a frame only when createPictureGlance says so.
function pictureGlance() {
  const alert = require('./screen-alert'); // loaded late: it needs Electron's screen, ready only after launch
  const { app } = require('electron');
  const run0 = { view: null, child: null, opening: null };
  pics = run0;
  const ensureView = async () => {
    if (run0.view) return run0.view;
    if (!run0.opening) {
      run0.opening = require('./screen-view').open([path.join(app.getPath('userData'), 'watch-view-token')], () => {
        if (pics === run0) log.info('watch-screen: the screen is no longer shared');
      });
    }
    let v;
    try { v = await run0.opening; } catch (err) {
      run0.opening = null;
      throw new Error(`I could not get a live view of the screen (${err.message}); GNOME has to allow screen sharing, and it does not while the screen is locked`);
    }
    if (stopFlag || pics !== run0) { v.kill(); throw new Error('stopped'); }
    run0.view = v;
    return v;
  };
  return L.createPictureGlance({
    frame: async () => (await ensureView()).frame(alert.ownMasks()),
    describe: (f) => alert.check(run0, L.describePrompt(), f, settings.get('watchScreenModel')),
    now: () => Date.now(),
    minGapMs: gapSeconds() * 1000,
  });
}

function endPictures() {
  const p = pics;
  pics = null;
  if (!p) return;
  if (p.child) P.killTree(p.child);
  if (p.view) p.view.close();
}

async function run() {
  const hours = hoursSetting();
  watching = true;
  stopFlag = false;
  emit({ type: 'watching', on: true });
  log.info('watch-screen: started');
  let picture = null;
  const r = await L.runWatcher({
    glance: L.createGlance({
      focus: glance,
      picture: () => { if (!picture) picture = pictureGlance(); return picture(); },
      pictures: settings.get('watchScreenPictures') !== false,
      onSwitch: () => {
        log.info('watch-screen: no window names, switching to pictures');
        emit({ type: 'text', text: L.pictureText(gapSeconds()) });
      },
    }),
    sleep, stopped: () => stopFlag, now: () => Date.now(),
    record: (s) => { timeline = L.record(timeline, s, Date.now()); },
    maxMs: hours * 3600000,
  });
  endPictures();
  watching = false;
  emit({ type: 'watching', on: false });
  log.info(`watch-screen: ended (${r.end}) after ${r.samples} look(s)`);
  if (r.end !== 'stopped') emit({ type: 'text', text: L.endText(r, hours) });
}

// Stops watching. clear also forgets the timeline (New). Returns true when it was watching.
function stop(clear = false) {
  if (clear) timeline = [];
  if (!watching) return false;
  stopFlag = true;
  if (pics && pics.child) P.killTree(pics.child);
  if (pics && pics.view) pics.view.kill();
  if (wake) wake();
  return true;
}

// Answers a parsed chat command (watch-screen-lib.parseCommand). Returns the text to show.
function handle(cmd) {
  if (cmd.type === 'ask') return L.summary(timeline, Date.now(), watching);
  if (cmd.type === 'stop') return stop() ? L.endText({ end: 'stopped' }) : 'I am not watching your screen.';
  if (process.platform !== 'linux') return 'Watching the screen only works on Linux for now.';
  if (watching) return 'I am already watching. Ask "what am I doing?" or say "stop watching".';
  run().catch((err) => { endPictures(); watching = false; log.error('watch-screen:', err.message); });
  return L.startText(hoursSetting());
}

const status = () => ({ watching });

// What Mark was doing, for "operate:" tasks.
const context = () => L.context(timeline, Date.now());

module.exports = { handle, stop, status, context };
