'use strict';
// "record my screen" saves the screen as a video (screen-view.py --record: ScreenCast portal, H.264 MP4, 15 fps, no
// sound) in ~/Videos/Wall-e until "stop recording", the time Mark gave ("record my screen for 30 seconds"), or the
// 30 minute limit. Only Mark's own chat message starts it. Pure functions; the Electron side is in record.js.

const MAX_MINUTES = 30;
const MIN_SECONDS = 5;

const START = /^(?:please\s+)?(?:(?:start\s+)?(?:recording|record)\s+(?:my|the)\s+(?:screen|desktop)|start\s+(?:a\s+)?(?:screen\s+)?recording|screen\s*record(?:ing)?)(?:\s+for\s+(\d{1,4})\s*(s|secs?|seconds?|m|mins?|minutes?))?\s*[.!]*$/i;
const STOP = /^(?:please\s+)?(?:stop|end|finish)\s+(?:the\s+|my\s+)?(?:screen\s+)?recording(?:\s+(?:my|the)\s+screen)?\s*[.!]*$/i;
const STATUS = /^(?:am\s+i|are\s+you)\s+(?:still\s+)?recording(?:\s+(?:my|the)\s+screen)?\s*\??$/i;

// Reads one chat message. Returns { type: 'start', seconds } (seconds null = until stopped) | { type: 'stop' } |
// { type: 'status' } | { type: 'bad', reason } or null when it is not for this feature.
function parseCommand(text) {
  const t = String(text || '').trim();
  if (STOP.test(t)) return { type: 'stop' };
  if (STATUS.test(t)) return { type: 'status' };
  const m = START.exec(t);
  if (!m) return null;
  if (!m[1]) return { type: 'start', seconds: null };
  const seconds = Number(m[1]) * (/^m/i.test(m[2]) ? 60 : 1);
  if (seconds < MIN_SECONDS || seconds > MAX_MINUTES * 60) {
    return { type: 'bad', reason: `I can record from ${MIN_SECONDS} seconds up to ${MAX_MINUTES} minutes.` };
  }
  return { type: 'start', seconds };
}

const pad = (n) => String(n).padStart(2, '0');

// screen-2026-11-02-14-30-05.mp4, in local time.
function fileName(d) {
  return `screen-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.mp4`;
}

// "1 min 12 s", "45 s".
function length(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function startedText(seconds) {
  const until = seconds ? `for ${length(seconds * 1000)}` : `until you say "stop recording" (at most ${MAX_MINUTES} minutes)`;
  return `Recording your screen ${until}. No sound. This panel shows in the video too, so close it if you want.`;
}

// why: 'asked' (stop recording, New, Stop), 'time' (the length ran out), 'ended' (sharing stopped in GNOME).
function savedText(file, ms, why) {
  const lead = why === 'ended' ? 'The screen sharing was stopped, so I ended the recording.' : 'Recording finished.';
  return `${lead} Saved ${length(ms)} of video to ${file}`;
}

// "what went wrong in my recording?", "look at my last recording: why does the music stop?", "check the video
// ~/Videos/x.mp4: is the menu glitching?". Returns { file, question } (file null = the newest recording) or null.
// shortcut: a path with spaces is not read; quote support if Mark needs it.
const REVIEW_REC = /^(?:please\s+)?(?:what\s+(?:went|goes|is)\s+wrong|what\s+happen(?:s|ed))\s+in\s+(?:the|my)\s+(?:last\s+)?(?:screen\s+)?recording\s*\??$|^(?:please\s+)?(?:look\s+at|check|watch|review)\s+(?:the|my)\s+(?:last\s+)?(?:screen\s+)?recording(?:\s*[:,]\s*(.+))?$/i;
const REVIEW_FILE = /^(?:please\s+)?(?:look\s+at|check|watch|review)\s+(?:the\s+|this\s+)?video\s+([~/]\S+\.(?:mp4|mkv|webm|mov))(?:\s*[:,]\s*(.+))?$/i;

function parseReview(text) {
  const t = String(text || '').trim();
  let m = REVIEW_REC.exec(t);
  if (m) return { file: null, question: m[1] ? m[1].trim() : null };
  m = REVIEW_FILE.exec(t);
  if (m) return { file: m[1], question: m[2] ? m[2].trim() : null };
  return null;
}

const FRAMES = 8;

// Evenly spread times (seconds) to take frames at, in the middle of each slice so the first and last are not black.
function frameTimes(duration, n = FRAMES) {
  if (!(duration > 0)) return [];
  const count = Math.max(1, Math.min(n, Math.ceil(duration)));
  return Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) * duration / count) * 10) / 10);
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// The message for the agent. frames: [{ at, file }]. notice: the untrusted-screenshot warning from cli.js.
function reviewPrompt(video, duration, frames, question, notice) {
  const ask = question || 'Tell me what happens in it, step by step, and point out anything that looks wrong, such as '
    + 'glitches, errors, frozen or flickering parts, or things that did not respond.';
  return `This is a screen recording (${video}, ${length(duration * 1000)} long). I took ${frames.length} frames from it `
    + `for you, in order. ${ask}\n\nFrames (read these image files):\n`
    + frames.map((f) => `${clock(f.at)} ${f.file}`).join('\n')
    + `\nIf you need a closer look at a moment, you may take more frames from the video with ffmpeg. ${notice}`;
}

module.exports = { parseCommand, parseReview, frameTimes, reviewPrompt, fileName, length, startedText, savedText, MAX_MINUTES };
