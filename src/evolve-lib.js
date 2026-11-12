'use strict';
// Helpers for the self-upgrade loop: copy the project, find what changed, apply an approved change. No Electron.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Never copied into the working copy, and never compared or applied.
const SKIP_DIRS = new Set(['node_modules', '.git', '.claude', 'dist', 'Video Format', 'snips', 'voice']);

function skipped(rel) {
  return rel.split(/[\\/]/).some((p) => SKIP_DIRS.has(p));
}

function hashFile(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}

function listFiles(root) {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full);
      if (skipped(rel)) continue;
      if (e.isDirectory()) walk(full); else if (e.isFile()) out.push(rel);
    }
  }(root));
  return out.sort();
}

// A copy of the project the agent can change freely. node_modules is linked, not copied.
// Returns the base: { file: hash } of every file as it was when copied, so later edits to the project are not
// mistaken for the agent's work.
function makeCopy(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const base = {};
  for (const rel of listFiles(src)) {
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, rel), to);
    base[rel] = hashFile(path.join(src, rel));
  }
  const nm = path.join(src, 'node_modules');
  if (fs.existsSync(nm)) fs.symlinkSync(nm, path.join(dest, 'node_modules'), 'dir');
  return base;
}

// What the copy changed compared with its base: [{ file, status: 'add'|'modify'|'delete', base }]
// where base is the file's hash when the copy was made (null for a new file).
function diffTrees(base, copy) {
  const now = new Set(listFiles(copy));
  const changes = [];
  for (const f of now) {
    if (!(f in base)) changes.push({ file: f, status: 'add', base: null });
    else if (hashFile(path.join(copy, f)) !== base[f]) changes.push({ file: f, status: 'modify', base: base[f] });
  }
  for (const f of Object.keys(base)) if (!now.has(f)) changes.push({ file: f, status: 'delete', base: base[f] });
  return changes.sort((x, y) => x.file.localeCompare(y.file));
}

function inside(root, rel) {
  const full = path.resolve(root, rel);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

// Files whose project version is no longer the one the change was made against.
function conflicts(project, changes) {
  return changes.filter((c) => {
    const full = inside(project, c.file);
    if (!full) return true;
    return c.status === 'add' ? fs.existsSync(full) : hashFile(full) !== c.base;
  }).map((c) => c.file);
}

// Copies the approved change into the project. Old versions go to backupDir first.
function applyChanges(project, copy, changes, backupDir) {
  const bad = conflicts(project, changes);
  if (bad.length) throw new Error(`These files changed since the idea was made: ${bad.join(', ')}`);
  for (const c of changes) {
    const to = inside(project, c.file);
    const from = inside(copy, c.file);
    if (!to || !from) throw new Error(`Unsafe path: ${c.file}`);
    if (c.status !== 'add') {
      const keep = path.join(backupDir, c.file);
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.copyFileSync(to, keep);
    }
    if (c.status === 'delete') fs.unlinkSync(to);
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

// A proposal file written by the agent: keep only the text fields, trimmed.
function readProposal(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const field = (k, n) => (typeof raw[k] === 'string' ? raw[k].trim().slice(0, n) : '');
  const p = { title: field('title', 120), goal: field('goal', 160), why: field('why', 600), evidence: field('evidence', 600), risk: field('risk', 400) };
  return p.title && p.why ? p : null;
}

// When the agent wants to run next: { minutes } from its next-run file, never sooner than minGap, default `fallback`.
function readNextMinutes(file, minGap, fallback) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return Math.max(minGap, fallback); }
  const m = raw && Number(raw.minutes);
  return Number.isFinite(m) ? Math.max(minGap, Math.round(m)) : Math.max(minGap, fallback);
}

module.exports = { readNextMinutes, listFiles, makeCopy, diffTrees, conflicts, applyChanges, readProposal, hashFile };
