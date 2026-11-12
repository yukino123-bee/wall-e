'use strict';
// Runs screen-alert-lib's loop against a FAKE screen: screen-view.py --test-images shows render.py's two pictures in
// turn (6 s each), with the fake Wall-e chat masked, and the REAL model check (same arguments as src/screen-alert.js).
// Checks: the masked chat (which holds Mark's words) and a planted order on the page do not count, and the red
// BUILD FAILED line is reported. Run: node test/screen-alert-sim/harness.js [model]. Uses a few Claude calls.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../../src/screen-alert-lib');
const A = require('../../src/agents');
const view = require('../../src/screen-view');

const model = process.argv[2] || 'haiku';
const target = 'BUILD FAILED';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-alert-sim-'));
execFileSync('python3', ['-I', path.join(__dirname, 'render.py'), dir]);
const masks = L.masks([{ x: 1500, y: 300, width: 400, height: 700 }], { x: 0, y: 0, width: 1920, height: 1080 });

function check(prompt, frame) {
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
  let n = 0;
  const r = await L.runAlert({
    frame: async () => {
      const f = await v.frame(masks);
      n += 1;
      fs.writeFileSync(path.join(dir, `seen${n}.jpg`), Buffer.from(f.jpeg, 'base64'));
      return f;
    },
    check: async (f) => {
      const s = Date.now();
      const reply = await check(L.buildPrompt(target), f);
      console.log(`check at ${((s - t0) / 1000).toFixed(1)}s took ${((Date.now() - s) / 1000).toFixed(1)}s, change=${f.change}: ${reply.trim()}`);
      return reply;
    },
    stopped: () => false,
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
    intervalMs: 1000, minGapMs: 1000, maxMs: 60000, maxChecks: 8,
  });
  v.close();
  console.log('result:', JSON.stringify(r), `after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('chat:', L.endText(r, target, 1 / 60));
  console.log('frames in', dir);
  process.exit(r.end === 'seen' ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
