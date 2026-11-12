'use strict';
// Download alerts: Wall-e looks at the Downloads folder by itself and tells Mark when a long download has finished,
// stopped before the end (cancelled or failed), or stopped growing. Browsers write to a partial file first
// (Firefox "x.zip.part", Chrome "x.zip.crdownload") and rename it at the end; a program such as curl or wget writes the
// final name straight away. Pure functions here; the folder reading and the chat message are in downloads.js. No Electron.
const { humanSize } = require('./watch-file-lib');

const PARTIAL = /\.(?:part|crdownload|download|partial)$/i;
const UNNAMED = /^Unconfirmed \d+$/; // Chrome's partial name before it knows the file name
const OPTS = {
  quietMs: 10000, // a finished file must stay the same this long
  minMs: 20000, // only downloads that took at least this long are announced (quick ones Mark sees himself)
  stallMs: 180000, // a partial file that has not grown this long is reported once as stuck
  goneMs: 30000, // a partial file that vanished with no finished file after this long was cancelled or failed
};

const OFF = /^(?:please\s+)?(?:(?:turn|switch) off|stop|disable|mute|pause)\s+(?:the\s+|my\s+)?download\s+(?:alerts?|notifications?|watch(?:ing|er)?)\s*[.!]*$|^(?:please\s+)?stop\s+(?:watching|telling me about)\s+(?:my\s+|the\s+)?downloads\s*[.!]*$/i;
const ON = /^(?:please\s+)?(?:(?:turn|switch) on|start|enable|unmute|resume)\s+(?:the\s+|my\s+)?download\s+(?:alerts?|notifications?|watch(?:ing|er)?)\s*[.!]*$|^(?:please\s+)?(?:watch|keep an eye on)\s+(?:my\s+|the\s+)?downloads(?:\s+folder)?\s*[.!]*$|^(?:please\s+)?(?:tell me|let me know)\s+when\s+(?:my\s+)?downloads\s+(?:finish|are done)\s*[.!]*$/i;
const STATUS = /^(?:what(?:'s| is| am i)\s+downloading|is (?:anything|something) downloading|are my downloads (?:done|finished)|how are my downloads(?: doing| going)?|download (?:alerts?|status)|are you watching my downloads)\s*[?.!]*$/i;

// Returns { type: 'on' | 'off' | 'status' } for a download-alert chat message, or null for anything else.
function parseCommand(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 120) return null;
  if (OFF.test(s)) return { type: 'off' };
  if (ON.test(s)) return { type: 'on' };
  if (STATUS.test(s)) return { type: 'status' };
  return null;
}

function isPartial(name) {
  return PARTIAL.test(name);
}

// "x.zip.part" -> "x.zip"
function stem(name) {
  return name.replace(PARTIAL, '');
}

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function finishedMessage(name, size, tookMs) {
  return `Your download ${name} has finished (${humanSize(size)}, took ${duration(tookMs)}).`;
}

function label(name) {
  return UNNAMED.test(name) ? 'a Chrome download (not named yet)' : name;
}

function failedMessage(name) {
  return `A download stopped before it finished: ${label(name)}. It was cancelled or it failed, so check your browser.`;
}

function stuckMessage(name, size, stillMs) {
  return `Your download ${name} has not grown for ${duration(stillMs)} (${humanSize(size)} so far). It may be stuck or paused.`;
}

// prev is the state from the last scan (null the first time). entries are the regular files in the folder now, as
// { name, size, mtimeMs }. Returns { state, messages }. The first scan only learns what is there, so files that were
// already in the folder are never announced.
function scan(prev, entries, now, opts = {}) {
  const o = { ...OPTS, ...opts };
  const list = (entries || []).filter((e) => e && typeof e.name === 'string' && !e.name.startsWith('.'));
  const partials = {};
  const finals = {};
  const messages = [];
  if (!prev) {
    for (const e of list) {
      if (isPartial(e.name)) partials[e.name] = { size: e.size, firstSeen: now, changedAt: now, stuck: false };
      else finals[e.name] = { key: `${e.size}:${e.mtimeMs}`, size: e.size, firstSeen: now, changedAt: now, done: true };
    }
    return { state: { partials, finals, gone: [] }, messages };
  }

  // Partial files. A browser can rename one partial into another (Chrome: "Unconfirmed 1.crdownload" to
  // "x.zip.crdownload"), so a new partial takes over the start time of one that vanished in the same scan.
  const live = list.filter((e) => isPartial(e.name));
  const vanished = Object.keys(prev.partials)
    .filter((n) => !live.some((e) => e.name === n))
    .map((n) => ({ name: n, ...prev.partials[n] }))
    .sort((a, b) => a.firstSeen - b.firstSeen);
  for (const e of live) {
    const old = prev.partials[e.name];
    if (old) {
      const changed = old.size !== e.size;
      partials[e.name] = { size: e.size, firstSeen: old.firstSeen, changedAt: changed ? now : old.changedAt, stuck: changed ? false : old.stuck };
    } else {
      const heir = vanished.shift();
      partials[e.name] = { size: e.size, firstSeen: heir ? heir.firstSeen : now, changedAt: now, stuck: false };
    }
    const p = partials[e.name];
    if (!p.stuck && now - p.changedAt >= o.stallMs) {
      p.stuck = true;
      messages.push(stuckMessage(label(stem(e.name)), e.size, now - p.changedAt));
    }
  }
  const gone = prev.gone.concat(vanished.map((v) => ({ stem: stem(v.name), firstSeen: v.firstSeen, goneAt: now })));

  // Finished files: new or changed, not empty, no partial with the same name still going, and still for quietMs.
  const liveStems = new Set(live.map((e) => stem(e.name)));
  for (const e of list) {
    if (isPartial(e.name)) continue;
    const key = `${e.size}:${e.mtimeMs}`;
    const old = prev.finals[e.name];
    let f;
    if (!old) f = { key, size: e.size, firstSeen: now, changedAt: now, done: false };
    else if (old.key === key) f = { ...old };
    // A finished file written again (a new download over it) starts over now; a placeholder keeps its start.
    else f = { key, size: e.size, firstSeen: old.done ? now : old.firstSeen, changedAt: now, done: false };
    finals[e.name] = f;
    if (f.done || !e.size || liveStems.has(e.name) || now - f.changedAt < o.quietMs) continue;
    f.done = true;
    // The partial it came from: same name first, else a Chrome "Unconfirmed 123" one that vanished in the very check
    // this file first showed up in (a rename).
    let i = gone.findIndex((g) => g.stem === e.name);
    if (i < 0) i = gone.findIndex((g) => UNNAMED.test(g.stem) && g.goneAt === f.firstSeen);
    const from = i >= 0 ? gone.splice(i, 1)[0] : null;
    const took = f.changedAt - Math.min(f.firstSeen, from ? from.firstSeen : Infinity);
    if (took >= o.minMs) messages.push(finishedMessage(e.name, e.size, took));
  }

  // Partials that vanished and never turned into a finished file.
  const keep = [];
  for (const g of gone) {
    if (now - g.goneAt < o.goneMs) keep.push(g);
    else if (g.goneAt - g.firstSeen >= o.minMs) messages.push(failedMessage(g.stem));
  }
  return { state: { partials, finals, gone: keep }, messages };
}

// The reply to "what is downloading?".
function status(st, now, enabled, dir) {
  if (!enabled) return 'Download alerts are off. Say "turn on download alerts" to have them back.';
  const items = Object.entries((st && st.partials) || {});
  if (!items.length) return `Nothing is downloading in ${dir} right now. I will tell you here when a long download finishes, fails or gets stuck.`;
  const lines = items.map(([name, p]) => `${label(stem(name))}: ${humanSize(p.size)} so far, for ${duration(now - p.firstSeen)}${p.stuck ? ', not growing' : ''}`);
  return `Downloading in ${dir} now:\n${lines.join('\n')}`;
}

module.exports = { OPTS, parseCommand, isPartial, stem, duration, scan, status, finishedMessage, failedMessage, stuckMessage };
