'use strict';
// Music search and stream lookup through yt-dlp. The panel plays the audio itself.
const { ipcMain } = require('electron');
const { execFile } = require('child_process');
const P = require('./platform');
const log = require('./log');
const { state, fromWindow } = require('./state');

const TIMEOUT_MS = 45000;

function ytdlp(args) {
  return new Promise((resolve, reject) => {
    execFile('yt-dlp', args, { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split('\n').pop()));
      else resolve(String(stdout));
    });
  });
}

// Up to 6 results for the query, live streams left out (they cannot be played in an audio element).
async function search(query) {
  const out = await ytdlp(['--flat-playlist', '--no-warnings', '--print', '%(id)s\t%(live_status)s\t%(title)s', `ytsearch6:${query}`]);
  return out.split('\n').map((l) => l.split('\t'))
    .filter(([id, live, title]) => /^[\w-]{11}$/.test(id) && live !== 'is_live' && title)
    .map(([id, , title]) => ({ id, title }));
}

async function streamUrl(id) {
  const out = await ytdlp(['--no-playlist', '--no-warnings', '-f', 'bestaudio[protocol=https]', '-g', `https://www.youtube.com/watch?v=${id}`]);
  const url = out.trim().split('\n')[0];
  if (!/^https:\/\//.test(url)) throw new Error('No audio stream found.');
  return url;
}

function register() {
  ipcMain.handle('music:search', async (e, query) => {
    if (!fromWindow(e, state.chatWin) || typeof query !== 'string' || !query.trim()) return { ok: false, error: 'Bad request.' };
    if (!P.commandExists('yt-dlp')) return { ok: false, error: 'Music needs yt-dlp. Install it (for example: pip install yt-dlp) and try again.' };
    try {
      const tracks = await search(query.trim());
      return tracks.length ? { ok: true, tracks } : { ok: false, error: `Nothing playable found for "${query}".` };
    } catch (err) {
      log.error('music search:', err.message);
      return { ok: false, error: 'Search failed: ' + err.message };
    }
  });

  ipcMain.handle('music:stream', async (e, id) => {
    if (!fromWindow(e, state.chatWin) || typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return { ok: false, error: 'Bad request.' };
    try {
      return { ok: true, url: await streamUrl(id) };
    } catch (err) {
      log.error('music stream:', err.message);
      return { ok: false, error: 'Could not load that track: ' + err.message };
    }
  });
}

module.exports = { register };
