'use strict';
// Flashcards for backend study: "add card: what does ACID stand for => atomicity, ...", then "quiz me". A card you get
// right comes back less often (1, 2, 4, 7, then 14 days); a wrong one comes back at once. Pure functions here; the
// file and the quiz state are in cards.js. No Electron.

const MAX_TEXT = 300; // characters for the question and for the answer
const MAX_BOX = 5;
const DAY = 86400000;
const HOUR = 3600000;
const INTERVAL_DAYS = [0, 1, 2, 4, 7, 14]; // index is the box (1 to 5)

const ADD = /^(?:please\s+)?(?:(?:add|new|make)\s+(?:a\s+)?(?:flash\s?)?card|flash\s?card)\s*:?\s+(.*)$/i;
const SPLIT = /^(.*?)\s*(?:=>|\s\|\s)\s*(.*)$/;
const QUIZ = /^(?:please\s+)?(?:quiz\s+me|test\s+me|drill\s+me|next\s+card|flash\s?cards?)(?:,?\s*please)?\s*[?.!]?$/i;
const REVEAL = /^(?:show\s+(?:me\s+)?the\s+answer|show\s+answer|reveal|answer)\s*[?.!]?$/i;
const RIGHT = /^(?:right|correct|got\s+it|i\s+knew\s+it)\s*[?.!]?$/i;
const WRONG = /^(?:wrong|incorrect|i\s+missed\s+it|missed\s+it)\s*[?.!]?$/i;
const STOP = /^(?:stop|end)\s+(?:the\s+)?quiz\s*[?.!]?$/i;
// "make a card from that", "turn that into flashcards", "card that": the agent writes cards from the last question.
const FROM_LAST = /^(?:please\s+)?(?:(?:make|turn|save|add|put)\s+(?:that|this|it)\s+(?:into|as|in)\s+(?:a\s+)?(?:flash\s?)?cards?|(?:make|add|create|save)\s+(?:a\s+)?(?:flash\s?)?cards?\s+(?:from|of|out\s+of|for)\s+(?:that|this|it|the\s+last\s+(?:one|question|snip|answer))|(?:flash\s?)?card\s+(?:that|this|it))(?:,?\s*please)?\s*[?.!]?$/i;
const CARD_LINE = /^\s*(?:[-*]\s*)?\**CARD:\**\s*(.+?)\s*=>\s*(.+?)\s*$/i;
const MAX_FROM_REPLY = 5;
const FROM_LAST_PROMPT = 'Turn the last question we talked about (for example the one in my last screenshot) and its right '
  + 'answer into a study flashcard. If it held several questions, make one card each, up to 5. Reply with only one line '
  + 'per card, exactly like this: CARD: short question => short answer. Keep each part under 200 characters and put no '
  + '=> inside them. If there is no question to use, reply with: NONE';
const LIST = /^(?:how\s+many\s+(?:flash\s?)?cards(?:\s+do\s+i\s+have)?|my\s+cards|list\s+(?:my\s+)?cards)\s*[?.!]?$/i;

// Reads one chat message. "show answer", "right", "wrong" and "stop quiz" only count while a quiz is open (inQuiz),
// so "yes" or "right" in an ordinary chat still goes to the agent. Anything else returns null.
function parseCommand(text, inQuiz = false) {
  const t = String(text || '').trim();
  if (FROM_LAST.test(t)) return { type: 'fromLast' };
  const add = ADD.exec(t);
  if (add) {
    const parts = SPLIT.exec(add[1].trim());
    const front = parts ? parts[1].replace(/\s+/g, ' ').trim() : '';
    const back = parts ? parts[2].replace(/\s+/g, ' ').trim() : '';
    if (!front || !back) return { type: 'bad', reason: 'Please write it as "add card: question => answer", with both parts.' };
    return { type: 'add', front: front.slice(0, MAX_TEXT), back: back.slice(0, MAX_TEXT) };
  }
  if (QUIZ.test(t)) return { type: 'quiz' };
  if (LIST.test(t)) return { type: 'list' };
  if (inQuiz) {
    if (REVEAL.test(t)) return { type: 'reveal' };
    if (RIGHT.test(t)) return { type: 'grade', ok: true };
    if (WRONG.test(t)) return { type: 'grade', ok: false };
    if (STOP.test(t)) return { type: 'stop' };
  }
  return null;
}

// A new card, due straight away.
function makeCard(front, back, now = Date.now()) {
  return { id: now.toString(36) + Math.random().toString(36).slice(2, 8), front, back, box: 1, due: now };
}

// The card after an answer: right moves it up a box (longer wait), wrong sends it back to box 1, due now.
function afterAnswer(card, ok, now = Date.now()) {
  if (!ok) return { ...card, box: 1, due: now };
  const box = Math.min(card.box + 1, MAX_BOX);
  return { ...card, box, due: now + INTERVAL_DAYS[box] * DAY };
}

// The card that is due for longest (earliest due time, then the lowest box), or null when none is due.
function nextDue(cards, now = Date.now()) {
  const due = cards.filter((c) => c.due <= now);
  if (!due.length) return null;
  return due.sort((a, b) => (a.due - b.due) || (a.box - b.box))[0];
}

// Keeps only well-formed saved cards (the file is read back at launch).
function valid(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((c) => c && typeof c.id === 'string' && typeof c.front === 'string' && typeof c.back === 'string'
    && c.front.trim() && c.back.trim() && Number.isFinite(c.due))
    .map((c) => ({
      id: c.id,
      front: c.front.slice(0, MAX_TEXT),
      back: c.back.slice(0, MAX_TEXT),
      box: Math.min(MAX_BOX, Math.max(1, Math.round(Number(c.box) || 1))),
      due: c.due,
    }));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function question(card) {
  return `Question: ${card.front}\nSay "show answer" when you are ready.`;
}

function answer(card) {
  return `Answer: ${card.back}\nSay "right" or "wrong".`;
}

function listing(cards, now = Date.now()) {
  if (!cards.length) return 'You have no cards yet. Say "add card: question => answer" to make one.';
  const due = cards.filter((c) => c.due <= now).length;
  return `You have ${plural(cards.length, 'card')}, ${due} due now. Say "quiz me" to start.`;
}

// The cards in an agent reply to FROM_LAST_PROMPT: lines "CARD: question => answer", at most 5.
function cardsFromReply(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = CARD_LINE.exec(line);
    const front = m ? m[1].replace(/\s+/g, ' ').trim() : '';
    const back = m ? m[2].replace(/\*+$/, '').replace(/\s+/g, ' ').trim() : '';
    if (front && back) out.push({ front: front.slice(0, MAX_TEXT), back: back.slice(0, MAX_TEXT) });
    if (out.length >= MAX_FROM_REPLY) break;
  }
  return out;
}

// Shown when a quiz finds nothing due: says when the next card comes back.
function nothingDue(cards, now = Date.now()) {
  if (!cards.length) return listing(cards, now);
  const next = Math.min(...cards.map((c) => c.due));
  const wait = next - now;
  const when = wait < 2 * DAY ? `in about ${plural(Math.max(1, Math.round(wait / HOUR)), 'hour')}` : `in ${plural(Math.round(wait / DAY), 'day')}`;
  return `No cards are due now. The next one comes back ${when}.`;
}

module.exports = { MAX_TEXT, FROM_LAST_PROMPT, parseCommand, cardsFromReply, makeCard, afterAnswer, nextDue, valid, question, answer, listing, nothingDue };
