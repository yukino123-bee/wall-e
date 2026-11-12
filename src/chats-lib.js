'use strict';
// "what did you tell me about git pull?" searches Mark's past chats with the agent. Claude Code keeps every chat as a
// .jsonl transcript under ~/.claude/projects/<working folder>; pressing New starts a new file but the old ones stay.
// Plain fs, no Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SHOW = 3; // answers shown
const AGENT_SHOW = 8; // answers the agent gets from chats-search.js
const MAX_FILES = 200; // newest transcripts searched

// Claude Code names the folder after the working folder with every other character turned into "-".
const transcriptDir = (workdir, home = os.homedir()) => path.join(home, '.claude', 'projects', workdir.replace(/[^a-zA-Z0-9]/g, '-'));

const ASK = /^(?:(?:so|and|hey|ok(?:ay)?),?\s+)?(?:what (?:did|have) (?:you|we) (?:tell|told|say|said|explain(?:ed)?|answer(?:ed)?)(?: (?:me|to me))? (?:about|on|regarding)|(?:search|find|look) (?:in |through )?(?:my|our) (?:old |past )?(?:chats?|conversations?) (?:for|about)|did we (?:talk|chat) about)\s+(.+?)\s*[?.!]*$/i;
const parseCommand = (text) => { const m = ASK.exec(String(text).trim()); return m ? m[1] : null; };

const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'how', 'what', 'with', 'you', 'your', 'my', 'me', 'to', 'of', 'a', 'an', 'in', 'on', 'it', 'is', 'do', 'again', 'earlier', 'before', 'yesterday', 'last', 'time']);
const words = (q) => q.toLowerCase().split(/[^a-z0-9#+.]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => (w.length >= 2 || /\d/.test(w)) && !STOP.has(w));
const esc = (w) => w.replace(/[.+#]/g, '\\$&');
// Whole words only, so "cat" does not match "application".
const wordRe = (w) => new RegExp(`(?:^|[^a-z0-9])${esc(w)}(?![a-z0-9])`, 'i');

// Mark's own words from a prompt the app sent: the app's rules come first and his message is the last block.
// shortcut: a message Mark typed with blank lines keeps only its last paragraph; good enough for search.
function markText(prompt) {
  if (typeof prompt !== 'string' || !prompt.includes('Mode: ')) return null; // not a chat from the app (self-upgrade, research)
  let t = prompt.split('\n\nScreenshots of my screen')[0].split('My message:\n').pop();
  t = t.slice(t.lastIndexOf('\n\n') + 1).trim();
  return t.replace(/^Focus on these skills for this: [^]*?\. Use them where they help\.\s*/, '').trim() || null;
}

// The chat turns in one transcript: Mark's message and the agent's last text reply to it.
function turns(jsonl) {
  const out = [];
  let cur = null;
  for (const line of jsonl.split('\n')) {
    // Most lines are tool calls and results; only parse the two kinds that matter.
    if (!line.includes('"type":"user"') && !line.includes('"type":"text"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    const c = o.message && o.message.content;
    if (o.type === 'user' && typeof c === 'string') {
      const ask = markText(c);
      cur = ask ? { at: Date.parse(o.timestamp) || 0, ask, answer: '' } : null;
      if (cur) out.push(cur);
    } else if (o.type === 'assistant' && cur && Array.isArray(c)) {
      const text = c.filter((b) => b.type === 'text' && b.text.trim()).map((b) => b.text.trim()).pop();
      if (text) cur.answer = text;
    }
  }
  return out.filter((t) => t.answer);
}

const clip = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '...' : s);

// Parsed turns per transcript, kept until the file changes, so only the first search reads all of them.
// shortcut: that first search reads ~160 MB synchronously (~1.5 s, UI waits); move to a worker if the chats grow a lot.
const cache = new Map();
function fileTurns(p, mtime) {
  const c = cache.get(p);
  if (c && c.mtime === mtime) return c.turns;
  let list = [];
  try { list = turns(fs.readFileSync(p, 'utf8')).map((t) => ({ ...t, answer: t.answer.slice(0, 2000) })); } catch { /* unreadable */ }
  cache.set(p, { mtime, turns: list });
  return list;
}

// Every search word must be in the question or the answer; turns with the exact phrase come first, then newest.
function search(dir, query, limit = SHOW) {
  const want = words(query).map(wordRe);
  if (!want.length) return [];
  const phrase = wordRe(query.toLowerCase().replace(/^(?:the|my|our)\s+/, ''));
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      .map((f) => { const p = path.join(dir, f); return { p, t: fs.statSync(p).mtimeMs }; })
      .sort((a, b) => b.t - a.t).slice(0, MAX_FILES);
  } catch { return []; }
  const hits = [];
  for (const { p, t } of files) {
    for (const turn of fileTurns(p, t)) {
      const hay = turn.ask + ' ' + turn.answer;
      if (want.every((re) => re.test(hay))) hits.push({ ...turn, exact: phrase.test(hay) });
    }
  }
  return hits.sort((a, b) => (b.exact - a.exact) || (b.at - a.at)).slice(0, limit);
}

function reply(query, hits, answerLen = 600) {
  if (!hits.length) return `I found nothing about "${query}" in our past chats. Try fewer or other words, like one name or command.`;
  const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `Here is what I found about "${query}" in our past chats, best match first:\n\n`
    + hits.map((h) => `${when(h.at)}, you asked: "${clip(h.ask, 120)}"\nI said: ${clip(h.answer, answerLen)}`).join('\n\n');
}

// Told to the chat agent in every message, so "what did we fix last night?" or "do it like last time" works after New too.
const agentNote = (script, dir) => 'You can search our past chats, also the ones from before I pressed New: run '
  + `\`node ${JSON.stringify(script)} ${JSON.stringify(dir)} <a few words>\` (for example a project name or a command); it prints my matching questions `
  + `and your answers with their dates, best match first, up to ${AGENT_SHOW}. Use it when I refer to something we did or said before that you do not see in this conversation.`;

// When src/cli.js starts a fresh conversation because the old one got long, the first message carries the last few turns,
// so "do that" or "make it bigger" still makes sense.
function carryNote(list, n = 3) {
  const last = list.slice(-n);
  if (!last.length) return '';
  return 'Our earlier conversation got long, so this is a fresh one to keep your replies fast. The last things we said there, oldest first: '
    + last.map((t) => `I asked: "${clip(t.ask, 300)}" You said: "${clip(t.answer, 600)}"`).join(' ')
    + ' When I refer to one of these, answer from it straight away without searching; search our past chats only for older things.';
}

module.exports = { transcriptDir, parseCommand, markText, turns, search, reply, words, agentNote, carryNote, AGENT_SHOW };
