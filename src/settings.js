'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const P = require('./platform');

const STYLE_PROMPT = 'Reply like a friendly human in plain, natural conversation. Do not use markdown: no asterisks, '
  + 'no bold or italics, no headings, no tables. Keep it short. Add an emoji now and then to show a reaction '
  + '(for example \u{1F60A} \u{1F44D} \u{1F62E} \u{1F605}), but no more than one or two. '
  + 'Commands and code may go in backticks.';

// LOQ desktop assistant: only the floating button, the chat, snips and the agents. Everything here can be overridden in settings.json.
const DEFAULTS = {
  hotkey: 'Control+Alt+S',
  chatWidth: 420,
  chatHeight: 620,
  // Which agent each mode switches to (the Agent box can still be changed by hand afterwards).
  modeAgents: { chat: 'claude', research: 'agy', run: 'claude' },
  snipRetentionHours: 24,
  // Replies get slow as a conversation grows, so past this size the next message starts a fresh conversation. 0 = never.
  chatFreshAtTokens: 80000,
  skipPromptWarning: false, // true: never show the "turn off permission prompts" dialog
  selectedAgent: 'agy:gemini-4-neon-medium',
  enabledSkills: [],
  loqAutoFix: true,
  loqNotifyOnComplete: true,
  errorBridgePort: 47821,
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
  if (key === 'modeAgents') {
    const fallback = P.commandExists('claude') ? 'claude' : 'agy';
    const defaults = { chat: fallback, research: 'agy', run: fallback };
    return { ...defaults, ...(v || {}) };
  }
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
