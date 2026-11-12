'use strict';
// "run in the background: npm test" runs a command Mark typed and tells him in the chat whether it passed or failed,
// with the last lines of output when it failed. Pure functions here; the processes and the chat message are in
// jobs.js. No Electron.

const MAX_TAIL = 4000; // characters of output kept per job
const TAIL_LINES = 12; // lines shown when a job fails
const MAX_MS = 6 * 3600000; // a job is stopped after this long
const MAX_JOBS = 5; // jobs running at once
const MAX_COMMAND = 500; // characters of a command
const SITE = require('./site-lib');

// "... and tell me when localhost:3000 is up" at the end of a run: wait for that address too.
const AND_WAIT = /^(.*?)\s*[,;]?\s+(?:and\s+(?:then\s+)?)?((?:please\s+)?(?:tell|let|notify|ping|warn|alert)\s+me\s+(?:know\s+)?(?:when|once|as\s+soon\s+as)\s+.+)$/is;

const RUN = /^(?:please\s+)?run(?:\s+(?:this|it))?\s+in(?:\s+the)?\s+background(?:\s+in\s+(.+?))?\s*:\s*(.*)$/is;
const LIST = /^(?:(?:show|list)(?:\s+my)?\s+)?(?:background jobs|my jobs|(?:what(?:'s| is) running|what jobs are running)(?:\s+in the background)?)\??$/i;
const STOP = /^(?:stop|cancel|kill)\s+(?:(?:background\s+)?job\s+(\d+)|(?:all\s+)?(?:the\s+)?background jobs|all jobs)\.?$/i;

// Returns { type: 'run', command, dir } / { type: 'help' } / { type: 'list' } / { type: 'stop', id } or null.
// A run needs the words "in the background" and a colon, so "run the tests" still goes to the agent.
function parseCommand(text) {
  const t = String(text || '').trim();
  const run = RUN.exec(t);
  if (run) {
    const command = run[2].trim().slice(0, MAX_COMMAND);
    if (!command) return { type: 'help' };
    const dir = run[1] ? run[1].trim().replace(/^["']|["']$/g, '') : null;
    const split = AND_WAIT.exec(command);
    const site = split && split[1] ? SITE.parseCommand(split[2]) : null;
    if (site && site.type === 'wait') return { type: 'run', command: split[1].trim(), dir, wait: { url: site.url, label: site.label } };
    return { type: 'run', command, dir };
  }
  if (LIST.test(t)) return { type: 'list' };
  const stop = STOP.exec(t);
  if (stop) return { type: 'stop', id: stop[1] ? Number(stop[1]) : null };
  return null;
}

function appendTail(buf, chunk, max = MAX_TAIL) {
  const all = buf + String(chunk);
  return all.length > max ? all.slice(all.length - max) : all;
}

function stripAnsi(s) {
  return String(s).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n');
}

// The last n non-empty lines, trimmed.
function tailLines(buf, n = TAIL_LINES) {
  return stripAnsi(buf).split('\n').map((l) => l.trim()).filter(Boolean).slice(-n).join('\n');
}

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

// job: { id, command, code, signal, ms, tail, stopped, timedOut }
function finishedMessage(job) {
  const took = duration(job.ms);
  if (job.stopped) return `Job ${job.id} was stopped: ${job.command} (${took}).`;
  if (job.code === 0) return `Job ${job.id} passed: ${job.command} (${took}).`;
  const why = job.timedOut ? 'was stopped because it ran longer than 6 hours'
    : job.code === null ? `ended by ${job.signal || 'a signal'}` : `failed with exit code ${job.code}`;
  const tail = tailLines(job.tail || '');
  return `Job ${job.id} ${why}: ${job.command} (${took}).` + (tail ? `\nLast lines:\n${tail}` : '');
}

function confirm(job) {
  return `Started job ${job.id} in ${job.dir}: ${job.command}\nI will tell you here when it passes or fails. Say "background jobs" to see it, or "stop job ${job.id}".`;
}

function listing(jobs, now) {
  if (!jobs.length) return 'No background jobs are running.';
  const lines = jobs.map((j) => `${j.id}. ${j.command} (in ${j.dir}, ${duration(now - j.startedAt)} so far)`);
  return `Running in the background:\n${lines.join('\n')}\nSay "stop job ${jobs[0].id}" to stop it.`;
}

const HELP = 'Tell me the command after a colon, for example "run in the background: npm test", or "run in the background in ~/project: make".';

module.exports = {
  MAX_TAIL, MAX_MS, MAX_JOBS, HELP, parseCommand, appendTail, tailLines, duration, finishedMessage, confirm, listing,
};
