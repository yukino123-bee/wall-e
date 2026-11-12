'use strict';
// App updates from GitHub releases (Mark asked 2026-11-04: "get the latest concat update"). "is there a Concat
// update?" compares the installed file with the newest release's SHA256SUMS; "update concat" downloads the release
// file, checks its hash and swaps it in, keeping the old one as <file>.old. Pure functions here; the network and the
// files are in app-update.js. No Electron.
const os = require('os');

const CHECK_EVERY_MS = 24 * 3600000; // background check for new releases

const norm = (s) => String(s || '').trim().toLowerCase().replace(/[?.!]+$/, '').replace(/\s+/g, ' ');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const home = (p) => String(p || '').replace(/^~(?=\/|$)/, os.homedir());

// Valid entries of the appUpdates setting: { name, repo: 'owner/name', file: '~/path', asset: 'file name ending' }.
function apps(list) {
  return (Array.isArray(list) ? list : []).filter((a) => a && typeof a.name === 'string' && a.name.trim()
    && /^[\w.-]+\/[\w.-]+$/.test(String(a.repo)) && /^(?:\/|~\/)/.test(String(a.file))
    && typeof a.asset === 'string' && a.asset.length >= 4)
    .map((a) => ({ name: a.name.trim(), repo: a.repo, file: home(a.file), asset: a.asset }));
}

// Returns { type: 'check', name } (name null = every app), { type: 'update', name } or null. Only names in the list
// match, so "update the README" is left to the agent.
function parseCommand(text, list) {
  const t = norm(text);
  if (!t || t.length > 120) return null;
  if (/^(?:please )?(?:check for |any )(?:app |software )?updates$|^are my apps up to date$/.test(t)) return { type: 'check', name: null };
  for (const a of list) {
    const n = esc(a.name.toLowerCase());
    if (new RegExp(`^(?:please )?(?:is there (?:a |an )?(?:new )?${n} (?:update|version|release)|(?:is )?${n} up to date|check (?:${n} for updates|for (?:a |an )?${n} update|${n}(?: version)?)|any (?:new )?${n} updates?|what version of ${n} do i have)$`).test(t)) return { type: 'check', name: a.name };
    if (new RegExp(`^(?:please )?(?:update|upgrade) ${n}(?: (?:please|now|to the latest(?: version)?))?$|^(?:please )?(?:get|install|download) (?:me )?the (?:latest|newest|new) ${n}(?: (?:update|version|release))?(?: please)?$|^(?:please )?install the ${n} update$`).test(t)) return { type: 'update', name: a.name };
  }
  return null;
}

// The release file for this app: exactly one asset whose name ends with the configured ending.
function pickAsset(assets, ending) {
  const hits = (assets || []).filter((x) => x && typeof x.name === 'string' && x.name.endsWith(ending) && x.browser_download_url);
  return hits.length === 1 ? hits[0] : null;
}

// Hash for one file name from a SHA256SUMS text ("<64 hex>  <name>" or "<hex> *<name>"), or null.
function sumFor(text, name) {
  for (const line of String(text || '').split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

const tagName = (tag) => String(tag || '').replace(/^v(?=\d)/, '');

// What to tell Mark after a check. info: { name, tag, localHash, wantHash, missing }.
function status(info) {
  const v = tagName(info.tag);
  if (info.missing) return `${info.name} is not installed at the place I look. Its newest release is ${v}.`;
  if (info.localHash === info.wantHash) return `${info.name} is up to date (${v}, the newest release).`;
  return `${info.name} ${v} is out, and the one you have is a different build. Say "update ${info.name.toLowerCase()}" and I will download it, check it and swap it in. The old one is kept.`;
}

// Background check: say it once per new release, only when the installed file is not already that release.
const shouldAnnounce = (info, seenTag) => !info.missing && info.localHash !== info.wantHash && info.tag !== seenTag;

const mb = (bytes) => `${Math.round(bytes / 1048576)} MB`;
function updatedMessage(name, tag, file, bytes) {
  return `${name} is updated to ${tagName(tag)} (${mb(bytes)}, hash checked). Close and reopen ${name} to use it. The old one is at ${file}.old if you want it back.`;
}

module.exports = { CHECK_EVERY_MS, apps, parseCommand, pickAsset, sumFor, tagName, status, shouldAnnounce, updatedMessage, home };
