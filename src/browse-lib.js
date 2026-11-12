'use strict';
// "search the web for ..." and "open github.com" open Mark's default browser. Pure functions here; the browser is
// opened in chat.js. Only web addresses (http, https) are ever opened, never local files or other schemes.

const MAX_QUERY = 200; // characters of a search that are kept
const SEARCH_ENGINE = 'https://www.google.com/search?q=';

// Short names Mark can say instead of a full address.
const SITES = { youtube: 'https://www.youtube.com', gmail: 'https://mail.google.com', github: 'https://github.com' };

// A bare host such as github.com or www.example.org, only with a common top-level domain, so "open notes.txt" is not a site.
const HOST = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|edu|gov|co|uk|ph|app|ai|info)(?:[/?#]\S*)?$/i;

const SEARCH = /^(?:please\s+)?(?:search\s+(?:the\s+web|online|google|the\s+internet)\s+for|google)\s+(.+?)\s*[.!?]?$/i;
const OPEN = /^(?:please\s+)?open\s+(\S+?)[.!?]?$/i;

// The web address for a search.
function searchUrl(query) {
  return SEARCH_ENGINE + encodeURIComponent(query);
}

// Returns { type: 'search', query }, { type: 'open', url } or null for anything else (the agent gets it).
function parseCommand(text) {
  const t = String(text || '').trim();
  const search = SEARCH.exec(t);
  if (search) {
    const query = search[1].replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY).trim();
    return query ? { type: 'search', query } : null;
  }
  const open = OPEN.exec(t);
  if (!open) return null;
  const target = open[1];
  const named = SITES[target.toLowerCase()];
  if (named) return { type: 'open', url: named };
  if (/^https?:\/\//i.test(target)) {
    try {
      const u = new URL(target);
      return u.protocol === 'http:' || u.protocol === 'https:' ? { type: 'open', url: u.href } : null;
    } catch {
      return null;
    }
  }
  return HOST.test(target) ? { type: 'open', url: 'https://' + target } : null;
}

// The chat reply for what is being opened.
function confirm(item) {
  if (item.type === 'search') return `Opening a web search for "${item.query}" in your browser.`;
  return `Opening ${item.url} in your browser.`;
}

module.exports = { MAX_QUERY, searchUrl, parseCommand, confirm };
