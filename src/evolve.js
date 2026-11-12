'use strict';
// Self-upgrade loop. On its own schedule the agent studies Wall-e, works on a private copy of this project and, if its
// change passes the tests and lint, asks in the chat panel. Nothing reaches the real files until Mark approves.
const { app, ipcMain, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('./evolve-lib');
const P = require('./platform');
const log = require('./log');
const cli = require('./cli');
const settings = require('./settings');
const { showChat } = require('./windows');
const { state, emit, fromWindow } = require('./state');

const PROJECT = path.join(__dirname, '..');
const DIR = path.join(cli.WORKDIR, 'evolve');
const COPY = path.join(DIR, 'copy');
const NOTES = path.join(DIR, 'notes.md');
const PROPOSAL = path.join(DIR, 'proposal.json');
const PENDING = path.join(DIR, 'pending.json');
const TRIGGER = path.join(DIR, 'run-now'); // any agent (or Mark) creates this file to start a run right away
const NEXT = path.join(DIR, 'next-run.json'); // the agent's own choice of when to run next
const BASE = path.join(DIR, 'base.json'); // file fingerprints from when the copy was made
const BACKUPS = path.join(DIR, 'backups');
const agentId = () => settings.get('evolveAgent') || 'claude'; // which agent does the upgrade runs (a stronger model than chat)
const FIRST_CHECK_MS = 10 * 60 * 1000; // let the app settle after launch
const CHECK_EVERY_MS = 60 * 1000; // how often to see whether the agent's chosen time has come
const AGENT_TIMEOUT_MS = 40 * 60 * 1000;
const CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const GATE_FILE = /^src[\\/]evolve/;

const PROMPT = `You are Wall-e's curiosity and self-upgrade run. Nobody is watching, so work on your own.
Your current folder is a private copy of the Wall-e project (Electron, plain JavaScript). Change this copy freely; the real project is not touched until Mark approves your change.

1. Read AGENTS.md, README.md and your notes at ${NOTES} (what you learned before, what Mark rejected and why, what to look at next). Do not repeat an idea Mark rejected.
2. Be curious. Look at the app log at {LOG}, the code, the tests and the README, and ask yourself what is slow, fragile, confusing, untested or missing. You may search the web or read docs to learn how to do it better. Research which languages and tools would make Wall-e faster or better at automation; you may write helper scripts in Python or another language when it is clearly better, and say so on the card. Keep the app's core working.
Your goals, set by Mark. Every idea must clearly serve one of them:
{GOALS}

3. Every upgrade MUST give Wall-e a NEW ability or capability it does not have today (something Mark can newly ask it to do), not only a fix or polish. Choose ONE such ability, towards one goal, that you can show works, and keep the change as small and safe as you can. Say on the card, in the "why" key, what Wall-e can do now that it could not before. Make it in this copy. Add or update tests for it.
4. Run \`npm test\` and \`npm run lint\` here and fix problems until both pass. Do not add dependencies or change package.json dependencies. If the ability needs a system tool that is not installed, do not install it: write down which tool and the exact install command in the risk key, and build the rest so it works once Mark installs it.
5. Write ${PROPOSAL} as JSON with the keys: title (short), goal (which goal it serves, in a few words), why (one or two plain sentences Mark will read), evidence (what you checked or tested), risk (what could go wrong). Write it only if the change is real and passes.
6. Update ${NOTES} with what you learned, what you tried and what to look at next, even if you made no change. If nothing is worth changing yet, write only the notes and no proposal.
7. Decide when you want to run again and write ${NEXT} as JSON like {"minutes": 45, "why": "..."}. There is no schedule: choose a short wait when you are in the middle of something or have a follow-up idea, a long one (hours) when there is nothing worth doing. Every run uses Mark's Claude usage, so run when it will pay off.

Rules: only edit files in this folder, plus ${NOTES}, ${PROPOSAL} and ${NEXT}. Do not edit AGENTS.md (the app records approved changes there). Do not commit or push. `
  + 'Never do anything harmful: do not wipe or format disks, delete data you were not asked to delete, damage the system, steal or send out private data or credentials, or attack other people or machines.';

let running = false;
let agentChild = null;
let nextAtBefore = 0; // evolveNextAt before the current run began, restored if the app quits mid-run
let pending = null; // { id, proposal, changes, checks, touchesGate, created }

const readPending = () => { try { return JSON.parse(fs.readFileSync(PENDING, 'utf8')); } catch { return null; } };
const writePending = (p) => {
  fs.mkdirSync(DIR, { recursive: true });
  if (p) fs.writeFileSync(PENDING, JSON.stringify(p, null, 2)); else fs.rmSync(PENDING, { force: true });
};

function appendNotes(line) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(NOTES, `\n- ${new Date().toISOString().slice(0, 10)} ${line}\n`);
  } catch (err) { log.error('evolve: notes:', err.message); }
}

