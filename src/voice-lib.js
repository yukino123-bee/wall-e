'use strict';
// Voice settings Mark can change from the chat: "speak slower", "longer pauses", "voice speed 0.9", "reset your voice",
// "mute your voice", plus "say: <text>" and "read what I copied out loud". Pure functions here; speaking is in
// speech.js and the chat hook is in chat.js. No Electron.

// lengthScale is Piper's --length-scale (above 1 is slower), silence is --sentence-silence (seconds after a sentence).
const DEFAULT = { lengthScale: 1.1, silence: 0.35 };
const MIN_SCALE = 0.7;
const MAX_SCALE = 1.8;
const SCALE_STEP = 0.15;
const MAX_SILENCE = 2;
const SILENCE_STEP = 0.2;
const MAX_SAY = 1500; // longer text is cut, so a big clipboard does not talk for minutes

const round = (n) => Math.round(n * 100) / 100;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function valid(v) {
  const o = v || {};
  return {
    lengthScale: round(clamp(num(o.lengthScale, DEFAULT.lengthScale), MIN_SCALE, MAX_SCALE)),
    silence: round(clamp(num(o.silence, DEFAULT.silence), 0, MAX_SILENCE)),
  };
}

const RX = {
  speed: /^(?:can\s+you\s+|could\s+you\s+)?(?:speak|talk)\s+(?:a\s+(?:bit|little)\s+|much\s+|even\s+)?(slower|faster|more\s+slowly|more\s+quickly)$/i,
  speedVoice: /^(slow\s+down|speed\s+up)\s+(?:your\s+|the\s+)?(?:voice|speech|talking)$/i,
  speedTo: /^(?:set\s+)?(?:your\s+|the\s+)?(?:voice|speaking|talking|speech)\s+speed\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*x?$/i,
  pause: /^(?:use\s+|make\s+|give\s+me\s+)?(?:the\s+)?(longer|shorter|more|fewer|less|no|bigger|smaller)\s+pauses?(?:\s+between\s+sentences)?$/i,
  pauseTo: /^(?:set\s+)?(?:your\s+|the\s+)?pauses?\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)?$/i,
  reset: /^(?:(?:reset|restore)\s+(?:your\s+|the\s+)?voice(?:\s+settings)?|normal\s+(?:voice|speaking|talking)\s+speed)$/i,
  status: /^(?:how\s+fast\s+(?:do\s+you\s+(?:speak|talk)|is\s+your\s+voice)|(?:what\s+are\s+)?(?:your\s+|the\s+)?voice\s+settings)$/i,
  test: /^(?:test\s+(?:your\s+|the\s+)?voice|voice\s+test|let\s+me\s+hear\s+(?:your\s+|the\s+)?voice)$/i,
  mute: /^(un)?mute\s+(?:your\s+|the\s+)?voice$/i,
  turn: /^turn\s+(?:your\s+|the\s+)?voice\s+(on|off)$/i,
  say: /^(?:say|speak|read)(?:\s+(?:this\s+)?(?:out\s+loud|aloud))?\s*:\s*([\s\S]+)$/i,
  hush: /^(?:stop\s+(?:talking|speaking|reading)|be\s+quiet|shush|hush)$/i,
  clip: /^read\s+(?:what\s+i\s+copied|this|that|the\s+clipboard|my\s+clipboard)\s+(?:out\s+loud|aloud)$/i,
};

// Returns null when the text is not a voice command.
function parseCommand(text) {
  const raw = String(text || '').trim();
  const say = RX.say.exec(raw);
  if (say && say[1].trim()) return { type: 'say', text: say[1].trim() };
  const t = raw.replace(/[.!?]+$/, '').replace(/^please\s+/i, '').replace(/\s+please$/i, '').trim();
  let m;
  if ((m = RX.speed.exec(t))) return { type: 'set', key: 'speed', dir: /slow/i.test(m[1]) ? -1 : 1 };
  if ((m = RX.speedVoice.exec(t))) return { type: 'set', key: 'speed', dir: /slow/i.test(m[1]) ? -1 : 1 };
  if ((m = RX.speedTo.exec(t))) return { type: 'set', key: 'speed', value: Number(m[1]) };
  if ((m = RX.pause.exec(t))) {
    const w = m[1].toLowerCase();
    if (w === 'no') return { type: 'set', key: 'pause', value: 0 };
    return { type: 'set', key: 'pause', dir: ['longer', 'more', 'bigger'].includes(w) ? 1 : -1 };
  }
  if ((m = RX.pauseTo.exec(t))) return { type: 'set', key: 'pause', value: Number(m[1]) };
  if (RX.reset.test(t)) return { type: 'set', key: 'reset' };
  if (RX.status.test(t)) return { type: 'status' };
  if (RX.test.test(t)) return { type: 'test' };
  if ((m = RX.mute.exec(t))) return { type: 'mute', on: !m[1] };
  if ((m = RX.turn.exec(t))) return { type: 'mute', on: m[1].toLowerCase() === 'off' };
  if (RX.clip.test(t)) return { type: 'say-clipboard' };
  if (RX.hush.test(t)) return { type: 'hush' };
  return null;
}

// Applies a 'set' command to the current voice and returns the new one. Speed is said the human way (1 = Piper's
// normal, 0.8 = slower), so it is turned into a length scale here.
function apply(voice, cmd) {
  const v = valid(voice);
  if (cmd.key === 'reset') return { ...DEFAULT };
  if (cmd.key === 'speed') {
    const scale = cmd.value > 0 ? 1 / cmd.value : v.lengthScale - cmd.dir * SCALE_STEP;
    return valid({ ...v, lengthScale: clamp(round(scale), MIN_SCALE, MAX_SCALE) });
  }
  if (cmd.key === 'pause') {
    const s = typeof cmd.value === 'number' ? cmd.value : v.silence + cmd.dir * SILENCE_STEP;
    return valid({ ...v, silence: clamp(round(s), 0, MAX_SILENCE) });
  }
  return v;
}

function speedWords(scale) {
  const d = round(scale - DEFAULT.lengthScale);
  if (Math.abs(d) < 0.01) return 'normal';
  const how = Math.abs(d) <= SCALE_STEP + 0.01 ? 'a bit ' : '';
  return how + (d > 0 ? 'slower' : 'faster') + ' than normal';
}

// One line for the chat. `speakOn` is whether Wall-e speaks by itself (the startup check).
function describe(voice, speakOn) {
  const v = valid(voice);
  const speed = round(1 / v.lengthScale);
  return `Talking speed: ${speedWords(v.lengthScale)} (${speed}x), pause after each sentence: ${v.silence} s. `
    + (speakOn ? 'I speak the startup check out loud.' : 'My voice is muted at startup; "say:" still works.');
}

// Arguments for the system voices used when Piper is not installed.
function systemArgs(cmd, voice) {
  const v = valid(voice);
  if (cmd === 'spd-say') return ['-r', String(clamp(Math.round((1 / v.lengthScale - 1) * 100), -100, 100))];
  if (cmd === 'espeak-ng' || cmd === 'espeak') {
    return ['-s', String(Math.round(175 / v.lengthScale)), '-g', String(Math.round(v.silence * 100))];
  }
  return [];
}

const cut = (text) => String(text || '').slice(0, MAX_SAY);

const SAMPLE = 'Hi Mark. This is how I sound now. Tell me if you want it slower, faster, or with longer pauses.';

module.exports = { parseCommand, apply, describe, valid, systemArgs, cut, DEFAULT, MIN_SCALE, MAX_SCALE, MAX_SAY, SAMPLE };
