'use strict';
// Runs src/listen.js with Electron, settings, speech and the chat stubbed. (1) A fake "python" prints listen.py lines:
// a command becomes a 'heard' event, "stop" while Wall-e talks cuts the voice off, Wall-e's own name is ignored, and a
// crash is reported. (2) With --live it runs the real listener and plays "Hey Wall-e, what windows are open?" through
// the speakers with Piper (needs the speech venv and /home/jed/screen-agent/voice). Run: node test/listen-sim/harness.js [--live]
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const assert = require('assert/strict');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'listen-sim-'));
const live = process.argv.includes('--live');
const events = [];
const saved = {};
let py = path.join(work, 'python');
let saying = '';
let stopped = 0;
let ended = 0;
let cancelled = false;
const spoken = [];
const taps = [];
const stubs = {
  './settings': { get: (k) => (k === 'listenPython' ? py : saved[k]), update: (p) => Object.assign(saved, p) },
  './speech': { speaking: () => saying, stop: () => { stopped++; saying = ''; }, speak: (l) => spoken.push(l), lastEnded: () => ended,
    lastStarted: () => 0,
    echoCancelled: () => cancelled },
  './echo-cancel': { on: () => cancelled, off() {}, SOURCE: 'walle_aec_source' },
  './windows': { showChat() {} },
  './log': { info() {}, warn() {} },
  './state': { state: { quitting: false }, emit: (e) => { taps.forEach((f) => f(e)); events.push(e); }, tap: (f) => taps.push(f) },
};
const load = Module._load;
Module._load = function (req, parent, ...rest) {
  if (parent && parent.filename.endsWith(path.join('src', 'listen.js')) && Object.hasOwn(stubs, req)) return stubs[req];
  return load.call(this, req, parent, ...rest);
};
const L = require('../../src/listen');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); return fn(); };

async function fake() {
  fs.writeFileSync(py, `#!/bin/sh
echo "Listening for the wake word. Ctrl+C to stop."
sleep 0.3; echo "COMMAND: open the calculator."
sleep 0.3; echo "COMMAND: stop"
sleep 0.3; echo "COMMAND: hi from Wall-e"
sleep 0.3; echo "boom" >&2; exit 3
`, { mode: 0o755 });
  assert.match(L.handle({ type: 'start' }), /Listening/);
  assert.equal(saved.listenWake, undefined); // the mic is never saved as on, so a launch never starts it
  assert.match(L.handle({ type: 'start' }), /already/);
  assert.match(L.handle({ type: 'status' }), /Yes/);
  assert.ok(await until(() => events.some((e) => e.type === 'heard'), 3000));
  assert.deepEqual(events.find((e) => e.type === 'heard'), { type: 'heard', text: 'open the calculator', lang: '' });
  saying = 'Morning, Mark!'; // Wall-e is talking when "stop" comes
  await until(() => stopped, 3000);
  assert.equal(stopped, 1);
  saying = 'This is Wall-e'; // its own name on the speakers: no command
  assert.ok(await until(() => events.some((e) => /stopped by itself: boom/.test(e.text || '')), 3000));
  assert.equal(events.filter((e) => e.type === 'heard').length, 1);
  assert.deepEqual(events.filter((e) => e.type === 'watching').map((e) => e.on), [true, false]);
  assert.match(L.handle({ type: 'status' }), /off/);
  py = path.join(work, 'missing');
  assert.match(L.handle({ type: 'start' }), /missing/);
  assert.match(L.handle({ type: 'stop' }), /not listening/);
  assert.equal(saved.listenWake, undefined);
  console.log('fake listener: ok');
}

// Talk-back: a voice message's answer is spoken once it is done; typed ones, Stop and "text only" stay quiet.
function talkBack() {
  const emit = stubs['./state'].emit;
  L.beginTurn(true);
  emit({ type: 'cli-start' });
  emit({ type: 'cli-data', text: '**Opened** the calculator. ' });
  emit({ type: 'cli-data', text: 'See https://example.com for more.' });
  emit({ type: 'cli-end', message: 'Agent finished.', ok: true });
  emit({ type: 'done' });
  assert.deepEqual(spoken, ['Opened the calculator. See the link for more.']);
  L.beginTurn(true);
  emit({ type: 'text', text: 'Your reminders: none.' }); // a quick answer from the app itself
  emit({ type: 'done' });
  assert.equal(spoken[1], 'Your reminders: none.');
  L.beginTurn(false); // typed
  emit({ type: 'text', text: 'typed answer' });
  emit({ type: 'done' });
  L.beginTurn(true);
  emit({ type: 'cli-data', text: 'half an answer' });
  L.cancelTurn(); // Stop pressed
  emit({ type: 'done' });
  assert.match(L.handle({ type: 'talk', on: false }), /chat only/);
  L.beginTurn(true);
  emit({ type: 'text', text: 'quiet answer' });
  emit({ type: 'done' });
  assert.equal(spoken.length, 2);
  assert.match(L.handle({ type: 'talk', on: true }), /out loud/);
  console.log('talk-back: ok');
}

