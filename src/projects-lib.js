'use strict';
// "what are my projects?" lists Mark's git projects, most recently worked on first, and "project <name>" (or "how is
// my <name> project?") shows one in detail: branch, files not yet committed and the last commits. Pure functions
// here; finding the folders and running git (read-only) is in projects.js. No Electron.

const MAX_LISTED = 12; // projects shown in the list
const MAX_DEPTH = 4; // folder levels below home searched for projects
const MAX_REPOS = 200; // stop searching after this many
// Folders never searched: caches, installs and big trees that hold other people's code, not Mark's projects.
const SKIP = new Set(['node_modules', 'snap', 'go', 'vendor', 'venv', 'env', 'site-packages', 'dist', 'build',
  'target', '__pycache__', 'Trash', 'anaconda3', 'miniconda3']);

const LIST = /^(?:(?:show|list|what are|which are)\s+)?(?:all\s+)?my\s+(?:git\s+|code\s+)?(?:projects|repos|repositories)(?:\s+(?:lately|recently))?\??$|^what(?:'s| is| have)?\s+(?:i\s+)?(?:been\s+)?(?:coding|working on in code|programming)(?:\s+(?:lately|recently|this week))?\??$|^which projects (?:did|have) i (?:work(?:ed)? on|touch(?:ed)?)(?:\s+(?:lately|recently|this week))?\??$/i;
const DETAIL = [
  /^(?:show\s+)?project status(?:\s+(?:of|for))?\s+(.+?)\??$/i,
  /^how(?:'s| is)\s+(?:my\s+|the\s+)?(.+?)\s+project(?:\s+(?:going|doing))?\??$/i,
];
// Looser wording that only counts when the name is one of Mark's projects ("project Portfolio", "what changed in
// Portfolio?"), so "project ideas for class" still goes to the agent.
const LOOSE = [
  /^(?:show\s+)?(?:my\s+)?project\s+(.+?)\??$/i,
  /^(?:what(?:'s| is| did i)?\s+(?:new|change[ds]?)\s+in|status of)\s+(?:my\s+|the\s+)?(.+?)(?:\s+project)?\??$/i,
];

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s_.-]+/g, '');
}

// Finds the project whose folder name matches what Mark typed, ignoring case, spaces, dashes and dots.
function matchName(names, query) {
  const q = norm(query);
  if (!q) return null;
  const list = names || [];
  return list.find((n) => norm(n) === q) || list.find((n) => norm(n).startsWith(q) && q.length >= 3) || null;
}

// Returns { type: 'list' } / { type: 'detail', name } / { type: 'unknown', query } or null. names are the folder
// names of the projects found, so loose wording only matches a real project and anything else goes to the agent.
function parseCommand(text, names) {
  const t = String(text || '').trim();
  if (!t || t.length > 120) return null;
  if (LIST.test(t)) return { type: 'list' };
  for (const re of DETAIL) {
    const m = re.exec(t);
    if (m) {
      const name = matchName(names, m[1]);
      return name ? { type: 'detail', name } : { type: 'unknown', query: m[1].trim() };
    }
  }
  for (const re of LOOSE) {
    const m = re.exec(t);
    const name = m && matchName(names, m[1]);
    if (name) return { type: 'detail', name };
  }
  return null;
}

// Whether the folder search goes into this folder. Hidden folders (.cache, .local ...) are skipped.
function searchable(name) {
  return !!name && !name.startsWith('.') && !SKIP.has(name);
}

// Parses `git status --porcelain=v1 --branch` into { branch, ahead, behind, changed, untracked }.
function parseStatus(out) {
  const r = { branch: null, ahead: 0, behind: 0, changed: 0, untracked: 0 };
  for (const line of String(out || '').split('\n')) {
    if (!line) continue;
    if (line.startsWith('## ')) {
      const head = line.slice(3);
      const noCommits = /^No commits yet on (.+)$/.exec(head);
      if (noCommits) r.branch = noCommits[1].trim();
      else if (/^HEAD \(no branch\)/.test(head)) r.branch = 'detached';
      else r.branch = head.split('...')[0].split(' ')[0];
      const ahead = /ahead (\d+)/.exec(head);
      const behind = /behind (\d+)/.exec(head);
      if (ahead) r.ahead = Number(ahead[1]);
      if (behind) r.behind = Number(behind[1]);
    } else if (line.startsWith('??')) {
      r.untracked++;
    } else {
      r.changed++;
    }
  }
  return r;
}

// Parses `git log --format=%ct%x09%s` into [{ time (ms), subject }].
function parseLog(out) {
  return String(out || '').split('\n').map((line) => {
    const tab = line.indexOf('\t');
    if (tab < 1) return null;
    const secs = Number(line.slice(0, tab));
    if (!Number.isFinite(secs)) return null;
    return { time: secs * 1000, subject: line.slice(tab + 1).trim() };
  }).filter(Boolean);
}

function ago(ms, now) {
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 60) return `${days} days ago`;
  return `${Math.round(days / 30)} months ago`;
}

