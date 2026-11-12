'use strict';
// Runs src/app-update.js with Electron, settings and the chat stubbed. (1) A fake release served by a stubbed fetch is
// installed into a temp folder: a good hash swaps it in and keeps .old, a wrong hash leaves the file untouched.
// (2) With --live it also checks the real Concat release on GitHub against the installed file (read-only).
// Run: node test/app-update-sim/harness.js [--live]
const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'app-update-sim-'));
const said = [];
const live = process.argv.includes('--live');
const target = path.join(work, 'Fake.AppImage');
let apps = [{ name: 'Fake', repo: 'me/fake', file: target, asset: '-x86_64.AppImage' }];
const stubs = {
  electron: { app: { getPath: () => work } },
  './settings': { get: (k) => (k === 'appUpdates' ? apps : undefined) },
  './windows': { showChat() {} },
  './log': { info() {}, warn() {} },
  './state': { emit: (e) => said.push(e.text) },
};
const load = Module._load;
Module._load = function (req, parent, ...rest) {
  if (parent && parent.filename.endsWith(path.join('src', 'app-update.js')) && Object.hasOwn(stubs, req)) return stubs[req];
  return load.call(this, req, parent, ...rest);
};
const U = require('../../src/app-update');

const newBody = Buffer.from('new build '.repeat(1000));
let sumsHash = crypto.createHash('sha256').update(newBody).digest('hex');
const realFetch = globalThis.fetch;
const fake = async (url) => {
  if (url.includes('/repos/me/fake/releases/latest')) {
    return new Response(JSON.stringify({ tag_name: 'v1.1', assets: [
      { name: 'Fake-1.1-x86_64.AppImage', size: newBody.length, browser_download_url: 'https://x/app' },
      { name: 'SHA256SUMS', browser_download_url: 'https://x/sums' }] }));
  }
  if (url === 'https://x/sums') return new Response(`${sumsHash}  Fake-1.1-x86_64.AppImage\n`);
  if (url === 'https://x/app') return new Response(newBody);
  return realFetch(url);
};

(async () => {
  globalThis.fetch = fake;
  fs.writeFileSync(target, 'old build');
  let info = await U.look(apps[0]);
  assert.equal(info.tag, 'v1.1');
  assert.notEqual(info.localHash, info.wantHash);
  await U.install(apps[0], info);
  assert.deepEqual(fs.readFileSync(target), newBody);
  assert.equal(fs.readFileSync(target + '.old', 'utf8'), 'old build');
  assert.equal(fs.statSync(target).mode & 0o111, 0o111);
  info = await U.look(apps[0]);
  assert.equal(info.localHash, info.wantHash); // now up to date

  sumsHash = 'f'.repeat(64); // a tampered or broken download must not be installed
  fs.writeFileSync(target, 'keep me');
  await assert.rejects(U.install(apps[0], await U.look(apps[0])), /did not match/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep me');
  assert.equal(fs.existsSync(target + '.part'), false);

  U.handle({ type: 'update', name: 'Fake' }); // the chat path: refused again, file unchanged
  await new Promise((r) => setTimeout(r, 300));
  assert.match(said.at(-1), /could not update Fake.*unchanged/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep me');
  console.log('fake release: install, .old backup and hash refusal OK');

  if (live) {
    globalThis.fetch = realFetch;
    apps = [{ name: 'Concat', repo: 'jub0t/Concat', file: '~/.local/share/concat/Concat.AppImage', asset: '-x86_64.AppImage' }];
    const t = Date.now();
    U.handle({ type: 'check', name: 'Concat' });
    while (said.length < 2 || !/Concat/.test(said.at(-1))) await new Promise((r) => setTimeout(r, 200));
    console.log(`live (${Date.now() - t} ms):`, said.at(-1));
  }
  fs.rmSync(work, { recursive: true, force: true });
})().catch((err) => { console.error(err); process.exit(1); });