// Continuous conversation: after "Hey Wall-e, ..." plain speech (no wake word) keeps going in as messages, each one
// starting the count again; speech that began before the request and anything after "stop listening" is not sent.
async function followUp() {
  events.length = 0;
  fs.writeFileSync(py, `#!/bin/sh
echo "COMMAND en: what is the weather"
sleep 0.2; echo "HEARD $(( $(date +%s%3N) - 5000 )): It is sunny today."
sleep 0.2; echo "HEARD $(date +%s%3N) tl: what about tomorrow?"
sleep 0.2; echo "HEARD $(date +%s%3N): and the day after"
sleep 0.2; echo "HEARD $(date +%s%3N): stop listening"
sleep 0.2; echo "HEARD $(date +%s%3N): pass the salt"
sleep 0.5
`, { mode: 0o755 });
  assert.match(L.start(), /Listening/);
  await wait(2000);
  L.stop();
  const heard = events.filter((e) => e.type === 'heard').map((e) => e.text);
  assert.deepEqual(heard, ['what is the weather', 'what about tomorrow', 'and the day after'], JSON.stringify(events));
  // the language listen.py heard rides along to the chat (old untagged lines have none)
  assert.deepEqual(events.filter((e) => e.type === 'heard').map((e) => e.lang), ['en', 'tl', '']);
  assert.ok(events.some((e) => /wait for "Hey Wall-e" again/.test(e.text || '')));
  console.log('conversation: ok');
}

// Barge-in: with echo cancel on, "VOICE <ms>" while Wall-e talks stops it, and that utterance is sent without the
// wake word; other plain speech is not. Without echo cancel a VOICE line does nothing.
async function bargeIn() {
  for (const aec of [false, true]) {
    events.length = 0;
    stopped = 0;
    cancelled = aec;
    saying = 'Here is a long answer about the weather.';
    fs.writeFileSync(py, `#!/bin/sh
echo "ARGS $*" >&2
echo "VOICE 1700000000500"
sleep 0.2; echo "HEARD 1700000000500: what time is it"
sleep 0.2; echo "HEARD 1700000009000: pass the salt"
sleep 0.5
`, { mode: 0o755 });
    assert.match(L.start(), /Listening/);
    await wait(1200);
    L.stop();
    assert.equal(stopped, aec ? 1 : 0, `aec=${aec}`);
    assert.deepEqual(events.filter((e) => e.type === 'heard'), aec ? [{ type: 'heard', text: 'what time is it', lang: '' }] : []);
  }
  cancelled = false;
  saying = '';
  console.log('barge-in: ok');
}

async function real() {
  py = path.join(os.homedir(), 'agent-workspace/tools/stt-venv/bin/python');
  saying = '';
  events.length = 0;
  const voice = '/home/jed/screen-agent/voice';
  const wav = path.join(work, 'a.wav');
  execFileSync(path.join(voice, 'venv/bin/python'), ['-m', 'piper', '-m', path.join(voice, 'en_US-ryan-high.onnx'), '-f', wav],
    { input: 'Hey Wall-e, what windows are open?', stdio: ['pipe', 'ignore', 'ignore'] });
  assert.match(L.start(), /Listening/);
  await wait(20000); // the model loads first
  const t0 = Date.now();
  execFileSync('pw-play', [wav]);
  const ok = await until(() => events.some((e) => e.type === 'heard'), 20000);
  L.stop();
  assert.ok(ok, 'nothing heard: ' + JSON.stringify(events));
  console.log('live listener heard:', events.find((e) => e.type === 'heard').text, `(${((Date.now() - t0) / 1000).toFixed(1)} s after the line started)`);
}

fake().then(talkBack).then(followUp).then(bargeIn).then(() => (live ? real() : null)).finally(() => fs.rmSync(work, { recursive: true, force: true }))
  .catch((e) => { console.error(e); process.exitCode = 1; });
