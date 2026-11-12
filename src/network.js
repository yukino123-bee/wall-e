'use strict';
// Network failover (Linux, NetworkManager). Watches the internet; when it is gone or too slow, switches to another
// network Mark has already saved and that is in range, keeps it only if it is better, and says so in the chat.
// It never joins unknown or open networks and never reads passwords: it only runs `nmcli connection up` on saved ones.
const { net } = require('electron');
const { execFile } = require('child_process');
const N = require('./net-lib');
const log = require('./log');
const P = require('./platform');
const settings = require('./settings');
const { showChat } = require('./windows');
const { emit } = require('./state');

const PING_URL = 'https://www.gstatic.com/generate_204';
const UP_TIMEOUT_MS = 40 * 1000;
const COOLDOWN_MS = 5 * 60 * 1000; // after an attempt, leave it alone for a while so it never flaps between networks
const MAX_TRIES = 3;

let timer = null;
let samples = [];
let busy = false;
let cooldownUntil = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nmcli(args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile('nmcli', args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
  });
}

async function ping() {
  const t = Date.now();
  try {
    const res = await net.fetch(PING_URL, { method: 'HEAD', signal: AbortSignal.timeout(4000), cache: 'no-store' });
    return { ok: res.status < 500, ms: Date.now() - t };
  } catch { return { ok: false, ms: 0 }; }
}

// Median of a few quick checks, so one slow reply does not decide.
async function measure(times = 3) {
  const got = [];
  for (let i = 0; i < times; i++) got.push(await ping());
  const ok = got.filter((g) => g.ok);
  return { online: ok.length >= 2, ms: N.median(ok.map((g) => g.ms)) };
}

async function snapshot() {
  const [saved, devices, wifi, active] = await Promise.all([
    nmcli(['-t', '-f', 'NAME,TYPE,DEVICE', 'connection', 'show']),
    nmcli(['-t', '-f', 'DEVICE,TYPE,STATE', 'device']),
    nmcli(['-t', '-f', 'IN-USE,SSID,SIGNAL', 'device', 'wifi', 'list']),
    nmcli(['-t', '-f', 'NAME,TYPE,DEVICE', 'connection', 'show', '--active']),
  ]);
  if (saved === null || devices === null || wifi === null) return null;
  const connections = N.parseConnections(saved);
  const ssids = {};
  for (const c of connections.filter((x) => x.type === 'wifi')) {
    const out = await nmcli(['-g', '802-11-wireless.ssid', 'connection', 'show', 'id', c.name]);
    if (out) ssids[c.name] = out.trim();
  }
  const activeNames = N.parseConnections(active || '').map((c) => c.name);
  return { connections, ssids, wifi: N.parseWifiList(wifi), devices: N.parseDevices(devices), activeNames };
}

function say(text, show) {
  log.info('network: ' + text);
  emit({ type: 'text', text });
  if (show) showChat();
}

async function failover(verdict, baselineMs) {
  const why = verdict === 'gone' ? 'The internet connection is gone' : 'The internet connection is very slow';
  try { await nmcli(['device', 'wifi', 'rescan'], 8000); } catch { /* best effort */ }
  const snap = await snapshot();
  if (!snap) { log.warn('network: could not read NetworkManager, giving up for now'); return; }
  const list = N.pickCandidates({ saved: snap.connections, ssids: snap.ssids, wifi: snap.wifi, devices: snap.devices, activeNames: snap.activeNames });
  if (!list.length) { say(`${why}, and there is no other saved network in range to switch to.`, false); return; }

  const previous = snap.activeNames.find((n) => snap.connections.some((c) => c.name === n)) || '';
  for (const cand of list.slice(0, MAX_TRIES)) {
    log.info(`network: ${verdict}; trying "${cand.name}"`);
    if ((await nmcli(['connection', 'up', 'id', cand.name], UP_TIMEOUT_MS)) === null) continue;
    await sleep(4000); // let the new connection settle
    const m = await measure();
    if (m.online && (verdict === 'gone' || m.ms < baselineMs * 0.7)) {
      say(`${why}, so I switched to "${cand.name}" (${m.ms} ms). I will stay on it.`, true);
      return;
    }
  }
  if (previous) await nmcli(['connection', 'up', 'id', previous], UP_TIMEOUT_MS);
  say(`${why}. I tried ${Math.min(list.length, MAX_TRIES)} other saved network${list.length > 1 ? 's' : ''} but none was better${previous ? `, so I went back to "${previous}"` : ''}.`, false);
}

async function tick() {
  if (busy || Date.now() < cooldownUntil) return;
  samples.push(await ping());
  const need = Math.max(2, Number(settings.get('netFailChecks')) || 3);
  samples = samples.slice(-need);
  const slowMs = Number(settings.get('netSlowMs')) || 1500;
  const verdict = N.judge(samples, need, slowMs);
  if (verdict === 'ok') return;
  busy = true;
  try {
    await failover(verdict, N.median(samples.filter((s) => s.ok).map((s) => s.ms)));
  } catch (err) {
    log.error('network: failover failed:', err.message);
  } finally {
    busy = false;
    samples = [];
    cooldownUntil = Date.now() + COOLDOWN_MS;
  }
}

function start() {
  if (!settings.get('netFailover')) return;
  if (!P.IS_LINUX || !P.commandExists('nmcli')) { log.info('network: failover needs Linux with NetworkManager (nmcli); not started'); return; }
  const every = Math.max(5, Number(settings.get('netCheckSeconds')) || 15) * 1000;
  timer = setInterval(tick, every);
  timer.unref();
  log.info('network: failover watching');
}

function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { start, stop };
