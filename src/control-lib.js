'use strict';
// Computer control Mark asks for in the chat: move the mouse, click, type text and press a few keys. The chat shows the
// plan first, and nothing runs until Mark says "yes". "stop control" or the emergency-stop key ends it at once. Only
// Mark's own chat messages make a plan, never the agent or text on the screen. Pure functions here; running the tools
// is in control.js. No Electron.

const MAX_STEPS = 5; // steps in one plan
const MAX_COORD = 10000; // a position larger than this is refused
const MAX_TYPE = 200; // characters of typed text
const EXPIRE_MS = 2 * 60000; // a plan waits this long for "yes"
const TIMEOUT_MS = 5000; // one tool call

const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', backspace: 'Backspace', space: 'Space', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
const KEY_ALIASES = { return: 'enter', esc: 'escape' };
// Linux input-event key codes (for ydotool) and X key names (for xdotool).
const YDO_CODES = { enter: 28, tab: 15, escape: 1, backspace: 14, space: 57, up: 103, down: 108, left: 105, right: 106 };
const XDO_NAMES = { enter: 'Return', tab: 'Tab', escape: 'Escape', backspace: 'BackSpace', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
const YDO_BUTTON = { left: '0xC0', right: '0xC1' };
const XDO_BUTTON = { left: '1', right: '3' };

const STOP = /^(?:stop|cancel|end)\s+(?:the\s+)?(?:computer|control|controlling|mouse|keyboard|mouse\s+and\s+keyboard)\s*[?.!]?$/i;
const YES = /^(?:yes|yes,?\s+(?:go|do\s+it|go\s+ahead)|go\s+ahead|do\s+it|ok(?:ay)?)\s*[?.!]?$/i;
const NO = /^(?:no|cancel|don'?t|never\s+mind)\s*[?.!]?$/i;
const MOVE = /^(?:move\s+(?:the\s+)?mouse\s+to|move\s+to)\s+(\d+)\s*[, ]\s*(\d+)$/i;
const CLICK = /^(left\s+|right\s+|double\s+)?click(?:\s+at\s+(\d+)\s*[, ]\s*(\d+))?$/i;
const TYPE_QUOTED = /^type\s+["“](.+)["”]$/i;
const TYPE_COLON = /^type\s*:\s*(.*)$/i;
const PRESS = /^press\s+(\S+)$/i;

function movement(xs, ys) {
  const x = Number(xs);
  const y = Number(ys);
  if (x > MAX_COORD || y > MAX_COORD) return { error: `That position is too far off the screen. Keep x and y under ${MAX_COORD}.` };
  return { steps: [{ kind: 'move', x, y }] };
}

// One part of a message ("click", "type: hello"). Returns { steps }, { error } for a command with a bad value, or null
// when the part is not a command at all.
function parseAction(part) {
  const s = part.trim();
  let m = MOVE.exec(s);
  if (m) return movement(m[1], m[2]);
  m = CLICK.exec(s);
  if (m) {
    const button = m[1] && /^right/i.test(m[1]) ? 'right' : 'left';
    const count = m[1] && /^double/i.test(m[1]) ? 2 : 1;
    const click = { kind: 'click', button, count };
    if (m[2] === undefined) return { steps: [click] };
    const at = movement(m[2], m[3]);
    if (at.error) return at;
    return { steps: [...at.steps, click] };
  }
  m = TYPE_QUOTED.exec(s) || TYPE_COLON.exec(s);
  if (m) {
    const text = m[1].trim();
    if (!text) return { error: 'Tell me what to type, for example "type: hello".' };
    if (text.length > MAX_TYPE) return { error: `Please keep the text under ${MAX_TYPE} characters.` };
    return { steps: [{ kind: 'type', text }] };
  }
  m = PRESS.exec(s);
  if (m) {
    const word = m[1].toLowerCase();
    const name = Object.hasOwn(KEY_ALIASES, word) ? KEY_ALIASES[word] : word;
    if (!Object.hasOwn(KEYS, name)) return { error: 'I can press Enter, Tab, Escape, Backspace, Space and the arrow keys.' };
    return { steps: [{ kind: 'key', name }] };
  }
  return null;
}

// Reads one chat message. "yes" and "no" count only while a plan is waiting (pending), "stop control" always counts.
// Returns { type: 'stop' }, { type: 'yes' }, { type: 'no' }, { type: 'plan', steps }, { type: 'bad', reason }, or null
// for anything else (it goes on to the agent). A message is a plan only when its first part is a command, so
// "click the save button in the app" still goes to the agent.
function parseCommand(text, pending = false) {
  const t = String(text || '').trim();
  if (STOP.test(t)) return { type: 'stop' };
  if (pending && YES.test(t)) return { type: 'yes' };
  if (pending && NO.test(t)) return { type: 'no' };
  const parts = t.split(/\s+then\s+/i);
  if (!parseAction(parts[0])) return null;
  const steps = [];
  for (const part of parts) {
    const r = parseAction(part);
    if (!r) {
      return { type: 'bad', reason: `I could not follow "${part.trim()}". I can move the mouse, click, type text and press `
        + 'Enter, Tab, Escape, Backspace, Space or the arrow keys, joined with "then".' };
    }
    if (r.error) return { type: 'bad', reason: r.error };
    steps.push(...r.steps);
  }
  if (steps.length > MAX_STEPS) return { type: 'bad', reason: `One plan can have at most ${MAX_STEPS} steps.` };
  return { type: 'plan', steps };
}

// A step as Mark reads it in the plan.
function describe(step) {
  if (step.kind === 'move') return `move the mouse to ${step.x}, ${step.y}`;
  if (step.kind === 'click') {
    return step.count === 2 ? `double ${step.button === 'right' ? 'right ' : ''}click` : `${step.button} click`;
  }
  if (step.kind === 'type') return `type "${step.text}"`;
  return `press ${KEYS[step.name]}`;
}

// What the chat says before anything runs.
function planText(steps, stopKey = 'Control+Alt+Shift+Escape') {
  const list = steps.map((s, i) => `${i + 1}) ${describe(s)}`).join(' ');
  return `About to do on your screen: ${list}. Say "yes" to go ahead or "no" to cancel. `
    + `Say "stop control" or press ${stopKey} to stop at any time.`;
}

// The tool calls for one step, as { cmd, args } pairs run without a shell. A double click is two clicks.
function toolCommands(backend, step) {
  if (backend === 'ydotool') {
    if (step.kind === 'move') return [{ cmd: 'ydotool', args: ['mousemove', '--absolute', '-x', String(step.x), '-y', String(step.y)] }];
    if (step.kind === 'click') return Array.from({ length: step.count }, () => ({ cmd: 'ydotool', args: ['click', YDO_BUTTON[step.button]] }));
    if (step.kind === 'type') return [{ cmd: 'ydotool', args: ['type', '--', step.text] }];
    const code = YDO_CODES[step.name];
    return [{ cmd: 'ydotool', args: ['key', `${code}:1`, `${code}:0`] }];
  }
  if (backend === 'xdotool') {
    if (step.kind === 'move') return [{ cmd: 'xdotool', args: ['mousemove', String(step.x), String(step.y)] }];
    if (step.kind === 'click') return Array.from({ length: step.count }, () => ({ cmd: 'xdotool', args: ['click', XDO_BUTTON[step.button]] }));
    if (step.kind === 'type') return [{ cmd: 'xdotool', args: ['type', '--delay', '20', '--', step.text] }];
    return [{ cmd: 'xdotool', args: ['key', '--', XDO_NAMES[step.name]] }];
  }
  return [];
}

// ydotool works on Wayland and X11, so it is preferred; xdotool only reaches X11 windows.
function pickBackend(available) {
  if (available.ydotool) return 'ydotool';
  if (available.xdotool) return 'xdotool';
  return null;
}

// A plan can be confirmed only for a short time after it was shown.
function isOpen(pending, now = Date.now()) {
  return Boolean(pending) && now - pending.at <= EXPIRE_MS;
}

module.exports = { MAX_STEPS, TIMEOUT_MS, parseCommand, describe, planText, toolCommands, pickBackend, isOpen };
