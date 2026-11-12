'use strict';
// Turns a chat line into a music command, or null when it is an ordinary message.
// Works in the page and in Node (tests).
(function (root) {
  function parseMusic(text) {
    const t = String(text || '').trim().replace(/[.!?]+$/, '').replace(/^(?:please|hey|can you|could you)\s+/i, '');
    if (/^(?:stop|pause)(?: the)?(?: music| song| playing)?$/i.test(t)) return { cmd: 'pause' };
    if (/^(?:resume|continue|unpause)(?: the)?(?: music| song)?$/i.test(t)) return { cmd: 'resume' };
    if (/^(?:next|skip)(?: the)?(?: song| track| music)?$/i.test(t)) return { cmd: 'next' };
    if (/^(?:stop|close|turn off)(?: the)? music$/i.test(t)) return { cmd: 'stop' };
    if (/^(?:play|put on|start)(?: me)?(?: some)?\s+music$/i.test(t)) return { cmd: 'ask' };
    const m = /^(?:play|put on|listen to)\s+(.{2,120})$/i.exec(t);
    if (m) {
      const query = m[1].replace(/\s+(?:on|in|from)\s+youtube$/i, '').replace(/^(?:some|the song|a song|music by)\s+/i, '')
        .trim();
      if (query) return { cmd: 'play', query };
    }
    return null;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { parseMusic };
  else root.parseMusic = parseMusic;
})(typeof window !== 'undefined' ? window : globalThis);
