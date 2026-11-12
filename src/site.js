'use strict';
// Watches web addresses for "tell me when localhost:3000 is up" and "tell me if example.com goes down", and says so
// in the chat panel. Each check is one plain GET (no cookies, no login, redirects not followed, body not read).
// "tell me when <page> changes" reads the page itself (up to 2 MB, up to 3 redirects, still no cookies) every few
// minutes and compares its text. Watches are kept in memory, so they end on a restart.
const http = require('http');
const https = require('https');
const L = require('./site-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { state, emit } = require('./state');

const TICK_MS = 5000;
const TIMEOUT_MS = 10000;
const sites = new Map(); // label -> { url, label, mode, since, nextAt, state, downSince, busy }
let timer = null;

// One check: resolves { ok: true, status } when the server answered, or { ok: false, error } when it did not.
function check(url, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let req;
    try {
      const lib = url.startsWith('https:') ? https : http;
      req = lib.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Wall-e site check' } }, (res) => {
        finish({ ok: true, status: res.statusCode || 0 });
        res.destroy();
      });
    } catch (err) {
      finish({ ok: false, error: err.message });
      return;
    }
    req.on('timeout', () => { finish({ ok: false, error: `no answer in ${timeoutMs / 1000} s` }); req.destroy(); });
    req.on('error', (err) => finish({ ok: false, error: plainError(err) }));
  });
}

const MAX_BYTES = 2 * 1024 * 1024;

// Reads a page for the change watch: resolves its text lines (site-lib pageText), or null when it could not be read.
function read(url, hops = 3) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let req;
    try {
      const lib = url.startsWith('https:') ? https : http;
      req = lib.get(url, { timeout: TIMEOUT_MS, headers: { 'User-Agent': 'Mozilla/5.0 (Wall-e page watch)', Accept: 'text/html,text/plain,*/*' } }, (res) => {
        const code = res.statusCode || 0;
        if (code >= 300 && code < 400 && res.headers.location && hops > 0) {
          res.destroy();
          let next;
          try { next = new URL(res.headers.location, url).href; } catch { finish(null); return; }
          if (!/^https?:/.test(next)) { finish(null); return; }
          read(next, hops - 1).then(finish);
          return;
        }
        if (code >= 400) { res.destroy(); finish(null); return; }
        const parts = [];
        let size = 0;
        res.on('data', (d) => {
          size += d.length;
          if (size > MAX_BYTES) { res.destroy(); finish(L.pageText(Buffer.concat(parts).toString('utf8'))); return; }
          parts.push(d);
        });
        res.on('end', () => finish(L.pageText(Buffer.concat(parts).toString('utf8'))));
        res.on('error', () => finish(null));
      });
    } catch {
      finish(null);
      return;
    }
    req.on('timeout', () => { finish(null); req.destroy(); });
    req.on('error', () => finish(null));
  });
}

function plainError(err) {
  const code = err && err.code;
  if (code === 'ECONNREFUSED') return 'nothing is listening there';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the name could not be found';
  if (code === 'ECONNRESET') return 'the connection was cut';
  if (code && /CERT|SSL|TLS/.test(code)) return 'its certificate is not valid';
  return (err && err.message) || 'no answer';
}

function say(text) {
  emit({ type: 'text', text });
  showChat();
}

async function readOne(s) {
  s.busy = true;
  const lines = await read(s.url);
  s.busy = false;
  if (!sites.has(s.label) || state.quitting) return;
  const r = L.judgeChange(s.state, lines);
  s.state = r.state;
  if (r.event === 'changed') {
    say(L.changeMessage(s.label, r.added, r.removed));
    log.info('site: page changed,', r.added.length, 'new lines');
  } else if (r.event === 'empty' || r.event === 'noisy') {
    sites.delete(s.label);
    say(r.event === 'empty' ? L.emptyMessage(s.label) : L.noisyMessage(s.label));
    log.info('site: stopped the change watch,', r.event);
  }
  if (!sites.size) stop();
}

async function checkOne(s, now) {
  s.busy = true;
  const result = await check(s.url);
  s.busy = false;
  if (!sites.has(s.label) || state.quitting) return;
  const r = L.judge(s.state, result);
  s.state = r.state;
  if (s.mode === 'wait') {
    if (r.event === 'up') {
      sites.delete(s.label);
      say(L.upMessage(s.label, Date.now() - s.since));
      log.info('site: came up');
    } else if (now - s.since >= L.WAIT_MAX_MS) {
      sites.delete(s.label);
      say(L.giveUpMessage(s.label, result));
      log.info('site: gave up waiting');
    }
  } else if (r.event === 'down') {
    s.downSince = Date.now();
    say(L.downMessage(s.label, result));
    log.info('site: down');
  } else if (r.event === 'up' && s.downSince) {
    say(L.backMessage(s.label, Date.now() - s.downSince));
    s.downSince = 0;
    log.info('site: back up');
  }
  if (!sites.size) stop();
}

function tick() {
  if (state.quitting) return stop();
  const now = Date.now();
  for (const s of sites.values()) {
    if (s.busy || now < s.nextAt) continue;
    s.nextAt = now + (s.mode === 'wait' ? L.WAIT_EVERY_MS : s.mode === 'change' ? L.CHANGE_EVERY_MS : L.WATCH_EVERY_MS);
    if (s.mode === 'change') readOne(s);
    else checkOne(s, now);
  }
}

// Handles a parsed chat command and returns the reply text.
function handle(cmd) {
  if (cmd.type === 'list') {
    return L.listing([...sites.values()].map((s) => ({ label: s.label, mode: s.mode, up: s.state ? s.state.up : null, since: s.since })), Date.now());
  }
  if (cmd.type === 'stopAll') {
    const n = sites.size;
    sites.clear();
    stop();
    return n ? `Stopped watching ${n} site${n === 1 ? '' : 's'}.` : 'I was not watching any sites.';
  }
  if (cmd.type === 'stop') {
    if (!sites.delete(cmd.label)) return `I was not watching ${cmd.label}.`;
    if (!sites.size) stop();
    return `Stopped watching ${cmd.label}.`;
  }
  if (!sites.has(cmd.label) && sites.size >= L.MAX_SITES) {
    return `I am already watching ${L.MAX_SITES} sites. Say "stop watching <site>" first.`;
  }
  sites.set(cmd.label, { url: cmd.url, label: cmd.label, mode: cmd.type, since: Date.now(), nextAt: 0, state: null, downSince: 0, busy: false });
  if (!timer) timer = setInterval(tick, TICK_MS);
  setImmediate(tick); // first check straight away
  log.info('site: watching a site,', cmd.type);
  if (cmd.type === 'change') return L.confirmChange(cmd.label);
  return cmd.type === 'wait' ? L.confirmWait(cmd.label) : L.confirmWatch(cmd.label);
}

// Drops a "when ... is up" wait (not a "goes down" watch). Returns true if one was dropped.
function cancelWait(label) {
  const s = sites.get(label);
  if (!s || s.mode !== 'wait') return false;
  sites.delete(label);
  if (!sites.size) stop();
  return true;
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { check, read, handle, cancelWait, stop };
