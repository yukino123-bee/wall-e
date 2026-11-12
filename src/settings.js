'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const STYLE_PROMPT = 'Reply like a friendly human in plain, natural conversation. Do not use markdown: no asterisks, '
  + 'no bold or italics, no headings, no tables. Keep it short. Add an emoji now and then to show a reaction '
  + '(for example \u{1F60A} \u{1F44D} \u{1F62E} \u{1F605}), but no more than one or two. '
  + 'Commands and code may go in backticks.';

// Everything here can be overridden in settings.json (in the app's userData folder).
const DEFAULTS = {
  hotkey: 'Control+Alt+S',
  controlStopKey: 'Control+Alt+Shift+Escape', // emergency stop for computer control, works while another window has focus
  operateModel: 'sonnet', // the model that looks at the screen and picks each step for "operate: <task>"
  operatePreviewMs: 600, // operate: shows a ring where it is about to click for this long first (0 = off)
  pointSeconds: 6, // how long the ring stays for "show me where ..."
  watchScreenHours: 4, // "watch my screen" stops by itself after this long
  watchScreenPictures: true, // "watch my screen" uses a live view and the model when window names cannot be read
  watchScreenModel: 'haiku', // the model that says in one line what Mark is doing, in picture mode
  watchScreenDescribeSeconds: 120, // picture mode asks the model at most this often, and only when the screen changed
  screenAlertModel: 'haiku', // the model that checks the live screen for "tell me when ... shows on my screen"
  screenAlertHours: 2, // a screen alert stops looking after this long
  chatWidth: 400,
  chatHeight: 580,
  // Which agent each mode switches to (the Agent box can still be changed by hand afterwards).
  modeAgents: { chat: 'claude', research: 'agy', run: 'claude', video: 'claude' },
  snipRetentionHours: 24,
  // Self-upgrade: the agent studies Wall-e and proposes changes in the chat panel. It decides when to run next;
  // evolveMinGapMinutes only stops it from running back to back.
  evolve: true,
  evolveMinGapMinutes: 5,
  // What the self-upgrade runs work towards. Every idea has to serve one of these. Edit them in settings.json.
  evolveAgent: 'claude-opus', // agent id (agents.json) that does the self-upgrade runs
  evolveGoals: [
    'Become a personal assistant for Mark, like Jarvis: remember him (his projects, habits and preferences) and use that next time.',
    'Watch things in the background and tell Mark what matters, such as a finished render, a failing build or a full disk, without being asked.',
    'Make replies always faster: measure the time from sending a message to the first words and cut it, without making answers worse.',
    'Research which programming languages and tools (for example Python for helper scripts and automation) would make Wall-e faster, more capable and more automatic, and use them where they are clearly better.',
    'Do Mark\'s computer tasks for him, and always ask first before anything that cannot be undone, spends money or reaches other people.',
    'Operate the computer for Mark when he asks: move the mouse, click, type, open his browser, search in the search box and use any app, step by step, by looking at the screen. Build it in safe steps (mouse and keyboard control, then browser opening and searching, then clicking what he asks for), keep an emergency stop (a hotkey and a Stop button that end control at once), tell him in the chat what it is about to do, and ask first before anything that cannot be undone, spends money, sends messages to people or types passwords.',
    'TOP PRIORITY (Mark\'s order 2026-10-28): watch the screen live and operate the computer alone on a task Mark gives in the chat: read the screen, decide the next step, act, look again, repeat until done or until Mark says stop. Approve the task once, show each step in the chat, keep every stop (word, hotkey, button, New), ask before anything irreversible, and only start from Mark\'s own chat message.',
    'Keep Mark\'s daily plan: store it, remind him what is next during the day, and ask in the evening what got done.',
    'Reminders and timers: when Mark says "remind me in 20 minutes to ...", show a card in the chat at that time, handled by the app itself.',
    'After each session keep a short recap, and when Mark comes back tell him where he left off.',
    'Clipboard help: when Mark says "fix what I copied" or "summarize this", act on the clipboard text.',
    'Tell Mark when a long download, test run or video render finishes or fails.',
    'Remember dates Mark mentions (exams, deadlines) and warn him the day before.',
    'Quiet hours: only interrupt with cards when it matters, and save the rest for when Mark opens the chat.',
    'Keep a history of battery health, temperature and disk use, and warn when something gets worse over days.',
    'Let Mark change the speaking speed and pauses from the chat, without editing code (src/speech.js).',
  ],
  // On every launch: check internet, battery, device, CPU and time, say it, and ask for today's plan.
  startupBrief: true,
  startupSpeak: true,
  // The spoken voice, changed from the chat ("speak slower", "longer pauses"): Piper length scale and pause in seconds.
  speechLengthScale: 1.1,
  speechSentenceSilence: 0.35,
  // Voice commands: "start listening" turns the mic on for "Hey Wall-e, ..." (src/listen.js); it never turns on by itself at launch.
  listenTalkBack: true, // answers to "Hey Wall-e, ..." are also said out loud (short); "text only" turns it off
  listenFollowUpSeconds: 60, // after "Hey Wall-e, ..." (or its spoken answer) Mark can keep talking without it this long; 0 = off
  // Talking over a spoken answer stops it (barge-in, through PipeWire echo cancel): how loud a voice on the cleaned mic
  // must be, in the same units as listen.py; raise it if Wall-e stops by itself, lower it if it does not hear you. 0 = off.
  listenBargeLevel: 1000,
  listenLanguages: 'en,tl', // the languages Mark speaks; a voice request in one that is not English is answered in it. '' = any
  listenPython: '', // empty = ~/agent-workspace/tools/stt-venv/bin/python (faster-whisper)
  // Background watcher: tells Mark in the chat when the disk is nearly full.
  watchDisk: true,
  watchMinutes: 10,
  // Download alerts: tells Mark when a long download in the Downloads folder finishes, fails or gets stuck.
  downloadAlerts: true,
  // During a task Mark sent, the agent may ask for a screenshot of his screen (src/look.js), up to 5 per task, each shown in the chat.
  agentLook: true,
  // Replies get slow as a conversation grows (12-30 s at 200K tokens, 5 s fresh), so past this size the next message starts a
  // fresh conversation that carries the last 3 exchanges (src/cli.js). 0 = never.
  chatFreshAtTokens: 80000,
  // After Mark allows it once per task in the chat, the agent may also click, type and scroll (src/look.js), up to 20 steps.
  agentAct: true,
  // Once a day after this hour an agent gathers video-editing techniques, skills and free materials (src/study.js).
  videoStudy: true,
  videoStudyHour: 9,
  videoStudyAgent: 'claude', // agent id (agents.json) that does the web research
  // Apps installed from GitHub releases (src/app-update.js): checked once a day, "update <name>" installs the newest.
  // asset = how the release file name ends. Empty list = off.
  appUpdates: [{ name: 'Concat', repo: 'jub0t/Concat', file: '~/.local/share/concat/Concat.AppImage', asset: '-x86_64.AppImage' }],
  batteryAlerts: true, // say in the chat at 20, 10 and 5 percent when on battery power
  downloadsDir: '', // empty = the system Downloads folder
  // Battery health, temperature and disk use, noted once an hour; Mark is told when one gets worse over days.
  healthHistory: true,
  healthHistoryDays: 45,
  // Folders searched for Mark's git projects ("what are my projects?"). Empty = the home folder. Read-only.
  projectRoots: [],
  // New mail: path of a local Maildir folder (its new/ part is watched). Empty = off. No login, read-only.
  mailDir: '',
  mailMinutes: 2,
  // Network failover (Linux, NetworkManager): switch to another saved network when the internet is gone or too slow.
  netFailover: true,
  netSlowMs: 1500, // a check slower than this counts as slow
  netCheckSeconds: 15,
  netFailChecks: 3, // this many bad checks in a row before acting
  skipPromptWarning: false, // true: never show the "turn off permission prompts" dialog
  stylePrompt: STYLE_PROMPT,
};

function file() { return path.join(app.getPath('userData'), 'settings.json'); }

let cache = null;
function stored() {
  if (!cache) {
    try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch { cache = {}; }
  }
  return cache;
}

function get(key) {
  const v = stored()[key];
  // An older settings.json can hold a partial modeAgents; fill the missing modes from the defaults.
  if (key === 'modeAgents') return { ...DEFAULTS.modeAgents, ...(v || {}) };
  return v === undefined ? DEFAULTS[key] : v;
}

function update(patch) {
  // Re-read first, so a hand edit of settings.json (by Mark or the agent) is not overwritten; a broken file keeps the cache.
  try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')) || cache; } catch { /* missing or broken: keep what we have */ }
  cache = { ...stored(), ...patch };
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(cache, null, 2));
}

module.exports = { get, update, stored, DEFAULTS };
