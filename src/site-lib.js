'use strict';
// "tell me when localhost:3000 is up" and "tell me if example.com goes down": watch a web address and say in the chat
// when it starts answering, goes down or comes back. "tell me when example.com/results changes" reads the page's
// text every few minutes and says what is new on it. Pure functions here; the checks and the chat message are in
// site.js. No Electron.

const WAIT_EVERY_MS = 5000; // "when ... is up": check this often
const WAIT_MAX_MS = 2 * 3600000; // and give up after this long
const WATCH_EVERY_MS = 60000; // "if ... goes down": check this often, for as long as the app runs
const DOWN_AFTER = 2; // this many failed checks in a row count as down (one slow answer is not an outage)
const MAX_SITES = 10;
const CHANGE_EVERY_MS = 5 * 60000; // "when ... changes": read the page this often (polite to the site)
const NOISY_AFTER = 3; // changed on this many checks in a row: a clock or ads, not news, so stop
const MIN_TEXT = 40; // less text than this: the page is drawn by a script, so its text cannot be compared

// Common endings, so "example.com" is a site but "out.mp4" stays a file for the file watcher.
const TLDS = new Set(('com org net io dev app ai co me info biz xyz site online tech cloud edu gov mil int us uk ca au ' +
  'de fr nl ph jp sg eu ly gg tv page').split(' '));

const ASK = '(?:please\\s+)?(?:tell\\s+me|let\\s+me\\s+know|notify\\s+me|ping\\s+me|warn\\s+me|alert\\s+me)';
const UP = '(?:is|comes|gets|goes)\\s+(?:back\\s+)?(?:up|online|running|ready|live|reachable|responding)|(?:starts|has\\s+started)(?:\\s+(?:up|answering|responding))?|answers|responds';
const WAIT = new RegExp(`^${ASK}\\s+(?:when|once|as\\s+soon\\s+as)\\s+(.+?)\\s+(${UP})\\s*[.!]*$`, 'i');
const DOWN_WORDS = '(?:goes|is|gets|went)\\s+(?:down|offline|unreachable)|stops\\s+(?:working|answering|responding)|(?:crashes|fails|breaks)';
const WATCH = [
  new RegExp(`^${ASK}\\s+(?:if|when|whenever)\\s+(.+?)\\s+(?:${DOWN_WORDS})\\s*[.!]*$`, 'i'),
  /^(?:please\s+)?(?:watch|monitor|keep\s+an\s+eye\s+on)\s+(.+?)\s*[.!]*$/i,
];
const CHANGE = [
  new RegExp(`^${ASK}\\s+(?:when|if|whenever|once|as\\s+soon\\s+as)\\s+(.+?)\\s+(?:changes|is\\s+updated|gets\\s+updated|updates|has\\s+(?:changed|been\\s+updated)|has\\s+something\\s+new)\\s*[.!]*$`, 'i'),
  new RegExp(`^${ASK}\\s+(?:when|if|whenever|once|as\\s+soon\\s+as)\\s+something\\s+(?:changes|is\\s+new)\\s+on\\s+(.+?)\\s*[.!]*$`, 'i'),
  /^(?:please\s+)?(?:watch|monitor|keep\s+an\s+eye\s+on)\s+(.+?)\s+for\s+(?:changes|updates|news)\s*[.!]*$/i,
];
const STOP_ALL = /^(?:please\s+)?(?:stop|cancel|end)\s+(?:watching|monitoring)\s+(?:all\s+)?(?:the\s+|my\s+)?(?:sites|websites|servers|addresses|urls)\s*[.!]*$/i;
const STOP_ONE = /^(?:please\s+)?(?:stop|cancel|end)\s+(?:watching|monitoring)\s+(.+?)\s*[.!]*$/i;
const LIST = /^(?:(?:what|which)\s+(?:sites|websites|servers|addresses)\s+are\s+you\s+(?:watching|monitoring)|(?:watched|monitored)\s+(?:sites|websites|servers)|site\s+status|are\s+my\s+sites\s+up)\s*[?.!]*$/i;