// Runs a command with Electron acting as plain Node. Resolves { ok, out }.
function node(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { out += '\n(timed out)'; child.kill(); }, CHECK_TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, out: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out: out.slice(-800) }); });
  });
}

async function runChecks(dir) {
  const tests = await node(['--test', 'test/pure.test.js'], dir);
  const lint = await node([path.join('node_modules', 'eslint', 'bin', 'eslint.js'), '.'], dir);
  return { tests, lint };
}

function runAgent(def, prompt) {
  return new Promise((resolve) => {
    const args = [...def.args, '--strict-mcp-config']; // a fresh, private session; the video tools are not needed
    const child = spawn(def.command, args, { cwd: COPY, shell: true, windowsHide: true, detached: !P.IS_WIN, stdio: ['pipe', 'ignore', 'ignore'] });
    agentChild = child;
    const timer = setTimeout(() => P.killTree(child), AGENT_TIMEOUT_MS);
    // Run at low priority so Mark's chat and everything else stay fast while this works in the background.
    try { os.setPriority(child.pid, 10); } catch { /* not allowed or already gone */ }
    child.stdin.on('error', () => { /* exited before reading */ });
    child.stdin.write(prompt);
    child.stdin.end();
    child.on('error', (err) => { clearTimeout(timer); log.error('evolve: could not start agent:', err.message); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); if (agentChild === child) agentChild = null; resolve(code === 0); });
  });
}

function goalsText() {
  const goals = settings.get('evolveGoals');
  const list = (Array.isArray(goals) ? goals : []).filter((g) => typeof g === 'string' && g.trim());
  return list.length ? list.map((g, i) => `   ${i + 1}. ${g.trim()}`).join('\n') : '   (none set: pick what helps Mark most)';
}

const minGapMinutes = () => Math.max(1, Number(settings.get('evolveMinGapMinutes')) || 5);

// No fixed schedule: the agent says when it wants to run next, and until then the app leaves it alone.
function due() {
  return Date.now() >= (Number(settings.stored().evolveNextAt) || 0);
}

function scheduleNext() {
  const minutes = L.readNextMinutes(NEXT, minGapMinutes(), 30);
  settings.update({ evolveNextAt: Date.now() + minutes * 60 * 1000 });
  log.info(`evolve: next run in ${minutes} minutes (the agent's choice)`);
}

// Looks at the finished working copy and, if it holds a real change that passes the checks, asks Mark.
async function finalize() {
  let base = null;
  try { base = JSON.parse(fs.readFileSync(BASE, 'utf8')); } catch { /* no record of the starting point */ }
  const proposal = L.readProposal(PROPOSAL);
  if (!base || !proposal) {
    log.info(`evolve: nothing to propose (proposal=${!!proposal}, base=${!!base})`);
    return;
  }
  const changes = L.diffTrees(base, COPY);
  if (!changes.length) { log.info('evolve: nothing to propose (no files changed)'); return; }
  const checks = await runChecks(COPY);
  if (!checks.tests.ok || !checks.lint.ok) {
    log.warn(`evolve: "${proposal.title}" dropped, checks failed (tests=${checks.tests.ok}, lint=${checks.lint.ok})`);
    appendNotes(`(app) "${proposal.title}" was dropped: ${checks.tests.ok ? 'lint' : 'tests'} failed when the app re-ran them.`);
    return;
  }
  pending = {
    id: String(Date.now()), proposal, changes, created: new Date().toISOString(),
    checks: 'Tests and lint pass.', touchesGate: changes.some((c) => GATE_FILE.test(c.file)),
  };
  writePending(pending);
  log.info(`evolve: proposal "${proposal.title}" (${changes.length} files)`);
  announce();
}

