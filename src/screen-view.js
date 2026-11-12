'use strict';
// Starts screen-view.py (live frames from the ScreenCast portal) and asks it for frames. No Electron here, so the
// test harness can drive it with --test pictures. open() resolves once the first frame has arrived (after GNOME's
// dialog the first time); frame(masks) resolves { jpeg, width, height, change, locked }.
const { spawn } = require('child_process');
const path = require('path');

const START_TIMEOUT_MS = 140 * 1000; // includes the time Mark takes to answer GNOME's dialog
const FRAME_TIMEOUT_MS = 10 * 1000;

// args: [tokenFile] for the real screen, or ['--test'] / ['--test-images', pattern] for a fake one.
// onEnd(reason) is called once when the helper exits after it was ready (for example Mark stopped sharing in GNOME).
function open(args, onEnd = () => {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('python3', ['-I', path.join(__dirname, 'screen-view.py'), ...args], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (err) { reject(err); return; }
    const waiting = new Map();
    let buf = '';
    let ready = false;
    let n = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the desktop did not share the screen in time')); }, START_TIMEOUT_MS);
    const view = {
      child,
      frame(masks = []) {
        return new Promise((res, rej) => {
          n += 1;
          const id = n;
          const t = setTimeout(() => { waiting.delete(id); rej(new Error('the screen view did not answer')); }, FRAME_TIMEOUT_MS);
          waiting.set(id, { resolve: res, reject: rej, timer: t });
          try { child.stdin.write(JSON.stringify({ id, masks }) + '\n'); } catch (err) { clearTimeout(t); waiting.delete(id); rej(err); }
        });
      },
      close() { try { child.stdin.end(); } catch { /* gone */ } setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000); },
      kill() { try { child.kill('SIGKILL'); } catch { /* gone */ } },
    };
    child.stdin.on('error', () => { /* helper gone; handled on exit */ });
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!ready) {
          clearTimeout(timer);
          if (msg.ready) { ready = true; resolve(view); } else reject(new Error(msg.error || 'the screen was not shared'));
          continue;
        }
        const w = waiting.get(msg.id);
        if (!w) continue;
        waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.error) w.reject(new Error(msg.error)); else w.resolve(msg);
      }
    });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', () => {
      clearTimeout(timer);
      if (!ready) { reject(new Error('the screen was not shared')); return; }
      for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error('the screen is no longer shared')); }
      waiting.clear();
      onEnd('the screen is no longer shared');
    });
  });
}

module.exports = { open };
