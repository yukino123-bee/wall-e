'use strict';
// Daily video-editing study (Mark asked 2026-11-03: "gather skills and materials everyday"). Once a day, after
// videoStudyHour, an agent searches the web at low priority and writes <workspace>/video-research/YYYY-MM-DD.md.
// The Video Edit agent is told about the folder (src/cli.js), and "video research" shows the newest notes in the chat.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./study-lib');
const P = require('./platform');
const log = require('./log');
const cli = require('./cli');
const settings = require('./settings');
const { emit } = require('./state');

const DIR = path.join(cli.WORKDIR, 'video-research');
const CHECK_MS = 10 * 60 * 1000;
const FIRST_MS = 3 * 60 * 1000; // let the app settle after launch
const RETRY_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 20 * 60 * 1000;

let timer = null;
let child = null;
let lastTry = 0;

const names = () => { try { return fs.readdirSync(DIR); } catch { return []; } };

function run() {
  if (child) return false;
  const def = cli.getAgent(settings.get('videoStudyAgent'));
  if (!def || !P.commandExists(def.command)) { log.warn('study: agent not found'); return false; }
  fs.mkdirSync(DIR, { recursive: true });
  lastTry = Date.now();
  const file = L.dayName(new Date());
  const earlier = L.findings(names()).filter((n) => n !== file);
  // A fresh session each day; the Concat video tools are not needed for web research.
  const c = spawn(def.command, [...def.args, '--strict-mcp-config'], { cwd: DIR, shell: true, windowsHide: true, detached: !P.IS_WIN, stdio: ['pipe', 'ignore', 'ignore'] });
  child = c;
  try { os.setPriority(c.pid, 10); } catch { /* not allowed or already gone */ }
  const kill = setTimeout(() => P.killTree(c), TIMEOUT_MS);
  c.stdin.on('error', () => { /* exited before reading */ });
  c.stdin.end(L.prompt(DIR, file, earlier));
  const done = (why) => {
    clearTimeout(kill);
    if (child !== c) return;
    child = null;
    if (fs.existsSync(path.join(DIR, file))) {
      log.info('study: video research saved ' + file);
      emit({ type: 'text', text: `I gathered today's video-editing techniques and free materials in ${path.join(DIR, file)}. Say "video research" to see them.` });
    } else log.warn('study: no findings written (' + why + ')');
  };
  c.on('error', (err) => done(err.message));
  c.on('close', (code) => done('exit ' + code));
  log.info('study: video research started');
  return true;
}

function check() {
  if (settings.get('videoStudy') && L.due(names(), Date.now(), Number(settings.get('videoStudyHour')) || 0, lastTry, RETRY_MS)) run();
}

function handle(cmd) {
  if (cmd.type === 'off') { settings.update({ videoStudy: false }); return 'OK, no more daily video-editing research. Say "start video research" to turn it back on.'; }
  if (cmd.type === 'on') { settings.update({ videoStudy: true }); check(); return `Daily video-editing research is on. It runs once a day after ${settings.get('videoStudyHour')}:00.`; }
  if (cmd.type === 'now') {
    if (child) return 'I am already gathering video-editing material. I will tell you here when it is saved.';
    return run() ? 'Gathering video-editing techniques, skills and free materials now. I will tell you here when they are saved (a few minutes).'
      : 'I could not start the research agent. Check videoStudyAgent in settings.json.';
  }
  const list = L.findings(names());
  if (!list.length) return child ? 'The first video-editing notes are being gathered right now.' : 'No video-editing notes yet. Say "research video editing now" to gather some.';
  let text = '';
  try { text = fs.readFileSync(path.join(DIR, list[0]), 'utf8'); } catch { /* shown as empty */ }
  return L.shown(list[0], text) + `\n\nAll notes: ${DIR}`;
}

function start() {
  if (timer) return;
  setTimeout(check, FIRST_MS).unref();
  timer = setInterval(check, CHECK_MS);
  timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  if (child) P.killTree(child);
  child = null;
}

module.exports = { start, stop, handle, DIR };
