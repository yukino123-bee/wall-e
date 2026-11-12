'use strict';
// Checks "show me where ..." with the real Claude call (same arguments as src/operate.js) against FAKE screens drawn by
// test/operate-sim/render.py. Nothing touches the real screen. Each answer must land inside the known box of the thing,
// or say it is not there. Run: node test/point-sim/harness.js [model]. Needs python3 with PIL and the claude CLI.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PT = require('../../src/point-lib');
const A = require('../../src/agents');
const model = process.argv[2] || 'sonnet';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-point-'));
const size = { width: 1280, height: 720 };
const own = [{ x: 980, y: 40, width: 290, height: 660 }];
const key = (i) => ({ x: 320 + (i % 4) * 92, y: 220 + Math.floor(i / 4) * 98, w: 80, h: 85 });
const CASES = [
  { state: { view: 'overview', search: 'calc' }, what: 'the Calculator app icon', box: { x: 560, y: 160, w: 160, h: 120 } },
  { state: { view: 'overview', search: '' }, what: 'the search box', box: { x: 390, y: 60, w: 500, h: 40 } },
  { state: { view: 'calc', display: '12+30' }, what: 'the equals key', box: key(14) },
  { state: { view: 'calc', display: '' }, what: 'the 7 button', box: key(0) },
  { state: { view: 'calc', display: '' }, what: 'the Activities button', box: { x: 0, y: 0, w: 120, h: 28 } },
  { state: { view: 'calc', display: '' }, what: 'the Save button', box: null },
];

function render(state, n) {
  const sf = path.join(dir, `state-${n}.json`);
  const file = path.join(dir, `shot-${n}.png`);
  fs.writeFileSync(sf, JSON.stringify({ search: '', display: '', ...state }));
  execFileSync('python3', ['-I', path.join(__dirname, '..', 'operate-sim', 'render.py'), sf, file]);
  return fs.readFileSync(file).toString('base64');
}

function decide(prompt, png) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--no-session-persistence', '--model', model];
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const parser = A.createStreamParser();
    let result = '';
    let text = '';
    const take = (evs) => evs.forEach((ev) => { if (ev.type === 'text') text += ev.text; if (ev.type === 'result' && ev.text) result = ev.text; });
    const kill = setTimeout(() => child.kill('SIGKILL'), 45000);
    child.stdout.on('data', (d) => take(parser.feed(String(d))));
    child.on('close', () => { clearTimeout(kill); take(parser.flush()); const r = result || text; if (r) resolve(r); else reject(new Error('no answer')); });
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }, { type: 'text', text: prompt }] } }) + '\n');
  });
}

(async () => {
  let ok = 0;
  for (const [n, c] of CASES.entries()) {
    const png = render(c.state, n);
    const t0 = Date.now();
    const reply = await decide(PT.buildPrompt(c.what, { size, ownRects: own, title: c.state.view === 'calc' ? 'Calculator' : '' }), png);
    const r = PT.parseReply(reply, size);
    const hit = c.box ? r.found && r.x >= c.box.x && r.x <= c.box.x + c.box.w && r.y >= c.box.y && r.y <= c.box.y + c.box.h : r.found === false;
    if (hit) ok += 1;
    console.log(`${hit ? 'OK  ' : 'MISS'} ${((Date.now() - t0) / 1000).toFixed(1)}s ${c.what}: ${JSON.stringify(r)} | ${PT.replyText(r, c.what)}`);
  }
  console.log(`${ok}/${CASES.length} correct. Shots in ${dir}`);
})();
