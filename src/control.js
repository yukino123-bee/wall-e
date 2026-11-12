'use strict';
// Computer control from the chat (see control-lib.js for the parsing and the tool arguments). The plan is kept until
// Mark says "yes" or it expires. Each tool runs in its own process, without a shell, and "stop control" or the
// emergency-stop key kills the running one and stops the plan before the next step. Only one plan runs at a time.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const L = require('./control-lib');
const log = require('./log');
const settings = require('./settings');

let pendingPlan = null; // { steps, backend, at }
let child = null; // the tool process running now
let stopped = false; // set by the stop command or key, checked before each tool call

// True when a program of this name is on the PATH.
function hasTool(name) {
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean).some((dir) => {
    try { fs.accessSync(path.join(dir, name), fs.constants.X_OK); return true; } catch { return false; }
  });
}

function backend() {
  return L.pickBackend({ ydotool: hasTool('ydotool'), xdotool: hasTool('xdotool') });
}

// One tool call. Resolves with null when it worked, or a short reason. The reason never includes the arguments,
// because they may contain text Mark is typing.
function runTool({ cmd, args }) {
  return new Promise((resolve) => {
    child = execFile(cmd, args, { timeout: L.TIMEOUT_MS }, (err) => {
      child = null;
      resolve(err ? (stopped ? 'stopped' : 'the tool failed') : null);
    });
  });
}

async function run(plan) {
  stopped = false;
  const total = plan.steps.length;
  for (let n = 0; n < total; n += 1) {
    const step = plan.steps[n];
    for (const call of L.toolCommands(plan.backend, step)) {
      if (stopped) return `Stopped after ${n} of ${total} steps.`;
      const failure = await runTool(call);
      if (stopped) return `Stopped after ${n} of ${total} steps.`;
      if (failure) {
        return `The step "${L.describe(step)}" did not work (${failure}). Stopped after ${n} of ${total} steps. `
          + `Is ${plan.backend} installed and running?`;
      }
    }
  }
  log.info(`control: ${total} step(s) done with ${plan.backend}`);
  return `Done: ${total} step${total === 1 ? '' : 's'}.`;
}

// Ends the plan and any running tool at once. Returns the message to show, or null when nothing was running.
function stop() {
  const active = pendingPlan !== null || child !== null;
  stopped = true;
  pendingPlan = null;
  if (child) child.kill('SIGKILL');
  if (!active) return null;
  log.info('control: stopped');
  return 'Control stopped. Nothing else will run.';
}

// True while a plan is waiting for "yes", so the chat knows to read "yes" and "no" as answers.
function hasPending() {
  return L.isOpen(pendingPlan, Date.now());
}

// Answers a parsed control message from the chat (see control-lib.parseCommand). Returns the text to show.
async function handle(cmd) {
  if (cmd.type === 'stop') return stop() || 'Control is not running.';
  if (cmd.type === 'bad') return cmd.reason;
  if (cmd.type === 'no') {
    pendingPlan = null;
    return 'Cancelled. Nothing was done.';
  }
  if (cmd.type === 'plan') {
    const tool = backend();
    if (!tool) {
      return 'I need ydotool or xdotool to move the mouse and keyboard. Install one with "sudo dnf install ydotool" '
        + '(or "sudo dnf install xdotool" for X11 apps), then ask me again.';
    }
    pendingPlan = { steps: cmd.steps, backend: tool, at: Date.now() };
    log.info(`control: plan with ${cmd.steps.length} step(s) waiting`);
    return L.planText(cmd.steps, settings.get('controlStopKey'));
  }
  // "yes"
  if (!hasPending()) {
    pendingPlan = null;
    return 'Nothing is waiting to run. Ask me for the steps first.';
  }
  const plan = pendingPlan;
  pendingPlan = null;
  return run(plan);
}

module.exports = { handle, stop, hasPending };
