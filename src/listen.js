'use strict';
// Voice commands (Mark asked 2026-11-04). "start listening" runs src/listen.py (offline faster-whisper, mic through
// pw-record) and every "Hey Wall-e, <words>" it hears goes into the chat as Mark's own message, so the usual yes cards
// still guard anything risky. Saying "Hey Wall-e" while Wall-e talks cuts its voice off. The mic never starts by itself
// (Mark asked 2026-11-05: "dont automatically turn it on"), so each launch starts with it off; nothing is recorded to disk and no audio leaves the machine. With echo cancel (echo-cancel.js)
// Mark can also just start talking over a spoken answer: Wall-e goes quiet at once and takes what he says (barge-in).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const L = require('./listen-lib');
const P = require('./platform');
const log = require('./log');
const settings = require('./settings');
const speech = require('./speech');
const echoCancel = require('./echo-cancel');
const { showChat } = require('./windows');
const { state, emit, tap } = require('./state');

const SCRIPT = path.join(__dirname, 'listen.py');
const ECHO_MS = 20000; // an utterance is up to 15 s plus the time to turn it into text
let child = null;
let stopping = false;
let turn = null; // the reply being gathered for a message Mark said aloud, spoken when it is done (talk-back)
let spokeAt = 0; // when the last spoken answer began, so the conversation counts from when it ends
let heardAt = 0; // when Mark last spoke to Wall-e; for listenFollowUpSeconds after that (or the answer) no wake word is needed
let bargedAt = 0; // when Mark began talking over Wall-e; that utterance is sent even without "Hey Wall-e"

// chat.js calls this as each message starts: only one that came in by voice gets a spoken answer.
function beginTurn(voice) {
  turn = voice && settings.get('listenTalkBack') !== false ? [] : null;
  spokeAt = 0;
  if (!voice) heardAt = 0; // Mark went back to typing: the spoken conversation is over
}
const cancelTurn = () => { turn = null; spokeAt = 0; heardAt = 0; };

tap((ev) => {
  if (!turn) return;
  if (ev.type === 'cli-data') turn.push(ev.text);
  else if (ev.type === 'text') turn.push(ev.text + '\n');
  else if (ev.type === 'done') {
    const line = L.spokenText(turn.join(''));
    turn = null;
    if (!line) return;
    speech.stop(); // one voice at a time
    speech.speak(line);
    spokeAt = Date.now();
    log.info('listen: talk-back', line.length, 'chars');
  }
});

function python() {
  const p = settings.get('listenPython') || '~/agent-workspace/tools/stt-venv/bin/python';
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

function setIndicator(on) {
  emit({ type: 'watching', source: 'mic', on });
}

function heard(words, lang) {
  // with echo cancel the mic never hears Wall-e's own voice, so a line with its name in it cannot come back
  const d = L.decide(words, speech.speaking(), speech.echoCancelled() ? '' : speech.speaking(ECHO_MS));
  if (d.type === 'echo' || d.type === 'nothing') { log.info('listen: ignored', d.type); return; }
  if (d.type === 'hush' || d.hush) speech.stop();
  log.info('listen: heard', d.type);
  if (d.type === 'hush') return;
  showChat();
  heardAt = Date.now();
  if (d.type === 'wake') emit({ type: 'text', text: L.MSG.wake(followSeconds() > 0) });
  else emit({ type: 'heard', text: d.text, lang });
}

const followSeconds = () => Number(settings.get('listenFollowUpSeconds') ?? 60);

// The conversation window (listen-lib convoWindow). A spoken answer still playing keeps it open until it ends.
function followWindow() {
  const playing = spokeAt && speech.speaking();
  const answered = playing ? Date.now() : (spokeAt && speech.lastEnded() >= spokeAt ? speech.lastEnded() : 0);
  return L.convoWindow(heardAt, answered, followSeconds());
}

function followed(h, lang) {
  if (!h) return;
  const barged = h.at === bargedAt;
  if (barged) bargedAt = 0;
  const own = L.ownVoice(h.at, { speaking: speech.speaking(), started: speech.lastStarted(), ended: speech.lastEnded(),
    echo: speech.echoCancelled() });
  if (!barged && own) return; // Wall-e heard itself on the speakers
  const d = L.followUp(h, barged ? { from: h.at, to: h.at } : followWindow());
  if (d.type === 'nothing') return; // talk in the room, not for Wall-e; the words are not logged
  log.info('listen: follow-up', d.type);
  if (d.type === 'close') { heardAt = 0; spokeAt = 0; emit({ type: 'text', text: L.MSG.closed }); return; }
  heardAt = Date.now(); // every phrase starts the count again
  showChat();
  emit({ type: 'heard', text: d.text, lang });
}

// Mark started talking while Wall-e speaks: stop the voice now, not after he has finished his sentence.
function barge(at) {
  if (!speech.speaking() || !speech.echoCancelled()) return;
  speech.stop();
  bargedAt = at;
  log.info('listen: barge-in');
}

// Returns the line for the chat.
function start() {
  if (child) return L.MSG.already;
  const py = python();
  if (!fs.existsSync(py)) return L.MSG.missing(py);
  if (!P.commandExists('pw-record')) return L.MSG.missing('pw-record');
  stopping = false;
  let err = '';
  const level = Number(settings.get('listenBargeLevel') ?? 1000);
  const args = level > 0 && echoCancel.on() ? ['--source', echoCancel.SOURCE, '--barge', String(level)] : [];
  const langs = String(settings.get('listenLanguages') ?? 'en,tl').replace(/\s+/g, '');
  if (/^[a-z]{2,3}(?:,[a-z]{2,3})*$/.test(langs)) args.push('--langs', langs);
  const c = spawn(py, ['-I', '-u', SCRIPT, 'wake', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child = c;
  try { os.setPriority(c.pid, 10); } catch { /* keep normal priority */ }
  c.stderr.on('data', (d) => { err = (err + d).slice(-300); });
  readline.createInterface({ input: c.stdout }).on('line', (line) => {
    const at = L.parseVoice(line);
    if (at !== null) { barge(at); return; }
    const words = L.parseLine(line);
    if (words !== null) { spokeAt = 0; bargedAt = 0; heard(words, L.lineLang(line)); return; }
    followed(L.parseHeard(line), L.lineLang(line));
  });
  const ended = (why) => {
    if (child !== c) return;
    child = null;
    echoCancel.off();
    setIndicator(false);
    if (stopping || state.quitting) return;
    const tail = String(why || '').trim().split('\n').pop();
    log.warn('listen: stopped by itself:', tail);
    emit({ type: 'text', text: L.MSG.died(tail) });
  };
  c.on('error', (e) => ended(e.message));
  c.on('close', (code) => ended(err || `exit ${code}`));
  setIndicator(true);
  log.info('listen: started');
  return L.MSG.started;
}

function stop() {
  if (!child) return false;
  stopping = true;
  heardAt = 0;
  try { child.kill(); } catch { /* already gone */ }
  child = null;
  echoCancel.off();
  setIndicator(false);
  log.info('listen: stopped');
  return true;
}

function handle(cmd) {
  if (cmd.type === 'start') {
    return start();
  }
  if (cmd.type === 'stop') {
    return stop() ? L.MSG.stopped : L.MSG.notOn;
  }
  if (cmd.type === 'talk') {
    settings.update({ listenTalkBack: cmd.on });
    return L.MSG.talk(cmd.on);
  }
  return child ? L.MSG.on : L.MSG.off;
}

module.exports = { start, stop, handle, beginTurn, cancelTurn };
