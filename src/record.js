'use strict';
// Screen recording for "record my screen" (record-lib.js). Uses screen-view.py --record through screen-view.js; GNOME
// asks which screen to share the first time and the answer is kept in its own token file. One recording at a time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { app } = require('electron');
const log = require('./log');
const view = require('./screen-view');
const L = require('./record-lib');
const { emit } = require('./state');
const { showChat } = require('./windows');

const run = promisify(execFile);

let active = null; // { file, started, view, timer, why, opening }

function finish(r0) {
  clearTimeout(r0.timer);
  if (active === r0) active = null;
  if (r0.cancelled) { fs.rm(r0.file, { force: true }, () => {}); return; }
  const ms = Date.now() - r0.started;
  log.info(`record: saved (${r0.why || 'ended'}) after ${L.length(ms)}`);
  emit({ type: 'text', text: L.savedText(r0.file, ms, r0.why || 'ended') });
  showChat();
}

async function start(seconds) {
  const dir = path.join(app.getPath('videos'), 'Wall-e');
  fs.mkdirSync(dir, { recursive: true });
  const r0 = { file: path.join(dir, L.fileName(new Date())), started: 0, view: null, timer: null, why: null, opening: true };
  active = r0;
  try {
    r0.view = await view.open([path.join(app.getPath('userData'), 'record-token'), '--record', r0.file], () => finish(r0));
  } catch (err) {
    if (active === r0) active = null;
    fs.rm(r0.file, { force: true }, () => {});
    log.warn('record: could not start:', err.message);
    emit({ type: 'text', text: `I could not record the screen (${err.message}). GNOME has to allow screen sharing in its dialog, and it does not while the screen is locked.` });
    return;
  }
  r0.opening = false;
  r0.started = Date.now();
  if (active !== r0) { // stopped while GNOME's dialog was open
    r0.cancelled = true;
    r0.view.close();
    emit({ type: 'text', text: 'Recording cancelled.' });
    return;
  }
  const ms = (seconds || L.MAX_MINUTES * 60) * 1000;
  r0.timer = setTimeout(() => { r0.why = 'time'; r0.view.close(); }, ms);
  log.info('record: started');
  emit({ type: 'text', text: L.startedText(seconds) });
}

// Ends the recording; the helper finishes the file and finish() reports it. Returns true when one was running.
function stop() {
  const r0 = active;
  if (!r0) return false;
  active = null;
  r0.why = 'asked';
  if (r0.view) r0.view.close();
  return true;
}

// Answers a parsed chat command. Returns the text to show.
function handle(cmd) {
  if (cmd.type === 'bad') return cmd.reason;
  if (cmd.type === 'stop') return stop() ? 'Stopping the recording...' : 'I am not recording.';
  if (cmd.type === 'status') {
    if (!active) return 'I am not recording.';
    return active.opening ? 'Waiting for GNOME to share the screen.' : `Yes, recording for ${L.length(Date.now() - active.started)} so far, into ${active.file}`;
  }
  if (process.platform !== 'linux') return 'Screen recording only works on Linux for now.';
  if (active) return 'I am already recording. Say "stop recording" first.';
  start(cmd.seconds).catch((err) => { active = null; log.error('record:', err.message); });
  return 'Starting the recording. The first time, GNOME asks which screen to share.';
}

// The newest video in ~/Videos/Wall-e, or null.
function newestRecording() {
  const dir = path.join(app.getPath('videos'), 'Wall-e');
  let best = null;
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!/\.mp4$/i.test(n)) continue;
      const f = path.join(dir, n);
      const t = fs.statSync(f).mtimeMs;
      if (!best || t > best.t) best = { f, t };
    }
  } catch { /* no folder yet */ }
  return best && best.f;
}

// For "what went wrong in my recording?": takes frames from the video with ffmpeg into the snips folder (purged with
// the snips) and returns { message } for the agent, or { error } to show Mark.
async function review(cmd, snipDir, notice) {
  const video = cmd.file ? cmd.file.replace(/^~(?=\/)/, os.homedir()) : newestRecording();
  if (!video) return { error: 'I have no recording yet. Say "record my screen" first, or "look at the video ~/path/to/file.mp4".' };
  if (active && !cmd.file) return { error: 'I am still recording. Say "stop recording" first.' };
  if (!fs.existsSync(video)) return { error: `I could not find ${video}` };
  let duration;
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { timeout: 15000 });
    duration = parseFloat(stdout);
  } catch (err) {
    return { error: `I could not read the video (${err.code === 'ENOENT' ? 'ffprobe is not installed' : 'not a video I can open'}).` };
  }
  const times = L.frameTimes(duration);
  if (!times.length) return { error: 'I could not tell how long the video is, so I could not take frames from it.' };
  fs.mkdirSync(snipDir, { recursive: true });
  const stamp = Date.now();
  const frames = [];
  for (const [i, at] of times.entries()) {
    const file = path.join(snipDir, `snip-rec-${stamp}-${i + 1}.png`);
    try {
      await run('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', video, '-frames:v', '1', '-vf', 'scale=min(1568\\,iw):-2', '-y', file], { timeout: 30000 });
      if (fs.existsSync(file)) frames.push({ at, file });
    } catch (err) { log.warn('record: frame failed at', at, err.message); }
  }
  if (!frames.length) return { error: 'I could not take any frames from the video.' };
  log.info(`record: ${frames.length} frames for review`);
  return { message: L.reviewPrompt(video, duration, frames, cmd.question, notice) };
}

module.exports = { handle, stop, review };