async function run() {
  if (running || pending) return;
  const def = cli.getAgent(agentId());
  if (!def || !P.commandExists(def.command)) { log.warn('evolve: Claude Code not found, skipping'); return; }
  running = true;
  // Keep the laptop from going to sleep on its own while a run is working (the screen may still turn off).
  const wake = powerSaveBlocker.start('prevent-app-suspension');
  nextAtBefore = Number(settings.stored().evolveNextAt) || 0;
  settings.update({ evolveLastRun: Date.now() });
  try {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.rmSync(PROPOSAL, { force: true });
    fs.rmSync(NEXT, { force: true });
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(BASE, JSON.stringify(L.makeCopy(PROJECT, COPY)));
    log.info('evolve: run started');
    const logFile = path.join(app.getPath('userData'), 'logs', 'app.log');
    await runAgent(def, PROMPT.replace('{LOG}', logFile).replace('{GOALS}', goalsText()));
    if (!state.quitting) { await finalize(); scheduleNext(); }
  } catch (err) {
    log.error('evolve: run failed:', err.message);
  } finally {
    running = false;
    if (powerSaveBlocker.isStarted(wake)) powerSaveBlocker.stop(wake);
    if (!pending && !state.quitting) fs.rmSync(COPY, { recursive: true, force: true });
  }
}

// The app was closed while a run was going: stop it, and let the next launch count it as not having happened.
function stop() {
  if (!running) return;
  if (agentChild) P.killTree(agentChild);
  settings.update({ evolveNextAt: nextAtBefore });
  log.info('evolve: run stopped because the app is closing');
}

// A run that finished while the app was closed (or restarted) still deserves an answer.
async function recover() {
  if (running || pending || !fs.existsSync(COPY) || !fs.existsSync(PROPOSAL)) return;
  running = true;
  try { await finalize(); } catch (err) { log.error('evolve: recover failed:', err.message); } finally {
    running = false;
    if (!pending) fs.rmSync(COPY, { recursive: true, force: true });
  }
}

// Mark asked for a run (by creating the run-now file). Answers in the chat so he knows what happened.
async function runNow() {
  if (!fs.existsSync(TRIGGER)) return;
  fs.rmSync(TRIGGER, { force: true });
  const say = (text) => emit({ type: 'text', text });
  if (!settings.get('evolve')) { say('The self-upgrade is switched off in settings.json ("evolve": false).'); return; }
  if (running) { say('An upgrade run is already working on an idea.'); return; }
  if (pending) { say('An idea is still waiting for your answer. Approve or reject it first, then I can start the next run.'); return; }
  log.info('evolve: run requested');
  say('Starting an upgrade run now. I will show you a card here if it finds something worth doing.');
  run();
}

// What the chat agent is told about itself, so it can answer "are you upgrading?" truthfully.
function selfInfo() {
  const head = 'About you: you are Wall-e, the helper in this app. The app runs the mic (listen.py) itself: never kill it; '
    + 'if I want it off, tell me to type "stop listening" in the chat. The app itself sets reminders and alarms: if I ask '
    + 'to be reminded or woken up, tell me to type it as "remind me at 3pm to ..." or "wake me up every day at 5am".';
  if (!settings.get('evolve')) return `${head} Your self-upgrade loop is switched off.`;
  const last = Number(settings.stored().evolveLastRun) || 0;
  const at = (t) => new Date(t).toLocaleString();
  let status;
  if (running) status = 'a run is working on an idea right now';
  else if (pending) status = `an idea called "${pending.proposal.title}" is waiting for my approval in the panel`;
  else if (last) status = `the last run started ${at(last)}; you chose to run next around ${at(Number(settings.stored().evolveNextAt) || last)}`;
  else status = 'the first run has not happened yet; it starts about 10 minutes after the app launches';
  return `${head} You have a self-upgrade loop with no fixed schedule: you decide when to run next. A background Claude Code run studies the app, works on a private copy of it, `
    + `and only if its change passes the tests and lint does it ask me to approve or reject it in the panel; nothing changes until I approve. Status: ${status}. `
    + `Its notes are in ${NOTES}. If I ask whether you are upgrading or planning to upgrade, answer from this in plain words. `
    + `If I ask you to start an upgrade or research run now, create an empty file at ${TRIGGER} (for example with touch) and tell me it was requested; the app starts the run within seconds.`;
}

