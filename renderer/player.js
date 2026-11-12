'use strict';
// Mini music bar: plays the audio stream found by the main process (yt-dlp) inside the panel.
window.createPlayer = function createPlayer({ onMessage }) {
  const bar = document.getElementById('player');
  const track = document.getElementById('track');
  const audio = document.getElementById('audio');
  const playBtn = document.getElementById('btnPlay');
  let tracks = [];
  let index = -1;
  let token = 0; // a newer request makes older ones give up

  function label(text) { track.textContent = text; track.title = text; }
  function refresh() { playBtn.textContent = audio.paused ? '▶' : '❚❚'; }

  async function load(i) {
    const mine = ++token;
    index = i;
    bar.hidden = false;
    label('Loading: ' + tracks[i].title);
    const res = await window.api.musicStream(tracks[i].id);
    if (mine !== token) return;
    if (!res.ok) return skip(res.error);
    audio.src = res.url;
    try { await audio.play(); } catch { if (mine === token) return skip('Could not play that track.'); }
    if (mine !== token) return;
    label(tracks[i].title);
    refresh();
  }

  // Try the next result when one fails; give up at the end of the list.
  function skip(reason) {
    if (index + 1 < tracks.length) { onMessage(reason + ' Trying the next result.'); load(index + 1); return; }
    onMessage(reason);
    stop();
  }

  function stop() {
    token++;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    tracks = [];
    index = -1;
    bar.hidden = true;
  }

  async function play(query) {
    const mine = ++token;
    bar.hidden = false;
    label('Searching: ' + query);
    const res = await window.api.musicSearch(query);
    if (mine !== token) return;
    if (!res.ok) { onMessage(res.error); if (!tracks.length) bar.hidden = true; else label(tracks[index].title); return; }
    tracks = res.tracks;
    load(0);
  }

  function next() {
    if (index < 0) { onMessage('Nothing is playing.'); return; }
    if (index + 1 < tracks.length) load(index + 1); else onMessage('No more results. Ask for something else.');
  }

  function pause() { if (index >= 0) { audio.pause(); refresh(); } }
  function resume() { if (index >= 0) audio.play().then(refresh, () => {}); }

  audio.addEventListener('ended', () => { if (index + 1 < tracks.length) load(index + 1); else stop(); });
  audio.addEventListener('pause', refresh);
  audio.addEventListener('play', refresh);
  audio.addEventListener('error', () => { if (index >= 0 && audio.src) skip('That track stopped working.'); });
  playBtn.addEventListener('click', () => (audio.paused ? resume() : pause()));
  document.getElementById('btnNext').addEventListener('click', next);
  document.getElementById('btnStopMusic').addEventListener('click', stop);

  return { play, next, pause, resume, stop };
};
