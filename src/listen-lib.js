'use strict';
// Voice commands: "start listening" runs src/listen.py, which prints "COMMAND: ..." each time Mark says
// "Hey Wall-e, ...". Pure functions here; the process and the chat hook are in listen.js and chat.js. No Electron.

const RX = {
  start: /^(?:start|turn\s+on|begin)\s+(?:listening|voice\s+commands|(?:the\s+|your\s+)?mic(?:rophone)?)(?:\s+for\s+(?:hey\s+)?wall[\s-]?e)?$|^listen\s+(?:to\s+me|for\s+(?:hey\s+)?wall[\s-]?e)$/i,
  stop: /^(?:stop|quit|end)\s+listening$|^turn\s+off\s+(?:listening|voice\s+commands|(?:the\s+|your\s+)?mic(?:rophone)?)$/i,
  status: /^(?:are\s+you\s+listening|is\s+(?:the|your)\s+mic(?:rophone)?\s+on)$/i,
  talkOn: /^(?:(?:start\s+|turn\s+on\s+)?talk(?:ing)?\s+back|answer\s+(?:me\s+)?out\s+loud|(?:speak|say|read)\s+(?:your\s+)?(?:answers|replies)(?:\s+(?:out\s+loud|aloud))?)$/i,
  talkOff: /^(?:stop\s+talking\s+back|turn\s+off\s+talk(?:ing)?\s+back|(?:answer|reply)\s+in\s+text(?:\s+only)?|text\s+only|don'?t\s+(?:speak|say|read)\s+(?:your\s+)?(?:answers|replies)(?:\s+(?:out\s+loud|aloud))?)$/i,
};
// The same names listen.py accepts, so a line Wall-e speaks with its own name can be told apart from Mark.
const WAKE = /\b(?:wall[\s-]?e|wally|wali|walley|wolly)\b/i;
// Said after the wake word, these only cut Wall-e's voice off; nothing is sent.
const HUSH = /^(?:stop(?:\s+talking)?|be\s+quiet|quiet|shush|hush|enough|that'?s\s+enough|shut\s+up)$/i;

const clean = (t) => String(t || '').trim().replace(/[.!?]+$/, '').replace(/^please\s+/i, '').replace(/\s+please$/i, '').trim();

// Returns null when the text is not about listening.
function parseCommand(text) {
  const t = clean(text);
  if (RX.start.test(t)) return { type: 'start' };
  if (RX.stop.test(t)) return { type: 'stop' };
  if (RX.status.test(t)) return { type: 'status' };
  if (RX.talkOn.test(t)) return { type: 'talk', on: true };
  if (RX.talkOff.test(t)) return { type: 'talk', on: false };
  return null;
}

// One stdout line from listen.py: the words after the wake word ('' when it was said alone), or null.
function parseLine(line) {
  const m = /^COMMAND(?: [a-z]{2,3})?:(.*)$/.exec(String(line || '').trim());
  return m ? m[1].trim() : null;
}

// Any other speech listen.py heard: { at: epoch ms when it began, text }, or null.
function parseHeard(line) {
  const m = /^HEARD (\d+)(?: [a-z]{2,3})?:(.*)$/.exec(String(line || '').trim());
  return m ? { at: Number(m[1]), text: m[2].trim() } : null;
}

// The language listen.py heard on a COMMAND or HEARD line ("tl", "en"), or ''.
function lineLang(line) {
  const m = /^(?:COMMAND|HEARD \d+) ([a-z]{2,3}):/.exec(String(line || '').trim());
  return m ? m[1] : '';
}

// Told to the agent with a request Mark said aloud in another language, so the answer comes back in it. '' for English.
function languageNote(lang) {
  if (!/^[a-z]{2,3}$/.test(lang || '') || lang === 'en') return '';
  let name = lang;
  try { name = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) || lang; } catch { /* unknown code: keep it */ }
  return `(I said this out loud in ${name}. Answer in ${name}.)`;
}

// "VOICE <ms>": with echo cancel on, a voice began at <ms> while the mic was quiet of Wall-e's own (barge-in). Or null.
function parseVoice(line) {
  const m = /^VOICE (\d+)$/.exec(String(line || '').trim());
  return m ? Number(m[1]) : null;
}

// Continuous conversation: speech without the wake word counts as Mark's follow-up only if it began inside `win`
// ({ from, to } in epoch ms, from convoWindow). "thanks", "never mind", "stop listening" and the like end it.
const CLOSE = /^(?:(?:no\s+)?thanks?(?:\s+you)?(?:[,\s]+wall[\s-]?e)?|thank\s+you|no|nope|never\s*mind|nothing|that'?s\s+(?:all|it)|okay|ok|cool|great|(?:stop|quit|end)\s+listening|goodbye|bye)$/i;
function followUp(heard, win) {
  if (!heard || !win || heard.at < win.from || heard.at > win.to) return { type: 'nothing' };
  const w = clean(heard.text);
  if (!w || HUSH.test(w) || CLOSE.test(w)) return { type: 'close' };
  return { type: 'send', text: w };
}

// The conversation stays open for `secs` after Mark last spoke to Wall-e (`heardAt`), or after its spoken answer to
// that ended (`answered`, 0 if none), whichever is later, so every phrase starts the count again. null = closed.
function convoWindow(heardAt, answered, secs) {
  if (!heardAt || !(secs > 0)) return null;
  return { from: heardAt, to: Math.max(heardAt, answered || 0) + secs * 1000 };
}

// Speech that began while Wall-e itself was talking is its own voice on the speakers, unless echo cancel took it out.
function ownVoice(at, { speaking, started, ended, echo }) {
  return !echo && (Boolean(speaking) || (at >= started && at <= ended));
}

// What to do with heard words. `now` is the line Wall-e is saying right now, `recent` the same or one it finished
// a few seconds ago (the words can arrive after it ended); both '' when it was quiet.
function decide(words, now, recent) {
  // The mic hears the speakers too: a line Wall-e says with its own name in it would come back as a command.
  if (recent && WAKE.test(recent)) return { type: 'echo' };
  const w = clean(words);
  if (!w) return { type: 'wake', hush: Boolean(now) };
  if (HUSH.test(w)) return { type: now ? 'hush' : 'nothing' };
  return { type: 'send', text: w, hush: Boolean(now) };
}

// A reply turned into a short line to say out loud: no code, links or markdown, whole sentences up to about `max`
// characters (the full answer stays in the chat).
function spokenText(reply, max = 300) {
  const t = String(reply || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/[`*_#>|~]+/g, ' ')
    .replace(/^\s*(?:[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  const parts = t.match(/[^.!?]+[.!?]+(?:\s|$)/g) || [];
  let out = '';
  for (const p of parts) { if ((out + p).length > max) break; out += p; }
  return (out || t.slice(0, max).replace(/\s+\S*$/, '') + '.').trim();
}

const MSG = {
  started: 'Listening. Say "Hey Wall-e" and then what you want, for example "Hey Wall-e, what windows are open?". '
    + 'The words go into the chat as your message. "stop listening" turns the mic off.',
  already: 'I am already listening. Say "Hey Wall-e" and then what you want.',
  stopped: 'Stopped listening. The mic is off.',
  notOn: 'I was not listening.',
  on: 'Yes, I am listening for "Hey Wall-e".',
  talk: (on) => (on
    ? 'Okay, I will say my answers out loud when you ask by voice ("Hey Wall-e, ..."). Typed messages stay quiet.'
    : 'Okay, I will answer your voice requests in the chat only, without speaking. "talk back" turns it on again.'),
  off: 'No, the mic is off. Say "start listening" to turn it on.',
  wake: (convo) => (convo ? 'Yes, Mark? Go ahead, I am listening.'
    : 'Yes, Mark? Say "Hey Wall-e" and the request in one go, for example "Hey Wall-e, open the calculator".'),
  closed: 'Okay, I will wait for "Hey Wall-e" again. "Hey Wall-e, stop listening" turns the mic off.',
  missing: (what) => `I cannot listen yet: ${what} is missing. The speech setup is the faster-whisper venv in `
    + '~/agent-workspace/tools/stt-venv (python3 -m venv ~/agent-workspace/tools/stt-venv && '
    + '~/agent-workspace/tools/stt-venv/bin/pip install faster-whisper numpy) and pw-record (sudo dnf install pipewire-utils).',
  died: (why) => `Listening stopped by itself${why ? `: ${why}` : ''}. Say "start listening" to try again.`,
};

module.exports = { parseCommand, parseLine, parseHeard, lineLang, languageNote, parseVoice, followUp, convoWindow, ownVoice, decide, spokenText, MSG, WAKE };
