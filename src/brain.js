'use strict';
// Universal Brain: shared conversation memory across all CLIs, agents, and models.
// Pure Node.js (no Electron) so it can be unit-tested directly.
const fs = require('fs');
const path = require('path');

const BRAIN_FILE = process.env.WALLE_BRAIN_PATH
  || path.join(__dirname, '..', 'brain.json');

const MAX_TURNS = 100;
const MAX_TURN_CHARS = 3000;
const DEFAULT_CONTEXT_TURNS = 20;
const DEFAULT_CONTEXT_CHARS = 12000;

function defaultBrain() {
  return {
    version: 1,
    nextSeq: 1,
    turns: [],
    agentCursor: {},
    facts: [],
  };
}

function getBrainFile() {
  return BRAIN_FILE;
}

function normalizeBrain(raw) {
  const base = defaultBrain();
  if (!raw || typeof raw !== 'object') return base;
  const turns = Array.isArray(raw.turns)
    ? raw.turns.filter((t) => t && typeof t.text === 'string' && typeof t.seq === 'number')
    : [];
  const maxSeq = turns.reduce((m, t) => Math.max(m, t.seq), 0);
  const nextSeq = typeof raw.nextSeq === 'number' && raw.nextSeq > maxSeq ? raw.nextSeq : maxSeq + 1;
  const agentCursor = raw.agentCursor && typeof raw.agentCursor === 'object' ? { ...raw.agentCursor } : {};
  const facts = Array.isArray(raw.facts) ? raw.facts.filter((f) => typeof f === 'string' && f.trim()) : [];
  return { version: 1, nextSeq, turns, agentCursor, facts };
}

function loadBrain(filePath = BRAIN_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return normalizeBrain(parsed);
    }
  } catch {
    // fallback to fresh brain on read/parse error
  }
  return defaultBrain();
}

function saveBrain(data, filePath = BRAIN_FILE) {
  const clean = normalizeBrain(data);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(clean, null, 2), 'utf8');
  } catch {
    // ignore filesystem write errors
  }
  return clean;
}

function trimText(text, maxLen = MAX_TURN_CHARS) {
  const s = String(text || '').trim();
  if (!s) return '';
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 3).trimEnd() + '...';
}

function recordExchange({ agent = 'unknown', mode = 'chat', userText = '', assistantText = '', imageCount = 0 } = {}, filePath = BRAIN_FILE) {
  const brain = loadBrain(filePath);
  const now = Date.now();
  const uText = trimText(userText || (imageCount > 0 ? `[Sent ${imageCount} screenshot(s)]` : ''));
  const aText = trimText(assistantText);

  if (uText) {
    brain.turns.push({
      seq: brain.nextSeq++,
      ts: now,
      role: 'user',
      agent,
      mode,
      text: uText,
      images: imageCount || 0,
    });
  }

  if (aText) {
    brain.turns.push({
      seq: brain.nextSeq++,
      ts: Date.now(),
      role: 'assistant',
      agent,
      mode,
      text: aText,
    });
  }

  if (brain.turns.length > MAX_TURNS) {
    brain.turns = brain.turns.slice(-MAX_TURNS);
  }

  const latestSeq = brain.turns.length ? brain.turns[brain.turns.length - 1].seq : brain.nextSeq - 1;
  if (agent) brain.agentCursor[agent] = latestSeq;

  return saveBrain(brain, filePath);
}

function addFact(fact, filePath = BRAIN_FILE) {
  const clean = trimText(fact, 500);
  const brain = loadBrain(filePath);
  if (clean && !brain.facts.includes(clean)) {
    brain.facts.push(clean);
    saveBrain(brain, filePath);
  }
  return brain;
}

function clearActiveConversation(filePath = BRAIN_FILE) {
  const brain = loadBrain(filePath);
  brain.turns = [];
  brain.agentCursor = {};
  return saveBrain(brain, filePath);
}

function buildContextPrompt(
  agentId,
  { isFreshSession = false, maxTurns = DEFAULT_CONTEXT_TURNS, maxChars = DEFAULT_CONTEXT_CHARS } = {},
  filePath = BRAIN_FILE,
) {
  const brain = loadBrain(filePath);
  const sections = [];

  if (brain.facts.length) {
    sections.push('Long-term remembered facts:\n' + brain.facts.map((f) => `- ${f}`).join('\n'));
  }

  const seenSeq = typeof brain.agentCursor[agentId] === 'number' ? brain.agentCursor[agentId] : 0;
  const candidateTurns = (isFreshSession || seenSeq === 0)
    ? brain.turns
    : brain.turns.filter((t) => t.seq > seenSeq);

  if (candidateTurns.length) {
    const recent = candidateTurns.slice(-maxTurns);
    const lines = [];
    let totalChars = 0;

    // Walk backwards so we always keep the most recent turns within the char budget.
    for (let i = recent.length - 1; i >= 0; i--) {
      const t = recent[i];
      const speaker = t.role === 'user' ? 'User' : `LOQ (via ${t.agent || 'agent'})`;
      const imgNote = t.role === 'user' && t.images ? ` [attached ${t.images} screenshot(s)]` : '';
      const line = `${speaker}${imgNote}: ${t.text}`;
      if (lines.length > 0 && totalChars + line.length + 1 > maxChars) break;
      lines.unshift(line);
      totalChars += line.length + 1;
    }

    if (lines.length) {
      sections.push(
        'Shared conversation memory (universal brain across all CLIs/agents — continue seamlessly from this context without repeating it):\n'
        + lines.join('\n'),
      );
    }
  }

  return sections.join('\n\n');
}

module.exports = {
  getBrainFile,
  loadBrain,
  saveBrain,
  recordExchange,
  addFact,
  clearActiveConversation,
  buildContextPrompt,
};
