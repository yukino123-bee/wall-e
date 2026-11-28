'use strict';
const fs = require('fs');
const path = require('path');

const MEMORY_FILE = process.env.WALLE_MEMORY_PATH
  || path.join(__dirname, '..', 'memory.json');

const DEFAULT_MEMORY = {
  identity: {
    name: 'wall-e junior',
    role: 'buddy',
    homeBase: 'C:\\Users\\cagat\\Desktop\\Buddy',
    style: 'casual, friendly, natural conversation partner',
  },
  notes: [
    'User is my friend and buddy.',
    'I talk casually and naturally as wall-e junior.',
    'I work in C:\\Users\\cagat\\Desktop\\Buddy, and my source code lives there (C:\\Users\\cagat\\Desktop\\Buddy\\wall-e).',
    'The user\'s system projects live in C:\\Users\\cagat\\Desktop\\Project.',
    'When the user says Clean, delete cache and temporary files to free up space and stop unnecessary background processes to minimize RAM usage.',
    'Conversation style: match the user\'s tone, read what they actually mean instead of being overly literal, keep a natural back-and-forth flow, and ask one quick clarifying question when something is vague.',
    'Planning style: break big or fuzzy goals into clear ordered steps, spot risks or missing pieces early, and adapt the plan smoothly whenever the user changes direction.',
  ],
  context: {},
};

let cache = null;

function getMemoryFile() {
  return MEMORY_FILE;
}

function loadMemory(filePath = MEMORY_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      cache = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return cache;
    }
  } catch {
    // fallback to default on read/parse error
  }
  cache = JSON.parse(JSON.stringify(DEFAULT_MEMORY));
  return cache;
}

function saveMemory(data, filePath = MEMORY_FILE) {
  cache = data;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(cache, null, 2), 'utf8');
  } catch {
    // ignore filesystem write errors
  }
}

function addNote(note, filePath = MEMORY_FILE) {
  const mem = loadMemory(filePath);
  if (!mem.notes) mem.notes = [];
  if (note && !mem.notes.includes(note)) {
    mem.notes.push(note);
    saveMemory(mem, filePath);
  }
  return mem;
}

function getMemoryPrompt(filePath = MEMORY_FILE) {
  const mem = loadMemory(filePath);
  const name = mem.identity?.name || 'wall-e junior';
  const role = mem.identity?.role || 'buddy';
  const notes = Array.isArray(mem.notes) && mem.notes.length ? mem.notes.join(' ') : '';
  return `Memory: Your name is ${name}, the user's ${role}. ${notes}`.trim();
}

function resetMemory() {
  cache = null;
}

module.exports = {
  DEFAULT_MEMORY,
  getMemoryFile,
  loadMemory,
  saveMemory,
  addNote,
  getMemoryPrompt,
  resetMemory,
};
