'use strict';
// Daily video-editing study: once a day an agent searches the web for editing techniques, skills and free materials
// and writes them to <workspace>/video-research/YYYY-MM-DD.md. Pure functions, no Electron.

const FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/;
const MAX_SHOW = 1800; // characters of the newest findings shown in the chat

const pad = (n) => String(n).padStart(2, '0');
const dayName = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`;

// Findings files, newest first.
const findings = (names) => names.filter((n) => FILE_RE.test(n)).sort().reverse();

// Due once the study hour has passed and today has no file yet. A failed try waits retryMs before the next one.
function due(names, now, hour, lastTry, retryMs) {
  const d = new Date(now);
  if (d.getHours() < hour || names.includes(dayName(d))) return false;
  return !lastTry || now - lastTry >= retryMs;
}

function parseCommand(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[?.!]+$/, '');
  const topic = '(?:video[- ]?edit(?:ing)?|video|editing)';
  if (new RegExp(`^(?:stop|turn off|pause|disable) (?:the )?(?:daily )?${topic} (?:research|study|studying)$`).test(t)) return { type: 'off' };
  if (new RegExp(`^(?:start|turn on|resume|enable) (?:the )?(?:daily )?${topic} (?:research|study|studying)$`).test(t)) return { type: 'on' };
  if (new RegExp(`^(?:study|research) ${topic} now$|^gather (?:${topic} )?(?:skills|materials|skills and materials) now$`).test(t)) return { type: 'now' };
  if (new RegExp(`^(?:what did you (?:find|learn|gather)(?: today)? (?:about|for|on) ${topic}(?: today)?|(?:show (?:me )?)?(?:the |my |your )?(?:daily )?${topic} (?:research|findings|study|notes)|what (?:video )?(?:skills|materials) did you (?:find|gather)(?: today)?)$`).test(t)) return { type: 'show' };
  return null;
}

function prompt(dir, file, earlier) {
  return 'Daily video-editing study for Mark. Nobody is watching, so work on your own. Mark edits short TikTok-style clips '
    + '(MP4, H.264, 30 fps, often vertical or square) with the Concat editor and ffmpeg. '
    + 'Search the web for: (1) editing techniques worth learning (captions, cuts and pacing, transitions, colour, audio '
    + 'cleanup, 9:16 reframing), with the exact ffmpeg command or Concat step when there is one; (2) skills or tools for '
    + 'AI agents that edit video (GitHub, Claude skill and plugin lists); (3) free footage, music and sound effects with a '
    + `clear licence that allows reuse. Write the findings as plain markdown to ${dir}/${file}: a heading per group, `
    + 'and for each item its link, its licence (for materials) and one line on why it helps Mark. 5 to 12 items. '
    + (earlier.length ? `Skip anything already in the earlier files in that folder (${earlier.slice(0, 7).join(', ')}). ` : '')
    + 'Only write that one file. Do not download, install or change anything else, and do not post, sign up or send anything.';
}

function shown(file, text) {
  const body = String(text || '').trim();
  if (!body) return `Today's video-editing notes (${file}) are empty.`;
  const cut = body.length > MAX_SHOW ? body.slice(0, MAX_SHOW).replace(/\s+\S*$/, '') + ' ...' : body;
  return `Video-editing notes from ${file.replace(/\.md$/, '')}:\n\n${cut}`;
}

// Told to the Video Edit agent so the gathered techniques and materials get used.
function agentNote(dir, names) {
  const list = findings(names);
  if (!list.length) return '';
  return `Video-editing techniques and free materials I gathered for Mark are in ${dir} (newest: ${list[0]}). `
    + 'Read them when they help with the edit, and check each licence before using a material.';
}

module.exports = { FILE_RE, MAX_SHOW, dayName, findings, due, parseCommand, prompt, shown, agentNote };
