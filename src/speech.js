'use strict';
// Says a line out loud. Uses the Piper neural voice in ./voice when it is installed, else the system voice.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const log = require('./log');
const P = require('./platform');
const voiceLib = require('./voice-lib');
const echoCancel = require('./echo-cancel');

const VOICE_DIR = path.join(__dirname, '..', 'voice');
const MODEL = path.join(VOICE_DIR, 'en_US-ryan-high.onnx');
const PYTHON = path.join(VOICE_DIR, 'venv', P.IS_WIN ? 'Scripts/python.exe' : 'bin/python');
const PLAYERS = [['pw-play', []], ['paplay', []], ['aplay', ['-q']], ['ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet']]];
const SYSTEM = [['spd-say', ['-w']], ['espeak-ng', []], ['espeak', []]];

const have = (cmd) => P.commandExists(cmd);
const running = new Set(); // speech processes, so "stop talking" can end them
let saying = ''; // the last line said, and when it ended, so the mic can tell Wall-e's own voice from Mark's
let endedAt = 0;
let startedAt = 0;
let cancelled = false; // the line plays through the echo-cancel sink, so the mic does not hear it

// The voice Mark set from the chat ("speak slower", "longer pauses"), from settings.json.
function current() {
  const settings = require('./settings');
  return voiceLib.valid({ lengthScale: settings.get('speechLengthScale'), silence: settings.get('speechSentenceSilence') });
}

function track(child) {
  running.add(child);
  const done = () => { running.delete(child); endedAt = Date.now(); };
  child.on('close', done);
  child.on('error', done);
  return child;
}

// Ends whatever is being said right now. Returns true if something was cut off.
function stop() {
  const had = running.size > 0;
  for (const c of running) { try { c.kill(); } catch { /* already gone */ } }
  running.clear();
  endedAt = Date.now();
  return had;
}

function systemVoice(line, voice) {
  const found = SYSTEM.find(([cmd]) => have(cmd));
  if (!found) { log.info('speech: no voice found (run the setup in README, or install speech-dispatcher)'); return; }
  const args = [...found[1], ...voiceLib.systemArgs(found[0], voice), line];
  cancelled = false;
  track(execFile(found[0], args, { windowsHide: true }, (err) => { if (err && !err.killed) log.warn('speech: system voice failed:', err.message); }));
}

function play(file, done) {
  const found = PLAYERS.find(([cmd]) => have(cmd));
  if (!found) { done(new Error('no audio player found')); return; }
  const sink = echoCancel.active() ? { 'pw-play': ['--target', echoCancel.SINK], paplay: [`--device=${echoCancel.SINK}`] }[found[0]] : null;
  cancelled = Boolean(sink);
  track(execFile(found[0], [...found[1], ...(sink || []), file], { windowsHide: true }, done));
}

function piperReady() {
  return fs.existsSync(PYTHON) && fs.existsSync(MODEL) && fs.existsSync(MODEL + '.json');
}

// Speaks `line`; never throws. Falls back to the system voice if Piper fails.
// length-scale above 1 slows the speech down; sentence-silence is the pause after each sentence (seconds). Both come
// from settings (speechLengthScale, speechSentenceSilence) and can be changed from the chat.
function speak(line) {
  saying = String(line);
  startedAt = Date.now();
  const voice = current();
  if (!piperReady()) { systemVoice(line, voice); return; }
  const wav = path.join(os.tmpdir(), `wall-e-speech-${process.pid}-${Date.now()}.wav`);
  const fail = (why) => { log.warn('speech: Piper failed, using the system voice:', why); fs.rmSync(wav, { force: true }); systemVoice(line, voice); };
  const child = track(spawn(PYTHON, ['-m', 'piper', '-m', MODEL, '-f', wav, '--length-scale', String(voice.lengthScale),
    '--sentence-silence', String(voice.silence)], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }));
  let err = '';
  child.stderr.on('data', (d) => { err = (err + d).slice(-300); });
  child.stdin.on('error', () => { /* exited early */ });
  child.stdin.end(line);
  child.on('error', (e) => fail(e.message));
  child.on('close', (code, signal) => {
    if (signal) { fs.rmSync(wav, { force: true }); return; } // stopped on purpose
    if (code !== 0 || !fs.existsSync(wav)) { fail(err.trim() || `exit ${code}`); return; }
    play(wav, (e) => { if (e && !e.killed) log.warn('speech: playback failed:', e.message); fs.rmSync(wav, { force: true }); });
  });
}

// The line being said now ('' when quiet), or also one that ended less than `withinMs` ago.
const speaking = (withinMs = 0) => (running.size || Date.now() - endedAt < withinMs ? saying : '');

// When the last line stopped (epoch ms), so the mic knows when an answer has finished on the speakers.
const lastEnded = () => endedAt;
const lastStarted = () => startedAt;

// True when the line being said is taken out of the mic by echo cancel, so Mark talking over it can be heard.
const echoCancelled = () => cancelled;

module.exports = { speak, play, stop, current, piperReady, speaking, lastStarted, lastEnded, echoCancelled };
