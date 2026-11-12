'use strict';
// Claude Code PreToolUse hook: saves a file before the agent changes it, so "undo that" can put it back.
// Usage: node undo-hook.js <task folder>. Never blocks the tool: any problem just means no undo for that file.
const path = require('path');
const { save } = require('./undo-lib');
const worked = require('./worked-lib');

let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const dir = process.argv[2];
  try {
    const tool = JSON.parse(input).tool_input;
    // The task folder is <workspace>/undo/<ms>; the project journal sits in the workspace.
    if (save(dir, tool)) worked.record(path.join(dir, '..', '..', 'projects-worked.json'), tool.file_path || tool.notebook_path, dir);
  } catch { /* no undo for this one */ }
  process.exit(0);
});
