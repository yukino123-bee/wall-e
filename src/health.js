'use strict';
// Reads the device's state (battery, CPU, memory, disk, temperature) and words it for the startup check. No Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');

const POWER_DIR = '/sys/class/power_supply';
const THERMAL_DIR = '/sys/class/thermal';

function num(file) {
  try {
    const n = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

function text(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

// Linux only; returns null when there is no battery (a desktop) or it cannot be read.
function battery(dir = POWER_DIR) {
  let names;
  try { names = fs.readdirSync(dir).filter((n) => /^BAT/i.test(n)); } catch { return null; }
  if (!names.length) return null;
  const b = path.join(dir, names[0]);
  const full = num(path.join(b, 'energy_full')) ?? num(path.join(b, 'charge_full'));
  const design = num(path.join(b, 'energy_full_design')) ?? num(path.join(b, 'charge_full_design'));
  return {
    percent: num(path.join(b, 'capacity')),
    status: text(path.join(b, 'status')).toLowerCase() || 'unknown',
    health: full && design ? Math.min(100, Math.round((full / design) * 100)) : null,
    cycles: num(path.join(b, 'cycle_count')),
  };
}

// Hottest sensor in degrees C, or null.
function temperature(dir = THERMAL_DIR) {
  let names;
  try { names = fs.readdirSync(dir).filter((n) => /^thermal_zone/.test(n)); } catch { return null; }
  const temps = names.map((n) => num(path.join(dir, n, 'temp'))).filter((t) => t !== null).map((t) => t / 1000)
    .filter((t) => t > 0 && t < 150);
  return temps.length ? Math.round(Math.max(...temps)) : null;
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

// How busy the CPU was over a short sample, in percent.
async function cpuBusy(ms = 600) {
  const a = cpuTimes();
  await new Promise((r) => setTimeout(r, ms));
  const b = cpuTimes();
  const total = b.total - a.total;
  return total > 0 ? Math.round((1 - (b.idle - a.idle) / total) * 100) : 0;
}

function disk(dir = os.homedir()) {
  try {
    const s = fs.statfsSync(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { freeGb: Math.round(free / 1e9), usedPercent: total ? Math.round((1 - free / total) * 100) : null };
  } catch { return null; }
}

function memory() {
  const total = os.totalmem();
  return { usedPercent: Math.round((1 - os.freemem() / total) * 100) };
}

async function collect() {
  return {
    battery: battery(),
    temp: temperature(),
    disk: disk(),
    memory: memory(),
    cpu: { percent: await cpuBusy(), cores: os.cpus().length, load: Math.round(os.loadavg()[0] * 10) / 10 },
    uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
  };
}

function greeting(now) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

// Anything worth a warning, in plain words.
function warnings(d) {
  const w = [];
  if (!d.online) w.push('there is no internet connection');
  const b = d.battery;
  if (b) {
    if (b.percent !== null && b.percent < 20 && b.status !== 'charging') w.push(`the battery is low at ${b.percent} percent`);
    if (b.health !== null && b.health < 80) w.push(`the battery has worn down to ${b.health} percent of its original capacity`);
  }
  if (d.disk && d.disk.usedPercent >= 90) w.push(`the disk is ${d.disk.usedPercent} percent full`);
  if (d.memory.usedPercent >= 90) w.push(`memory is ${d.memory.usedPercent} percent used`);
  if (d.temp !== null && d.temp >= 85) w.push(`the device is hot at ${d.temp} degrees`);
  if (d.cpu.percent >= 90) w.push(`the CPU is ${d.cpu.percent} percent busy`);
  return w;
}

function clock(now) {
  return now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

// d: collect() plus { online, pingMs }. Returns the plain text (kept as context for the agent) and a casual
// spoken version that sounds like a person, not a readout. `pick` chooses between wordings (tests pass their own).
function report(d, now = new Date(), pick = pickRandom) {
  const hi = `${greeting(now)}, Mark.`;
  const w = warnings(d);
  const b = d.battery;
  const net = d.online ? `online${d.pingMs ? ` (${d.pingMs} ms)` : ''}` : 'offline';
  const batt = !b ? 'no battery (plugged in)'
    : `${b.percent ?? '?'}%, ${b.status}${b.health !== null ? `, health ${b.health}% of new` : ''}${b.cycles ? `, ${b.cycles} charge cycles` : ''}`;
  const dev = [`memory ${d.memory.usedPercent}% used`,
    d.disk ? `disk ${d.disk.usedPercent}% full (${d.disk.freeGb} GB free)` : null,
    d.temp !== null ? `${d.temp}°C` : null, `up ${d.uptimeHours} h`].filter(Boolean).join(', ');
  const day = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const lines = [
    `${hi} Startup check:`,
    `Internet: ${net}`,
    `Battery: ${batt}`,
    `Device health: ${w.length ? 'needs attention' : 'good'} – ${dev}`,
    `CPU: ${d.cpu.percent}% busy, ${d.cpu.cores} cores, load ${d.cpu.load}`,
    `Time: ${day}, ${clock(now)}`,
  ];
  if (w.length) lines.push(`Warning: ${w.join('; ')}.`);
  lines.push('', 'What is our plan for today’s session?');

  const h = now.getHours();
  const hello = h < 5 ? ['Hey Mark, still up?', 'Hey Mark, burning the midnight oil?']
    : h < 12 ? ['Morning, Mark!', 'Hey Mark, good morning!']
      : h < 18 ? ['Hey Mark, good afternoon!', 'Afternoon, Mark!'] : ['Evening, Mark!', 'Hey Mark, good evening!'];
  const say = [pick(hello)];
  say.push(w.length ? pick(['I had a quick look around and a couple of things need your eye.', 'Quick look around done, and something needs your attention.'])
    : pick(['I had a quick look around and everything looks good.', 'All systems are looking good on my end.', 'Checked everything over, and we are in good shape.']));
  const bits = [];
  bits.push(d.online ? pick(['The internet is up.', 'We are online.']) : 'Heads up, we are offline.');
  if (b && b.percent !== null) {
    bits.push(b.status === 'charging' ? `Battery is at ${b.percent} percent and charging.`
      : `You are on battery, with ${b.percent} percent left.`);
  }
  bits.push(d.cpu.percent < 30 ? pick(['The CPU is barely breaking a sweat.', 'The CPU is taking it easy.']) : `The CPU is at ${d.cpu.percent} percent.`);
  say.push(...bits);
  if (w.length) say.push(`Heads up, ${w.join(', and ')}.`);
  say.push(`It is ${clock(now)}.`);
  say.push(pick(['So, what are we getting into today?', 'What is the plan for today?', 'What are we working on today?']));
  return { text: lines.join('\n'), spoken: say.join(' '), warnings: w };
}

// How worried to be about a reading: 'ok' | 'warn' | 'bad'.
function level(value, warnAt, badAt) {
  return value >= badAt ? 'bad' : value >= warnAt ? 'warn' : 'ok';
}

// The same data shaped for the drawn card in the panel (renderer/health.js). Every number comes with a level,
// so the card never has to guess what is a problem.
function visual(d, now = new Date()) {
  const w = warnings(d);
  const b = d.battery;
  let battery = null;
  if (b && b.percent !== null) {
    const low = b.status === 'charging' ? 'ok' : b.percent < 20 ? 'bad' : b.percent < 30 ? 'warn' : 'ok';
    battery = {
      percent: b.percent, charging: b.status === 'charging', status: b.status, level: low, cycles: b.cycles,
      health: b.health, healthLevel: b.health === null ? 'ok' : b.health < 60 ? 'bad' : b.health < 80 ? 'warn' : 'ok',
    };
  }
  const tiles = {
    internet: { online: d.online, pingMs: d.pingMs, level: d.online ? 'ok' : 'bad' },
    battery,
    cpu: { percent: d.cpu.percent, cores: d.cpu.cores, load: d.cpu.load, level: level(d.cpu.percent, 70, 90) },
    memory: { percent: d.memory.usedPercent, level: level(d.memory.usedPercent, 80, 90) },
    disk: d.disk && { percent: d.disk.usedPercent, freeGb: d.disk.freeGb, level: level(d.disk.usedPercent, 80, 90) },
    temp: d.temp === null ? null : { celsius: d.temp, level: level(d.temp, 75, 85) },
  };
  const levels = Object.values(tiles).filter(Boolean).flatMap((t) => [t.level, t.healthLevel]).filter(Boolean);
  const worst = levels.includes('bad') ? 'bad' : levels.includes('warn') || w.length ? 'warn' : 'ok';
  return {
    greeting: greeting(now), verdict: worst, warnings: w, tiles, uptimeHours: d.uptimeHours,
    clock: clock(now), date: now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }),
  };
}

// Decides whether the background watcher should speak. `last` is the level it last warned at (null = quiet).
// Warns at 90% and again at 95%; goes quiet only once the disk drops under 85%, so it never nags or flaps.
function diskAlert(last, d) {
  const p = d && d.usedPercent;
  if (p == null) return { level: last, message: null };
  const now = p >= 95 ? 95 : p >= 90 ? 90 : null;
  if (now && (!last || now > last)) {
    return { level: now, message: `Heads up: the disk is ${p} percent full (${d.freeGb} GB free). Want me to look for big files you can clear? I will not delete anything without asking.` };
  }
  return { level: p < 85 ? null : last, message: null };
}

module.exports = { diskAlert, battery, temperature, disk, memory, collect, report, visual, warnings, greeting };
