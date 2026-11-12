'use strict';
// Flashcards Mark makes in the chat ("add card: ... => ..."). Saved in cards.json in the app's data folder, so they
// survive a restart. The open quiz (which card is asked, and whether its answer is shown) is kept in memory only.
// Pure functions are in cards-lib.js.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./cards-lib');
const log = require('./log');

let cards = [];
let loaded = false;
let quiz = null; // { id, revealed } while a quiz is open

const file = () => path.join(app.getPath('userData'), 'cards.json');

function load() {
  if (loaded) return;
  loaded = true;
  try { cards = L.valid(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch { cards = []; }
}

function save() {
  try { fs.writeFileSync(file(), JSON.stringify(cards, null, 2)); } catch (err) { log.error('cards: could not save:', err.message); }
}

function add(front, back) {
  load();
  const card = L.makeCard(front, back);
  cards.push(card);
  save();
  return card;
}

function all() {
  load();
  return cards.slice();
}

function inQuiz() {
  return quiz !== null;
}

// Opens the quiz on the card due for longest, or returns null when nothing is due.
function nextCard(now = Date.now()) {
  load();
  const card = L.nextDue(cards, now);
  quiz = card ? { id: card.id, revealed: false } : null;
  return card;
}

function current() {
  return quiz ? cards.find((c) => c.id === quiz.id) || null : null;
}

// Shows the answer to the open question.
function reveal() {
  const card = current();
  if (card) quiz = { ...quiz, revealed: true };
  return card;
}

// Records a right or wrong answer for the open card, once its answer is shown, and closes that question.
function grade(ok, now = Date.now()) {
  const card = current();
  if (!card || !quiz.revealed) return null;
  cards = cards.map((c) => (c.id === card.id ? L.afterAnswer(c, ok, now) : c));
  quiz = null;
  save();
  return cards.find((c) => c.id === card.id);
}

function endQuiz() {
  quiz = null;
}

module.exports = { add, all, inQuiz, nextCard, current, reveal, grade, endQuiz };