const view = (p) => p && {
  id: p.id, ...p.proposal, checks: p.checks, touchesGate: p.touchesGate,
  files: p.changes.map((c) => `${c.status} ${c.file}`),
};

function announce() {
  if (!pending) return;
  emit({ type: 'proposal', proposal: view(pending) });
  showChat();
}

function agentsNotes(p) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(PROJECT, 'AGENTS.md');
  try {
    let s = fs.readFileSync(file, 'utf8');
    const entry = `- ${day} (Wall-e): Restart the app so the approved upgrade "${p.proposal.title}" takes effect. Why restart: the app only loads its code at launch. `
      + `Done so far: ${p.changes.length} file(s) changed after Mark approved it in the chat panel; old versions are in ${path.join(BACKUPS, p.id)}. `
      + 'Next steps: restart, then check the app log for errors and that the change behaves as described. Status: open\n';
    const i = s.indexOf('\n## Memory log');
    s = i === -1 ? s + '\n' + entry : s.slice(0, i).replace(/\n*$/, '\n') + entry + s.slice(i);
    s = s.replace(/\n*$/, '\n') + `- ${day} (Wall-e): Self-upgrade approved by Mark: ${p.proposal.title}. Why: ${p.proposal.why} Needs an app restart.\n`;
    fs.writeFileSync(file, s);
  } catch (err) { log.error('evolve: could not update AGENTS.md:', err.message); }
}

function decide(approve, reason) {
  const p = pending;
  if (!p) return { ok: false, message: 'There is nothing waiting for an answer.' };
  if (approve) {
    try {
      L.applyChanges(PROJECT, COPY, p.changes, path.join(BACKUPS, p.id));
    } catch (err) {
      log.warn('evolve: apply failed:', err.message);
      return { ok: false, message: err.message };
    }
    agentsNotes(p);
    appendNotes(`Mark approved "${p.proposal.title}".`);
    log.info(`evolve: applied "${p.proposal.title}"`);
  } else {
    appendNotes(`Mark rejected "${p.proposal.title}"${reason ? `: ${reason}` : ' (no reason given)'}. Do not propose it again.`);
    log.info(`evolve: rejected "${p.proposal.title}"`);
  }
  pending = null;
  writePending(null);
  fs.rmSync(COPY, { recursive: true, force: true });
  if (approve) {
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
      // app.exit has hung once and left the old process holding the lock, so the new one never started
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 3000).unref();
    }, 1000);
  }
  return { ok: true, message: approve ? `Applied "${p.proposal.title}". Restarting Wall-e now...` : 'Dropped. I will remember that.' };
}

function check() {
  if (!settings.get('evolve') || running || pending || !due()) return;
  run();
}

function register() {
  fs.mkdirSync(DIR, { recursive: true }); // so the run-now file can always be created
  cli.setSelfInfo(selfInfo);
  pending = readPending();
  if (pending && !fs.existsSync(COPY)) { pending = null; writePending(null); } // its working copy is gone
  ipcMain.handle('evolve:pending', (e) => (fromWindow(e, state.chatWin) ? view(pending) : null));
  ipcMain.handle('evolve:decide', (e, payload) => {
    if (!fromWindow(e, state.chatWin) || !payload) return { ok: false, message: '' };
    return decide(payload.approve === true, String(payload.reason || '').slice(0, 300));
  });
  if (settings.get('evolve')) {
    setTimeout(check, FIRST_CHECK_MS).unref();
    setInterval(check, CHECK_EVERY_MS).unref();
    setTimeout(recover, 60 * 1000).unref();
    setInterval(runNow, 10 * 1000).unref();
  }
}

module.exports = { register, run, stop };
