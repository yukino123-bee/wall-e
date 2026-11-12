'use strict';
// "undo that": before the agent changes a file with Edit or Write, a Claude Code hook (undo-hook.js) saves the old
// version in a folder for that task; "undo that" puts the files of the newest task back. Plain fs, no Electron.
const fs = require('fs');
const path = require('path');
const { cleanTask } = require('./worked-lib');

const KEEP = 10; // task folders kept
const MAX_BYTES = 20 * 1024 * 1024; // bigger files are not saved (and cannot be undone)

// Settings handed to `claude --settings`: run the hook before every file-changing tool.
function hookSettings(hookFile, dir) {
  return {
    hooks: {
      PreToolUse: [{
        matcher: 'Edit|Write|MultiEdit|NotebookEdit',
        hooks: [{ type: 'command', command: `node ${JSON.stringify(hookFile)} ${JSON.stringify(dir)}`, timeout: 30 }],
      }],
    },
  };
}

function readList(dir) {
  try {
    return fs.readFileSync(path.join(dir, 'files.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

// Called by the hook with the tool's input. Saves the file once per task, before its first change.
function save(dir, input) {
  const file = input && (input.file_path || input.notebook_path);
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  const list = readList(dir);
  if (list.some((e) => e.path === file)) return false;
  let saved = null;
  let st = null;
  try { st = fs.statSync(file); } catch { /* new file: undo removes it */ }
  if (st) {
    if (!st.isFile() || st.size > MAX_BYTES) return false;
    saved = `f${list.length + 1}`;
    fs.copyFileSync(file, path.join(dir, saved));
  }
  fs.appendFileSync(path.join(dir, 'files.jsonl'), JSON.stringify({ path: file, saved }) + '\n');
  return true;
}

// A new task folder under root, with what Mark asked (shown when he undoes it). Old and empty ones are removed.
function begin(root, task, now) {
  tidy(root);
  const dir = path.join(root, String(now));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ task: cleanTask(task).slice(0, 80), at: now }));
  return dir;
}

function tidy(root) {
  let names;
  try { names = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => b - a); } catch { return; }
  let kept = 0;
  for (const n of names) {
    const dir = path.join(root, n);
    if (readList(dir).length && kept < KEEP) { kept++; continue; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const UNDO = /^(?:(?:please|can you|could you)\s+)?(?:undo|revert|take back)\s*(?:that|it|this|the last change|your(?: last)? changes?|what you (?:just )?(?:did|changed)|the last (?:edit|task))?(?:,?\s*please)?\s*[.!?]*$/i;
const parseCommand = (text) => UNDO.test(String(text).trim());

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Puts the newest not-yet-undone task's files back. The versions it replaces are kept in that folder.
function undoLast(root) {
  let names;
  try { names = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => b - a); } catch { names = []; }
  const n = names.find((x) => readList(path.join(root, x)).length && !fs.existsSync(path.join(root, x, 'undone')));
  if (!n) return 'There is no change by the agent left to undo. I can only undo files it changed with its Edit and Write tools, not with shell commands.';
  const dir = path.join(root, n);
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8')); } catch { /* still undo */ }
  const done = [];
  readList(dir).forEach((e, i) => {
    const kept = path.join(dir, `now${i + 1}`);
    try {
      if (fs.existsSync(e.path)) fs.copyFileSync(e.path, kept);
      if (e.saved) {
        fs.mkdirSync(path.dirname(e.path), { recursive: true });
        fs.copyFileSync(path.join(dir, e.saved), e.path);
        done.push(`${path.basename(e.path)} put back`);
      } else if (fs.existsSync(e.path)) {
        fs.unlinkSync(e.path);
        done.push(`${path.basename(e.path)} removed (it was new)`);
      }
    } catch (err) { done.push(`${path.basename(e.path)} failed: ${err.message}`); }
  });
  fs.writeFileSync(path.join(dir, 'undone'), '');
  const what = meta.task ? ` from "${meta.task}"` : '';
  const when = meta.at ? ` at ${clock(meta.at)}` : '';
  return `Undid the agent's changes${what}${when}: ${done.join(', ') || 'nothing to change'}. `
    + `The versions I replaced are kept in ${dir}. Say "undo that" again to go one more task back.`;
}

const CHANGES = /^(?:(?:please|can you|could you)\s+)?(?:what|which files?) (?:did you|have you) (?:just )?(?:change|changed|edit|edited|touch|touched)(?: (?:today|lately|recently|last|in (?:the|your) last tasks?))?\s*[?.!]*$|^(?:show|list) (?:me )?(?:your|the agent'?s) (?:last |recent )?(?:changes|edits)\s*[.!?]*$/i;
const parseChangesCommand = (text) => CHANGES.test(String(text).trim());

// Lists the files the agent changed in its last tasks, newest first, from the same folders "undo that" uses.
function listChanges(root, max = 5) {
  let names;
  try { names = fs.readdirSync(root).filter((n) => /^\d+$/.test(n)).sort((a, b) => b - a); } catch { names = []; }
  const tasks = names.map((n) => ({ dir: path.join(root, n), list: readList(path.join(root, n)) })).filter((t) => t.list.length).slice(0, max);
  if (!tasks.length) return 'The agent has not changed any files in its recent tasks. I only see changes made with its Edit and Write tools, not with shell commands.';
  const lines = tasks.map((t, i) => {
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(t.dir, 'task.json'), 'utf8')); } catch { /* list anyway */ }
    const head = `${i + 1}. ${meta.at ? clock(meta.at) + ' ' : ''}"${meta.task || 'a task'}"`
      + (fs.existsSync(path.join(t.dir, 'undone')) ? ' (undone)' : '');
    return [head, ...t.list.map((e) => `   ${e.saved ? 'changed' : 'new'}: ${e.path}`)].join('\n');
  });
  return `Files the agent changed, newest task first:\n${lines.join('\n')}\nSay "undo that" to put back the newest one that is not undone yet.`;
}

const AGENT_NOTE = 'Change files with the Edit and Write tools, not with shell commands like sed or cat >, so I can say "undo that" to put them back.';

module.exports = { hookSettings, save, begin, tidy, parseCommand, undoLast, parseChangesCommand, listChanges, readList, AGENT_NOTE, KEEP };
