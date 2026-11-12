'use strict';
// Runs the commands Mark gives with "run in the background: npm test" and tells him in the chat panel whether each one
// passed or failed. Only Mark's own chat message starts a job. Jobs run at low priority in their own process group,
// keep only the last few KB of output in memory, and are stopped after 6 hours or when the app closes.
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const L = require('./jobs-lib');
const site = require('./site');
const { resolvePath } = require('./watch-file-lib');
const log = require('./log');
const { showChat } = require('./windows');
const { emit } = require('./state');

const jobs = new Map(); // id -> { id, command, dir, startedAt, child, tail, stopped, timedOut, timer }
let nextId = 1;

function say(text) {
  emit({ type: 'text', text });
  showChat();
}

function killGroup(job, signal) {
  try {
    process.kill(-job.child.pid, signal);
  } catch {
    try { job.child.kill(signal); } catch { /* already gone */ }
  }
}

// Returns { ok: true, job } or { ok: false, reason }.
function start(command, rawDir, wait) {
  if (jobs.size >= L.MAX_JOBS) return { ok: false, reason: `${L.MAX_JOBS} jobs are already running. Stop one first ("background jobs" lists them).` };
  const dir = rawDir ? resolvePath(rawDir, os.homedir()) : os.homedir();
  let isDir = false;
  try { isDir = fs.statSync(dir).isDirectory(); } catch { /* missing */ }
  if (!isDir) return { ok: false, reason: `I could not find the folder ${dir}.` };

  const id = nextId++;
  const child = spawn('nice', ['-n', '10', 'bash', '-lc', command], {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const job = { id, command, dir, startedAt: Date.now(), child, tail: '', stopped: false, timedOut: false, wait };
  const add = (chunk) => { job.tail = L.appendTail(job.tail, chunk); };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  job.timer = setTimeout(() => { job.timedOut = true; killGroup(job, 'SIGTERM'); }, L.MAX_MS);
  let finished = false;
  const finish = (code, signal) => {
    if (finished) return;
    finished = true;
    clearTimeout(job.timer);
    jobs.delete(id);
    log.info(`jobs: job ${id} ended code=${code} signal=${signal || ''}`);
    // A server that ended will not come up, so stop waiting for its address.
    if (job.wait && site.cancelWait(job.wait.label)) log.info(`jobs: job ${id} ended, stopped waiting for its site`);
    say(L.finishedMessage({ ...job, code, signal, ms: Date.now() - job.startedAt }));
  };
  child.on('error', (err) => { add(err.message); finish(127, null); });
  child.on('close', finish);
  jobs.set(id, job);
  log.info(`jobs: job ${id} started`);
  return { ok: true, job };
}

function list() {
  return [...jobs.values()];
}

// Stops one job (id) or all (id null). Returns how many were asked to stop.
function stopJobs(id) {
  const targets = id == null ? list() : list().filter((j) => j.id === id);
  for (const j of targets) {
    j.stopped = true;
    killGroup(j, 'SIGTERM');
  }
  return targets.length;
}

// Called when the app closes: no message, just end every job.
function stop() {
  for (const j of jobs.values()) {
    clearTimeout(j.timer);
    killGroup(j, 'SIGTERM');
  }
  jobs.clear();
}

// Answers a parsed chat command with the text to show.
function handle(cmd) {
  if (cmd.type === 'help') return L.HELP;
  if (cmd.type === 'list') return L.listing(list(), Date.now());
  if (cmd.type === 'stop') {
    const n = stopJobs(cmd.id);
    if (!n) return cmd.id == null ? 'No background jobs are running.' : `There is no running job ${cmd.id}.`;
    return cmd.id == null ? `Stopping ${n} job${n === 1 ? '' : 's'}.` : `Stopping job ${cmd.id}.`;
  }
  const r = start(cmd.command, cmd.dir, cmd.wait);
  if (!r.ok) return r.reason;
  if (!cmd.wait) return L.confirm(r.job);
  return `${L.confirm(r.job)}\n${site.handle({ type: 'wait', ...cmd.wait })}`;
}

module.exports = { start, list, stopJobs, stop, handle };
