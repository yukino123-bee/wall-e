'use strict';
// Finds Mark's git projects under his home folder and reads their state with git, read-only: "git status" runs with
// --no-optional-locks so it never rewrites the index, and nothing is fetched, pulled, committed or changed. The folder
// search is kept for 10 minutes so asking again is quick.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const L = require('./projects-lib');
const settings = require('./settings');
const log = require('./log');

const CACHE_MS = 10 * 60000;
const GIT_TIMEOUT = 5000;
let cache = null; // { at, dirs }

function git(dir, args) {
  return new Promise((resolve) => {
    execFile('git', ['--no-optional-locks', '-C', dir, ...args], { timeout: GIT_TIMEOUT, maxBuffer: 1 << 20 },
      (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

function roots() {
  const list = settings.get('projectRoots');
  const home = os.homedir();
  const raw = Array.isArray(list) && list.length ? list : [home];
  return raw.map((r) => String(r).replace(/^~(?=$|\/)/, home));
}

// Walks the roots (up to MAX_DEPTH levels) and returns the folders that hold a .git folder. A project's own
// subfolders are not searched further.
function findRepos() {
  const found = [];
  const walk = (dir, depth) => {
    if (found.length >= L.MAX_REPOS) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === '.git' && e.isDirectory())) {
      found.push(dir);
      return;
    }
    if (depth >= L.MAX_DEPTH) return;
    for (const e of entries) if (e.isDirectory() && L.searchable(e.name)) walk(path.join(dir, e.name), depth + 1);
  };
  for (const r of roots()) walk(r, 0);
  return found;
}

function repoDirs() {
  if (!cache || Date.now() - cache.at > CACHE_MS) cache = { at: Date.now(), dirs: findRepos() };
  return cache.dirs;
}

function names() {
  return repoDirs().map((d) => path.basename(d));
}

async function read(dir, commits) {
  const [status, logOut] = await Promise.all([
    git(dir, ['status', '--porcelain=v1', '--branch']),
    git(dir, ['log', '-n', String(commits), '--format=%ct%x09%s']),
  ]);
  let touched = 0;
  try { touched = fs.statSync(path.join(dir, '.git', 'index')).mtimeMs; } catch { /* no index yet */ }
  const st = L.parseStatus(status);
  // The index changes on every commit and git add, so it counts as activity only when there is work not committed.
  return { name: path.basename(dir), dir, ...st, commits: L.parseLog(logOut), touched: st.changed ? touched : 0 };
}

async function listing() {
  const dirs = repoDirs();
  const projects = await Promise.all(dirs.map((d) => read(d, 1)));
  log.info('projects: listed', projects.length);
  return L.listing(projects, Date.now(), os.homedir());
}

async function detail(name) {
  const dir = repoDirs().find((d) => path.basename(d) === name);
  if (!dir) return L.unknown(name, names());
  return L.detail(await read(dir, 5), Date.now(), os.homedir());
}

module.exports = { names, listing, detail, findRepos };