// Turns what Mark typed into a web address, or null if it does not look like one (so other commands keep their words).
// Returns { url, label }.
function parseTarget(raw) {
  let t = String(raw || '').trim().replace(/^["'<(]+|["'>),.!?]+$/g, '');
  t = t.replace(/^(?:the\s+|my\s+)?(?:(?:web)?site|server|page|address|url|app)(?:\s+(?:at|on))?\s+/i, '');
  const port = /^(?:port\s+|:)(\d{2,5})$/i.exec(t);
  if (port) t = `localhost:${port[1]}`;
  if (!t || /\s/.test(t)) return null;
  let url;
  if (/^https?:\/\//i.test(t)) {
    url = t;
  } else {
    const m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*|\[::1\])(:\d{1,5})?(\/\S*)?$/i.exec(t);
    if (!m) return null;
    const host = m[1].toLowerCase();
    const local = host === 'localhost' || host === '[::1]' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
    const dot = host.lastIndexOf('.');
    const known = dot > 0 && TLDS.has(host.slice(dot + 1));
    if (!local && !known && !(m[2] && dot > 0)) return null;
    url = `${local ? 'http' : 'https'}://${t}`;
  }
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.port && (Number(u.port) < 1 || Number(u.port) > 65535)) return null;
    const label = (u.host + (u.pathname === '/' ? '' : u.pathname)).replace(/^www\./, '');
    return { url: u.href, label };
  } catch {
    return null;
  }
}

// Returns { type: 'wait' | 'watch', url, label }, { type: 'stop', label }, { type: 'stopAll' }, { type: 'list' } or
// null. Anything whose target is not a web address returns null, so "watch my screen" and "tell me when out.mp4 is
// ready" are left to their own commands.
function parseCommand(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 300) return null;
  if (LIST.test(s)) return { type: 'list' };
  if (STOP_ALL.test(s)) return { type: 'stopAll' };
  const stop = STOP_ONE.exec(s);
  if (stop) {
    const t = parseTarget(stop[1]);
    return t ? { type: 'stop', label: t.label } : null;
  }
  for (const re of CHANGE) {
    const m = re.exec(s);
    const t = m && parseTarget(m[1]);
    if (t) return { type: 'change', ...t };
  }
  const w = WAIT.exec(s);
  if (w) {
    // "tell me when design.ai is ready" is a file; only "ready" with a clear address (http, a port, localhost) is a site.
    const clear = /^https?:\/\/|:\d|localhost|^port\s|\bport\s+\d/i.test(w[1]);
    if (/ready\s*[.!]*$/i.test(w[2]) && !clear) return null;
    const t = parseTarget(w[1]);
    return t ? { type: 'wait', ...t } : null;
  }
  for (const re of WATCH) {
    const m = re.exec(s);
    if (!m) continue;
    const t = parseTarget(m[1]);
    if (t) return { type: 'watch', ...t };
  }
  return null;
}

// result is { ok, status } from one check (ok false with error text when it did not answer). A site is up when it
// answers with any status below 500; a redirect or a login page still means the server is there.
function isUp(result) {
  return !!(result && result.ok && result.status < 500);
}

// prev is { up, fails } from the last checks (up null before the first answer). Returns the new state and the event:
// 'up' (first answer, or back after being down), 'down' (DOWN_AFTER failures in a row after being up or unknown), or
// null when nothing changed.
function judge(prev, result) {
  const p = prev || { up: null, fails: 0 };
  if (isUp(result)) return { state: { up: true, fails: 0 }, event: p.up === true ? null : 'up' };
  const fails = p.fails + 1;
  if (fails >= DOWN_AFTER && p.up !== false) return { state: { up: false, fails }, event: 'down' };
  return { state: { up: p.up, fails }, event: null };
}

// The words a person sees on a page, one line per block (scripts, styles and tags dropped), so a new session token
// or a changed class name is not a change.
function pageText(html) {
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:p|div|li|tr|h[1-6]|br|section|article|header|footer|table|ul|ol|main|aside|nav|td|th|dt|dd)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== '#') return ent[e.toLowerCase()] ?? m;
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    })
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// prev is { lines, streak } from the last read (null before the first). lines is the page's text now, or null when it
// could not be read (an outage is not a change). Returns the new state and the event: 'empty' (first read has no
// text), 'changed' with added/removed lines, 'noisy' (changed NOISY_AFTER times in a row), or null.
function judgeChange(prev, lines) {
  if (!lines) return { state: prev, event: null };
  if (!prev) {
    return { state: { lines, streak: 0 }, event: lines.join(' ').length < MIN_TEXT ? 'empty' : null };
  }
  const was = new Set(prev.lines);
  const now = new Set(lines);
  const added = lines.filter((l) => !was.has(l));
  const removed = prev.lines.filter((l) => !now.has(l));
  if (!added.length && !removed.length) return { state: { lines, streak: 0 }, event: null };
  const streak = prev.streak + 1;
  return { state: { lines, streak }, event: streak >= NOISY_AFTER ? 'noisy' : 'changed', added, removed };
}