function cut(s, n) {
  const t = String(s || '');
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function pending(p) {
  const parts = [];
  if (p.changed) parts.push(`${p.changed} changed`);
  if (p.untracked) parts.push(`${p.untracked} new`);
  if (p.ahead) parts.push(`${p.ahead} not pushed`);
  return parts.join(', ');
}

// Last activity: the newest commit, or the folder's change time for a project with uncommitted work and no commits.
function lastActive(p) {
  const commit = p.commits && p.commits[0] ? p.commits[0].time : 0;
  return Math.max(commit, p.touched || 0);
}

function sortProjects(projects) {
  return [...(projects || [])].sort((a, b) => lastActive(b) - lastActive(a) || a.name.localeCompare(b.name));
}

// projects: [{ name, dir, branch, changed, untracked, ahead, behind, commits: [{ time, subject }], touched }]
function listing(projects, now, home) {
  const all = sortProjects(projects);
  if (!all.length) return 'I did not find any git projects in your home folder.';
  const shown = all.slice(0, MAX_LISTED);
  const lines = shown.map((p, i) => {
    const last = p.commits && p.commits[0];
    const when = lastActive(p) ? ago(lastActive(p), now) : 'no commits';
    const dir = home && p.dir.startsWith(home + '/') ? '~' + p.dir.slice(home.length) : p.dir;
    const work = pending(p);
    return `${i + 1}. ${p.name} (${dir}), active ${when}` +
      (last ? `, last commit "${cut(last.subject, 60)}"` : '') +
      (work ? `. Not committed: ${work}` : '');
  });
  const more = all.length > shown.length ? `\n...and ${all.length - shown.length} more.` : '';
  return `Your projects, most recent first:\n${lines.join('\n')}${more}\nSay "project <name>" for one in detail.`;
}

function detail(p, now, home) {
  if (!p) return 'I could not read that project.';
  const dir = home && p.dir.startsWith(home + '/') ? '~' + p.dir.slice(home.length) : p.dir;
  const out = [`${p.name} (${dir}), branch ${p.branch || 'unknown'}.`];
  const work = pending(p);
  out.push(work ? `Not committed yet: ${work}.` : 'Everything is committed.');
  if (p.behind) out.push(`${p.behind} commit(s) on the remote are not pulled yet (as of the last fetch).`);
  if (p.commits && p.commits.length) {
    out.push('Last commits:');
    for (const c of p.commits) out.push(`• ${ago(c.time, now)}: ${cut(c.subject, 80)}`);
  } else {
    out.push('No commits yet.');
  }
  return out.join('\n');
}

function unknown(query, names) {
  const list = (names || []).slice(0, MAX_LISTED).join(', ');
  return `I did not find a project called "${cut(query, 40)}".` + (list ? ` Your projects are: ${list}.` : '');
}

module.exports = {
  MAX_LISTED, MAX_DEPTH, MAX_REPOS, parseCommand, matchName, searchable, parseStatus, parseLog, ago, listing, detail,
  unknown, sortProjects,
};
