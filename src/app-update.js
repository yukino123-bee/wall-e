'use strict';
// Keeps apps Mark installed from GitHub releases (setting appUpdates, Concat by default) up to date. Once a day it
// looks at the newest release and tells him in the chat when it is new; "update concat" downloads it, checks its
// SHA256SUMS hash and swaps it in, keeping the old file as <file>.old. Only GitHub's public API is called, with no
// login, and nothing is installed that the release's own hash list does not vouch for.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app } = require('electron');
const L = require('./app-update-lib');
const log = require('./log');
const settings = require('./settings');
const { showChat } = require('./windows');
const { emit } = require('./state');

const TIMEOUT_MS = 20000;
const DOWNLOAD_MS = 30 * 60000;
const HEADERS = { 'User-Agent': 'Wall-e app update check', Accept: 'application/vnd.github+json' };
const stateFile = () => path.join(app.getPath('userData'), 'app-updates.json');
let timer = null;
const busy = new Set();

const list = () => L.apps(settings.get('appUpdates'));
function readState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch { return {}; } }
function writeState(s) { try { fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2)); } catch (err) { log.warn('app update: state not saved: ' + err.message); } }

async function get(url, ms = TIMEOUT_MS) {
  const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res;
}

function hashFile(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', () => resolve(null)).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

// Newest release of one app: { name, tag, asset, wantHash, localHash, missing }.
async function look(a) {
  const rel = await (await get(`https://api.github.com/repos/${a.repo}/releases/latest`)).json();
  const asset = L.pickAsset(rel.assets, a.asset);
  if (!asset) throw new Error(`the newest ${a.name} release has no single file ending in ${a.asset}`);
  const sums = rel.assets.find((x) => /^(?:SHA256SUMS|sha256sums)(?:\.txt)?$/.test(x.name));
  if (!sums) throw new Error(`the newest ${a.name} release has no SHA256SUMS file, so I cannot check its download`);
  const wantHash = L.sumFor(await (await get(sums.browser_download_url)).text(), asset.name);
  if (!wantHash) throw new Error(`SHA256SUMS of ${a.name} does not list ${asset.name}`);
  const localHash = fs.existsSync(a.file) ? await hashFile(a.file) : null;
  return { name: a.name, tag: rel.tag_name, asset, wantHash, localHash, missing: !localHash };
}

// Download to <file>.part while hashing, refuse on a wrong hash, then keep the old file as .old and swap.
async function install(a, info) {
  const part = a.file + '.part';
  const h = crypto.createHash('sha256');
  let bytes = 0;
  try {
    const res = await get(info.asset.browser_download_url, DOWNLOAD_MS);
    const body = Readable.fromWeb(res.body);
    body.on('data', (d) => { h.update(d); bytes += d.length; });
    await pipeline(body, fs.createWriteStream(part, { mode: 0o755 }));
    if (h.digest('hex') !== info.wantHash) throw new Error('the download did not match its published hash, so I did not install it');
    fs.chmodSync(part, 0o755);
    if (fs.existsSync(a.file)) fs.renameSync(a.file, a.file + '.old');
    fs.renameSync(part, a.file);
  } catch (err) {
    fs.rmSync(part, { force: true });
    throw err;
  }
  return bytes;
}

function say(text) { emit({ type: 'text', text }); showChat(); }

async function checkCmd(name) {
  const targets = list().filter((a) => !name || a.name === name);
  if (!targets.length) return say('No apps are set up for update checks (appUpdates in settings.json).');
  for (const a of targets) {
    try { say(L.status(await look(a))); } catch (err) { say(`I could not check ${a.name} for updates: ${err.message}.`); }
  }
}

async function updateCmd(name) {
  const a = list().find((x) => x.name === name);
  if (!a || busy.has(a.name)) return;
  busy.add(a.name);
  try {
    const info = await look(a);
    if (info.localHash === info.wantHash) return say(`${a.name} is already the newest release (${L.tagName(info.tag)}).`);
    say(`Downloading ${a.name} ${L.tagName(info.tag)} (${Math.round(info.asset.size / 1048576)} MB) ...`);
    const bytes = await install(a, info);
    const s = readState();
    s.seen = { ...s.seen, [a.name]: info.tag };
    writeState(s);
    log.info('app update: installed ' + a.name);
    say(L.updatedMessage(a.name, info.tag, a.file, bytes));
  } catch (err) {
    log.warn('app update: failed: ' + err.message);
    say(`I could not update ${a.name}: ${err.message}. Your current ${a.name} is unchanged.`);
  } finally {
    busy.delete(a.name);
  }
}

// Handles a parsed chat command; the answer comes later in the chat. Returns the immediate reply.
function handle(cmd) {
  if (cmd.type === 'update') {
    if (busy.has(cmd.name)) return `I am already updating ${cmd.name}.`;
    updateCmd(cmd.name);
    return `Looking for the newest ${cmd.name} release ...`;
  }
  checkCmd(cmd.name);
  return 'Checking GitHub for updates ...';
}

async function background() {
  const s = readState();
  if (Date.now() - (s.lastCheck || 0) < L.CHECK_EVERY_MS) return;
  s.lastCheck = Date.now();
  s.seen = s.seen || {};
  for (const a of list()) {
    try {
      const info = await look(a);
      if (L.shouldAnnounce(info, s.seen[a.name])) say(L.status(info));
      s.seen[a.name] = info.tag;
    } catch (err) { log.warn('app update: check failed: ' + err.message); }
  }
  writeState(s);
}

function start() {
  if (timer || !list().length) return;
  setTimeout(background, 5 * 60000).unref(); // after the app has settled
  timer = setInterval(background, 3600000);
  timer.unref();
}

function stop() { clearInterval(timer); timer = null; }

module.exports = { start, stop, handle, list, look, install };