function why(result) {
  if (!result) return 'no answer';
  if (result.ok) return `it answered with error ${result.status}`;
  return result.error || 'no answer';
}

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function confirmWait(label) {
  return `I will tell you here as soon as ${label} answers. I check every ${WAIT_EVERY_MS / 1000} seconds for up to 2 hours.`;
}

function confirmWatch(label) {
  return `Watching ${label}. I check it every minute and tell you here if it goes down and when it is back. ` +
    `Say "stop watching ${label}" to end it.`;
}

function upMessage(label, waitedMs) {
  if (waitedMs < WAIT_EVERY_MS) return `${label} is already up, Mark.`;
  return `${label} is up, Mark (answered after ${duration(waitedMs)}).`;
}

function downMessage(label, result) {
  return `Heads-up, Mark: ${label} is down (${why(result)}). I will tell you when it is back.`;
}

function backMessage(label, downMs) {
  return `${label} is back up, Mark (it was down for about ${duration(downMs)}).`;
}

function giveUpMessage(label, result) {
  return `I stopped waiting for ${label} after 2 hours: it never answered (${why(result)}).`;
}

function confirmChange(label) {
  return `I will read ${label} every ${CHANGE_EVERY_MS / 60000} minutes and tell you here what is new when it changes. ` +
    `Say "stop watching ${label}" to end it.`;
}

const clip = (l) => (l.length > 140 ? `${l.slice(0, 139)}…` : l);

function changeMessage(label, added, removed) {
  if (!added.length) return `Heads-up, Mark: ${label} changed. ${removed.length} line${removed.length === 1 ? ' was' : 's were'} taken off the page.`;
  const shown = added.slice(0, 5).map((l) => `• ${clip(l)}`);
  const more = added.length > 5 ? `\n…and ${added.length - 5} more new line${added.length - 5 === 1 ? '' : 's'}.` : '';
  return `Heads-up, Mark: ${label} changed. New on the page:\n${shown.join('\n')}${more}`;
}

function emptyMessage(label) {
  return `I cannot watch ${label} for changes: without a browser the page has almost no text (it is drawn by a ` +
    'script). I stopped. A page with plain text, like a news or results page, works.';
}

function noisyMessage(label) {
  return `${label} changed on every one of my last ${NOISY_AFTER} looks (probably a clock, ads or a counter), so I ` +
    'stopped watching it for changes rather than keep pinging you.';
}

// sites is [{ label, mode, up, since }].
function listing(sites, now) {
  if (!sites.length) return 'I am not watching any sites. Try "tell me if example.com goes down" or "tell me when localhost:3000 is up".';
  const lines = sites.map((s) => {
    const state = s.up === true ? 'up' : s.up === false ? 'down' : 'no answer yet';
    if (s.mode === 'change') return `• ${s.label}: watching for changes (for ${duration(now - s.since)})`;
    const what = s.mode === 'wait' ? 'waiting for it to come up' : 'watching for outages';
    return `• ${s.label}: ${state}, ${what} (for ${duration(now - s.since)})`;
  });
  return `Sites I am watching:\n${lines.join('\n')}`;
}

module.exports = {
  WAIT_EVERY_MS, WAIT_MAX_MS, WATCH_EVERY_MS, DOWN_AFTER, MAX_SITES, CHANGE_EVERY_MS, NOISY_AFTER,
  parseTarget, parseCommand, isUp, judge, pageText, judgeChange, why, duration,
  confirmWait, confirmWatch, confirmChange, changeMessage, emptyMessage, noisyMessage, upMessage, downMessage, backMessage, giveUpMessage, listing,
};
