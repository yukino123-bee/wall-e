'use strict';
// Remembers the project folders the agent changed files in (via the undo hook), so Mark can say "the CodeCanvas"
// instead of a path, and ask "what have we worked on?". Plain fs, no Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX = 30; // projects kept
const MARKERS = ['.git', 'package.json', 'composer.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'README.md', '.gitignore'];
// Folders right under home that hold projects but are not one.
const CONTAINERS = new Set(['Desktop', 'Documents', 'Downloads', 'Projects', 'projects', 'agent-workspace', 'Pictures', 'Videos', 'Music', 'Public']);
const HISTORY = 20; // requests kept per project

const hasMarker = (dir) => MARKERS.some((m) => fs.existsSync(path.join(dir, m)));
// A folder with no marker of its own that holds 2+ marked folders (music-player/frontend + backend) is the project.
function splitParent(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && hasMarker(path.join(dir, d.name))).length >= 2;
  } catch { return false; }
}

// The Skills panel puts this in front of Mark's words; the request is what comes after it.
const cleanTask = (t) => String(t || '').replace(/^Focus on these skills for this: (?:[^]*?\. Use them where they help\.\s*|[^]*$)/, '').trim();

// The outermost folder below home with a project marker, so frontend/ and backend/ count as one project.
function projectRoot(file, home = os.homedir()) {
  const rel = path.relative(home, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep).slice(0, -1);
  if (!parts.length || parts[0].startsWith('.')) return null; // dot folders are config, not projects
  for (let i = 1; i <= parts.length; i++) {
    if (i === 1 && CONTAINERS.has(parts[0])) continue;
    const dir = path.join(home, ...parts.slice(0, i));
    if (!hasMarker(dir)) continue;
    const parent = path.dirname(dir);
    return i >= 2 && !(i === 2 && CONTAINERS.has(parts[0])) && splitParent(parent) ? parent : dir;
  }
  return null;
}

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

// Adds one changed file of a task. A task is counted once per project.
function add(list, root, taskId, task, at) {
  const e = list[root] || { tasks: 0 };
  const text = cleanTask(task).slice(0, 80);
  if (e.taskId !== taskId) {
    e.tasks++;
    e.history = [...(e.history || []), { at, task: text }].slice(-HISTORY);
  }
  Object.assign(e, { taskId, task: text, at });
  list[root] = e;
  const keep = Object.keys(list).sort((a, b) => list[b].at - list[a].at).slice(0, MAX);
  return Object.fromEntries(keep.map((k) => [k, list[k]]));
}

function record(journal, file, taskDir, home) {
  const root = projectRoot(file, home);
  if (!root) return false;
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(taskDir, 'task.json'), 'utf8')); } catch { /* still record */ }
  const list = add(read(journal), root, path.basename(taskDir), meta.task, meta.at || Date.now());
  fs.writeFileSync(journal, JSON.stringify(list, null, 1));
  return true;
}

// Entries saved before a rule change (frontend/ and backend/ apart, Skills text as the request) are merged and cleaned.
function regroup(list, home) {
  const out = {};
  for (const [root, e] of Object.entries(list).sort((a, b) => a[1].at - b[1].at)) {
    const key = projectRoot(path.join(root, 'x'), home) || root;
    const hist = (e.history || [{ at: e.at, task: e.task }]).map((h) => ({ at: h.at, task: cleanTask(h.task) }));
    const o = out[key];
    out[key] = o
      ? { ...e, tasks: o.tasks + e.tasks, task: cleanTask(e.task), history: [...o.history, ...hist].sort((a, b) => a.at - b.at).slice(-HISTORY) }
      : { ...e, task: cleanTask(e.task), history: hist };
  }
  return out;
}

