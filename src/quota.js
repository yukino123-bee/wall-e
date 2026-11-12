'use strict';
// Reads Claude's session logs (all projects on this machine) and reports the session and weekly usage.
// Only the new bytes of each log are read on each check, so a live refresh stays cheap.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Q = require('./quota-lib');
const log = require('./log');

const ROOT = path.join(os.homedir(), '.claude', 'projects');
const KEEP_MS = 8 * 86400000; // a week plus a day of margin; older logs are skipped

const offsets = new Map(); // log file -> bytes already read
const counted = new Set(); // message ids already counted (a message is written to the log more than once)
let records = []; // [{ t, tokens }]

// Reads the lines added to `file` since the last check; a half-written last line waits for the next check.
function readNew(file, size) {
  const from = offsets.get(file) || 0;
  if (size <= from) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(10);
    if (end < 0) return;
    offsets.set(file, from + end + 1);
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      const r = Q.parseLine(line);
      if (!r || (r.id && counted.has(r.id))) continue;
      if (r.id) counted.add(r.id);
      records.push({ t: r.t, tokens: r.tokens });
    }
  } finally {
    fs.closeSync(fd);
  }
}

function refresh(now) {
  for (const dir of fs.readdirSync(ROOT)) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(ROOT, dir, name);
      const st = fs.statSync(file);
      if (st.mtimeMs >= now - KEEP_MS) readNew(file, st.size);
    }
  }
  records = records.filter((r) => r.t >= now - KEEP_MS);
}

// { session: { pct, resetsAt }, week: { pct, resetsAt } }, or null when the logs could not be read.
function summary() {
  const now = Date.now();
  try {
    refresh(now);
    return Q.summarize(records, now);
  } catch (err) {
    log.error('quota: could not read the session logs:', err.message);
    return null;
  }
}

module.exports = { summary };
