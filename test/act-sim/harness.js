'use strict';
// Runs src/look.js with Electron, capture, pointer and operate's portal input stubbed, and drives src/look.sh like the
// agent would: screenshot, then a click that waits for Mark's card, then steps after the yes, then a stop.
// Nothing reaches the real screen. Run: node test/act-sim/harness.js
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const assert = require('assert/strict');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'act-sim-'));
const events = [];
const sent = [];
let ipcHandler = null;
const sender = {};
const fakeImg = { getSize: () => ({ width: 1000, height: 500 }), resize() { return this; }, toPNG: () => Buffer.from('png') };
const win = (b) => ({ isVisible: () => true, isDestroyed: () => false, isFocused: () => false, hide() {}, showInactive() {}, getBounds: () => b, webContents: sender });
const stubs = {
  electron: {
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 2000, height: 1000 } }) },
    ipcMain: { on: (ch, fn) => { if (ch === 'look:act-answer') ipcHandler = fn; } },
  },
  './cli': { WORKDIR: work },
  './capture': { captureDisplay: async () => fakeImg },
  './pointer': { show: async () => {} },
  './operate': { status: () => ({ running: false }), openInput: async () => ({ send: async (ops) => { sent.push(ops); }, kill() { sent.push('killed'); } }) },
  './windows': { showChat() {} },
  './settings': { get: () => true },
  './log': { info() {}, warn() {} },
  './state': { state: { chatWin: win({ x: 1800, y: 0, width: 200, height: 1000 }), toggleWin: null }, emit: (e) => events.push(e) },
};
const load = Module._load;
Module._load = function (req, parent, ...rest) {
  if (parent && parent.filename.endsWith(path.join('src', 'look.js')) && Object.hasOwn(stubs, req)) return stubs[req];
  if (req === 'electron') return stubs.electron;
  return load.call(this, req, parent, ...rest);
};
const look = require('../../src/look');
const script = path.join(__dirname, '../../src/look.sh');
const dir = path.join(work, 'look');
const run = (...a) => new Promise((r) => execFile('bash', [script, dir, ...a], (err, out, e) => r({ code: err ? err.code : 0, out: out.trim(), err: e.trim() })));
const click = '{"action":"click","x":400,"y":300,"target":"Play button"}';

(async () => {
  look.start();
  let r = await run(click);
  assert.match(r.err, /only while/, 'refused when no task runs');
  look.begin();
  r = await run(click);
  assert.match(r.err, /screenshot first/);
  r = await run();
  assert.equal(r.code, 0, r.err);
  r = await run('{"action":"click","x":950,"y":10,"target":"x"}');
  assert.match(r.err, /own chat panel/, 'the chat window at 1800-2000 is 900-1000 in the shot');
  const pending = run(click);
  while (!events.some((e) => e.type === 'act-ask')) await new Promise((s) => setTimeout(s, 50));
  assert.equal(sent.length, 0, 'nothing happens before Mark answers');
  const ask = events.find((e) => e.type === 'act-ask');
  ipcHandler({ sender: {} }, { id: ask.id, yes: true });
  assert.equal(sent.length, 0, 'an answer from another window is ignored');
  ipcHandler({ sender }, { id: ask.id, yes: true });
  r = await pending;
  assert.equal(r.out, 'done; take a screenshot to see the result');
  assert.deepEqual(sent[0][0], { op: 'move', fx: 0.4, fy: 0.6 });
  r = await run('{"action":"type","text":"hi"}');
  assert.equal(r.code, 0, 'no second card after the yes');
  assert.equal(events.filter((e) => e.type === 'act-ask').length, 1);
  look.stopAct();
  assert.equal(sent[sent.length - 1], 'killed');
  r = await run(click);
  assert.match(r.err, /stopped it/, 'after Stop the task gets no more steps');
  look.end();
  look.begin();
  r = await run(); // screenshot first in the new task
  assert.equal(r.code, 0, r.err);
  const p2 = run(click);
  while (!events.some((e) => e.type === 'act-ask' && e.id !== ask.id)) await new Promise((s) => setTimeout(s, 50));
  const ask2 = events.filter((e) => e.type === 'act-ask').pop();
  ipcHandler({ sender }, { id: ask2.id, yes: false });
  r = await p2;
  assert.match(r.err, /did not allow/);
  look.stop();
  fs.rmSync(work, { recursive: true });
  console.log('act-sim: all checks passed;', events.filter((e) => e.type === 'text').map((e) => e.text).join(' | '));
})().catch((err) => { console.error(err); process.exit(1); });