// First use: fill the journal from the undo folders that are still there.
function load(journal, undoRoot, home) {
  if (fs.existsSync(journal)) return regroup(read(journal), home);
  let names = [];
  try { names = fs.readdirSync(undoRoot).filter((n) => /^\d+$/.test(n)).sort((a, b) => a - b); } catch { /* none */ }
  let list = {};
  for (const n of names) {
    const dir = path.join(undoRoot, n);
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8')); } catch { /* skip meta */ }
    let lines = [];
    try { lines = fs.readFileSync(path.join(dir, 'files.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { continue; }
    for (const l of lines) {
      let p;
      try { p = JSON.parse(l).path; } catch { continue; }
      const root = projectRoot(p, home);
      if (root) list = add(list, root, n, meta.task, meta.at || Number(n));
    }
  }
  if (Object.keys(list).length) { try { fs.writeFileSync(journal, JSON.stringify(list, null, 1)); } catch { /* read-only */ } }
  return list;
}

const day = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const newest = (list, n) => Object.entries(list).sort((a, b) => b[1].at - a[1].at).slice(0, n);

const CURRENT_MS = 3 * 3600000; // a project changed this recently is the one Mark is on

// One line for the agent's prompt, so a project name finds its folder, and a request without a name goes to the
// project Mark is on right now (Nov 10 the agent picked GovassistWeb for "review the process" during smartbutton work).
function agentNote(list, now = Date.now()) {
  const top = newest(list, 6);
  if (!top.length) return '';
  const note = 'Projects we worked on lately (when I name one, this is its folder): '
    + top.map(([root, e]) => `${path.basename(root)} = ${root} (last ${day(e.at)}${e.task ? `: "${e.task}"` : ''})`).join('; ') + '.';
  const [root, e] = top[0];
  if (now - e.at > CURRENT_MS) return note;
  const asks = (e.history || []).map((h) => h.task).filter(Boolean).slice(-3).map((t) => `"${t}"`).join('; ');
  return note + ` Right now we are on ${path.basename(root)} (last change ${Math.max(1, Math.round((now - e.at) / 60000))} min ago):`
    + ' when I do not name a project or folder, I most likely mean this one' + (asks ? `; my last requests there: ${asks}.` : '.');
}

const ASK = /^(?:(?:so|and|ok(?:ay)?),?\s+)?(?:what|which) (?:projects? )?(?:have|did) (?:we|you) (?:been )?(?:work(?:ed|ing)? on|buil[dt]|bulit|code[d]?|made)(?: together)?(?: (?:lately|recently|this week|so far))?\s*[?.!]*$|^(?:our|my) (?:recent |worked )?projects? (?:with you|together)\s*[?.!]*$/i;
const parseCommand = (text) => ASK.test(String(text).trim());

function listing(list, now = Date.now()) {
  const top = newest(list, 10);
  if (!top.length) return 'We have not changed files in any project together yet. Once the agent edits a project, I remember its folder here.';
  const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const ago = (ms) => { const d = Math.round((midnight(now) - midnight(ms)) / 86400000); return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  return 'Projects we worked on, newest first:\n'
    + top.map(([root, e], i) => `${i + 1}. ${path.basename(root)} (${root}): ${e.tasks} task${e.tasks === 1 ? '' : 's'}, last ${ago(e.at)}${e.task ? `: "${e.task}"` : ''}`).join('\n')
    + '\nYou can name one in a message, like "add dark mode to ' + path.basename(top[0][0]) + '", without the path.';
}

// "what did we do on CodeCanvas?" lists the requests on one project. Returns null when no project has that name.
const HIST_ASK = /^(?:(?:so|and|ok(?:ay)?),?\s+)?(?:what|which (?:tasks|things|changes)) (?:did|have) (?:we|you|i) (?:do(?:ne)?|ask(?:ed)?(?: for)?|change[d]?|work(?:ed)? on) (?:on|in|to|for|with|about) (?:the |my |our )?(.+?)(?: (?:project|app|so far|lately|recently|before|last time))*\s*[?.!]*$|^(?:show |what is )?(?:the )?history (?:of|for) (?:the |my |our )?(.+?)(?: project)?\s*[?.!]*$/i;
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function history(list, text) {
  const m = HIST_ASK.exec(String(text).trim());
  const want = m && squash(m[1] || m[2]);
  if (!want) return null;
  const hit = newest(list, MAX).find(([root]) => squash(path.basename(root)) === want)
    || newest(list, MAX).find(([root]) => squash(path.basename(root)).includes(want) && want.length >= 4);
  if (!hit) return null;
  const [root, e] = hit;
  const hist = (e.history || [{ at: e.at, task: e.task }]).slice().reverse();
  const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `What we did on ${path.basename(root)} (${root}), newest first:\n`
    + hist.map((h, i) => `${i + 1}. ${when(h.at)}: ${h.task ? `"${h.task}"` : '(request not saved)'}`).join('\n')
    + (e.tasks > hist.length ? `\n(${e.tasks} tasks in all; older requests were not saved.)` : '')
    + '\nOnly tasks where the agent changed files in this folder are listed.';
}

module.exports = { projectRoot, add, record, load, agentNote, parseCommand, listing, history, cleanTask, MAX };
