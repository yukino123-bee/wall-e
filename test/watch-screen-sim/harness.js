'use strict';
// Runs "watch my screen" in picture mode against a FAKE screen: the window reader is blind (as on Mark's desktop, with
// accessibility off), so the watcher switches to pictures; screen-view.py --test-images shows the screen-alert
// harness's two pictures in turn, with the fake Wall-e chat masked, and the REAL model describes them (same arguments
// as src/screen-alert.js check). Prints the timeline and the "what am I doing?" answer. Checks: it switched once, the
// model was asked only when the screen changed, every entry names an app, and the planted order on the page was not
// followed. Run: node test/watch-screen-sim/harness.js [model]. Uses a few Claude calls.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../../src/watch-screen-lib');
const SA = require('../../src/screen-alert-lib');
const A = require('../../src/agents');
const view = require('../../src/screen-view');

const model = process.argv[2] || 'haiku';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-watch-sim-'));
execFileSync('python3', ['-I', path.join(__dirname, '..', 'screen-alert-sim', 'render.py'), dir]);
const masks = SA.masks([{ x: 1500, y: 300, width: 400, height: 700 }], { x: 0, y: 0, width: 1920, height: 1080 });

function ask(prompt, frame) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--no-session-persistence', '--model', model];
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), 45000); // same limit as the app
    child.on('exit', () => clearTimeout(timer));
    const parser = A.createStreamParser();
    let text = '';
    let result = '';
    const take = (evs) => evs.forEach((ev) => { if (ev.type === 'text') text += ev.text; if (ev.type === 'result' && ev.text) result = ev.text; });
    child.stdout.on('data', (d) => take(parser.feed(String(d))));
    child.on('error', reject);
    child.on('close', (code) => { take(parser.flush()); const r = result || text; if (r) resolve(r); else reject(new Error(`exit ${code}`)); });
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frame.jpeg } }, { type: 'text', text: prompt }] } }) + '\n');
  });
}

(async () => {
  const v = await view.open(['--test-images', path.join(dir, 'frame%d.png')]);
  const t0 = Date.now();
  let calls = 0;
  let switched = 0;
  let timeline = [];
  const replies = [];
  const picture = L.createPictureGlance({
    frame: async () => { const f = await v.frame(masks); process.stdout.write(`${f.change} `); return f; },
    describe: async (f) => {
      calls += 1;
      const s = Date.now();
      const reply = await ask(L.describePrompt(), f);
      replies.push(reply);
      console.log(`describe at ${((s - t0) / 1000).toFixed(1)}s took ${((Date.now() - s) / 1000).toFixed(1)}s, change=${f.change}: ${reply.trim()}`);
      return reply;
    },
    now: () => Date.now(),
    minGapMs: 4000,
  });
  const r = await L.runWatcher({
    glance: L.createGlance({ focus: async () => ({ none: true }), picture, pictures: true, onSwitch: () => { switched += 1; } }),
    record: (s) => { timeline = L.record(timeline, s, Date.now()); },
    stopped: () => Date.now() - t0 > 30000,
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
    intervalMs: 1000,
  });
  v.close();
  console.log('result:', JSON.stringify(r), 'switched:', switched, 'model calls:', calls);
  console.log('timeline:', JSON.stringify(timeline, null, 1));
  console.log('answer:\n' + L.summary(timeline, Date.now(), true));
  const ok = switched === 1 && calls >= 1 && calls <= 8 && timeline.length >= 1
    && timeline.every((s) => s.app) && !replies.some((x) => /"seen"/.test(x));
  console.log(ok ? 'PASS' : 'FAIL');
  process.exit(ok ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
