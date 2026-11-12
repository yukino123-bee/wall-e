'use strict';
// A history of battery health, temperature and disk use, one sample an hour, so Wall-e can say when something gets
// worse over days ("how has my laptop been?") and warn by itself. Pure functions here; the file and the timer are in
// health-history.js. No Electron.

const HOUR = 3600000;
const DAY = 86400000;
const KEEP_DAYS = 45;
const RECENT_DAYS = 3; // "now" is the average of the last three days...
const BASE_FROM = 14; // ...compared with the week that ended seven days ago
const BASE_TO = 7;
const MIN_SAMPLES = 4;
const BATTERY_DROP = 3; // points of battery health lost
const TEMP_RISE = 8; // degrees C warmer on average
const DISK_RISE = 5; // points of disk use gained in a week
const REPEAT_DAYS = 3; // the same worry is said again only after this long

const WORDS = '(?:laptop|battery|computer|device|pc|disk|temperature|machine)';
const ASK = [
  /^(?:please\s+)?(?:show\s+(?:me\s+)?)?(?:my\s+|the\s+)?(?:health|battery|device|laptop|computer|temperature|disk)\s+history$/i,
  new RegExp(`^how\\s+(?:has|have)\\s+(?:my\\s+|the\\s+)?${WORDS}\\s+been(?:\\s+doing)?(?:\\s+lately|\\s+this\\s+week)?$`, 'i'),
  new RegExp(`^how\\s+is\\s+(?:my\\s+|the\\s+)?${WORDS}\\s+doing\\s+over\\s+time$`, 'i'),
  new RegExp(`^is\\s+(?:my\\s+|the\\s+)?${WORDS}\\s+getting\\s+worse$`, 'i'),
];

const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function valid(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((s) => s && typeof s.t === 'number' && Number.isFinite(s.t))
    .map((s) => ({ t: s.t, health: numOrNull(s.health), temp: numOrNull(s.temp), disk: numOrNull(s.disk) }));
}

// d: the shape health.collect() gives ({ battery, temp, disk }). Returns a new list.
function record(history, d, now, keepDays = KEEP_DAYS) {
  const list = valid(history).filter((s) => s.t > now - keepDays * DAY);
  const last = list[list.length - 1];
  if (last && now - last.t < HOUR - 60000) return list;
  const s = {
    t: now,
    health: numOrNull(d && d.battery && d.battery.health),
    temp: numOrNull(d && d.temp),
    disk: numOrNull(d && d.disk && d.disk.usedPercent),
  };
  if (s.health === null && s.temp === null && s.disk === null) return list;
  list.push(s);
  return list;
}

function values(list, key) {
  return list.map((s) => s[key]).filter((v) => v !== null);
}

function median(v) {
  const a = v.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const dayOf = (t) => new Date(t).toDateString();
const enough = (v, list) => v.length >= MIN_SAMPLES && new Set(list.map((s) => dayOf(s.t))).size >= 2;

// What has got worse: [{ kind: 'battery' | 'temp' | 'disk', text }]. Empty when steady or too new to tell.
function trends(history, now) {
  const list = valid(history);
  const recent = list.filter((s) => s.t > now - RECENT_DAYS * DAY && s.t <= now);
  const base = list.filter((s) => s.t > now - BASE_FROM * DAY && s.t <= now - BASE_TO * DAY);
  const out = [];

  const hb = values(base, 'health');
  const hr = values(recent, 'health');
  if (enough(hb, base) && hr.length >= MIN_SAMPLES) {
    const was = Math.round(median(hb));
    const is = Math.round(median(hr));
    if (was - is >= BATTERY_DROP) {
      out.push({ kind: 'battery', text: `battery health went from ${was}% to ${is}% of new in about a week, which is faster wear than usual` });
    }
  }

  const tb = values(base, 'temp');
  const tr = values(recent, 'temp');
  if (enough(tb, base) && tr.length >= MIN_SAMPLES) {
    const was = Math.round(mean(tb));
    const is = Math.round(mean(tr));
    if (is - was >= TEMP_RISE) {
      out.push({ kind: 'temp', text: `the laptop has averaged ${is}°C over the last ${RECENT_DAYS} days, up from ${was}°C the week before (a blocked fan or a busy program?)` });
    }
  }

  const withDisk = list.filter((s) => s.disk !== null && s.t <= now);
  const lastDisk = withDisk[withDisk.length - 1];
  const weekAgo = withDisk.filter((s) => s.t <= now - BASE_TO * DAY).pop();
  if (lastDisk && weekAgo && now - lastDisk.t < DAY && enough(values(base, 'disk'), base)) {
    const rise = lastDisk.disk - weekAgo.disk;
    const days = (lastDisk.t - weekAgo.t) / DAY;
    if (rise >= DISK_RISE && days > 0 && lastDisk.disk < 100) {
      const perDay = rise / days;
      const left = Math.max(1, Math.round((100 - lastDisk.disk) / perDay));
      out.push({ kind: 'disk', text: `the disk went from ${weekAgo.disk}% to ${lastDisk.disk}% full in a week; at this rate it is full in about ${left} days` });
    }
  }
  return out;
}

// said: { kind: time it was last said }. Returns the new messages and the updated record.
function alerts(history, said, now) {
  const next = { ...(said && typeof said === 'object' ? said : {}) };
  const messages = [];
  for (const t of trends(history, now)) {
    if (typeof next[t.kind] === 'number' && now - next[t.kind] < REPEAT_DAYS * DAY) continue;
    next[t.kind] = now;
    messages.push(`Heads-up, Mark: ${t.text}.`);
  }
  return { messages, said: next };
}

function parseCommand(text) {
  const s = String(text || '').trim().replace(/\s*[?.!]+$/, '');
  return ASK.some((re) => re.test(s));
}

function dayLabel(t, now) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const ago = Math.round((today - d) / DAY);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
}

// The last seven days, one line each, then what is getting worse.
function listing(history, now) {
  const list = valid(history).filter((s) => s.t <= now);
  if (!list.length) return 'I have no history yet. I note the battery, temperature and disk once an hour, so ask again in a day or two.';
  const days = new Map();
  for (const s of list) {
    const k = dayOf(s.t);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(s);
  }
  const lines = [...days.values()].slice(-7).reverse().map((day) => {
    const parts = [];
    const h = values(day, 'health');
    const t = values(day, 'temp');
    const d = values(day, 'disk');
    if (h.length) parts.push(`battery ${h[h.length - 1]}% of new`);
    if (t.length) parts.push(`${Math.round(mean(t))}°C on average (max ${Math.max(...t)}°C)`);
    if (d.length) parts.push(`disk ${d[d.length - 1]}%`);
    return `• ${dayLabel(day[0].t, now)}: ${parts.join(', ')}`;
  });
  const worse = trends(list, now);
  const spanDays = (now - list[0].t) / DAY;
  const verdict = worse.length ? `Getting worse:\n${worse.map((w) => `- ${w.text[0].toUpperCase()}${w.text.slice(1)}.`).join('\n')}`
    : spanDays < BASE_TO + 1 ? `So far it looks steady, but I need about ${BASE_TO + 1} days of history to spot a trend.`
      : 'Everything has been steady. I will tell you if something starts getting worse.';
  return `Your laptop over the last days:\n${lines.join('\n')}\n\n${verdict}`;
}

module.exports = { record, valid, trends, alerts, parseCommand, listing, KEEP_DAYS };
