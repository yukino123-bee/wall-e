'use strict';
// Agent definitions and the parsers for their output. Pure functions, no Electron.
const path = require('path');

// `{id}` in newSessionArgs / resumeArgs is replaced with the app's session id.
const DEFAULT_CLI = {
  claude: {
    label: 'Claude Code (no prompts)',
    command: 'claude',
    format: 'claude-stream',
    args: ['-p', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose'],
    newSessionArgs: ['--session-id', '{id}'],
    resumeArgs: ['--resume', '{id}'],
    continueArgs: [],
    install: 'npm install -g @anthropic-ai/claude-code',
  },
  agy: {
    label: 'agy (no prompts)',
    command: 'agy',
    format: 'text',
    args: ['--dangerously-skip-permissions'],
    newSessionArgs: [],
    resumeArgs: [],
    continueArgs: ['--continue'],
    install: 'agy install',
  },
  codex: {
    label: 'Codex (no prompts)',
    command: 'codex',
    format: 'codex-stream',
    args: ['--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '--json'],
    newSessionArgs: [],
    resumeArgs: [],
    continueArgs: [],
    install: 'npm install -g @openai/codex',
  },
};

const LIST_FIELDS = ['args', 'continueArgs', 'newSessionArgs', 'resumeArgs'];

const CLAUDE_MODELS = [
  { id: 'sonnet', label: 'Claude Sonnet' },
  { id: 'opus', label: 'Claude Opus' },
  { id: 'haiku', label: 'Claude Haiku' },
];

// Parse `agy models` output (`<model-id>\t<Display Name>` per line).
function parseAgyModels(output) {
  const strip = createAnsiStripper();
  const clean = strip(String(output || ''));
  const seen = new Set();
  const models = [];
  for (const raw of clean.split(/\r?\n/)) {
    const tab = raw.indexOf('\t');
    if (tab < 1) continue;
    const id = raw.slice(0, tab).trim();
    const label = raw.slice(tab + 1).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: label || id });
  }
  return models;
}

// Parse `~/.codex/models_cache.json` into visible selectable models.
function parseCodexModels(jsonText) {
  let data;
  try { data = JSON.parse(String(jsonText || '')); } catch { return []; }
  const raw = Array.isArray(data && data.models) ? data.models : [];
  const visible = raw
    .filter((m) => m && typeof m.slug === 'string' && m.slug.trim() && m.visibility !== 'hide')
    .sort((a, b) => (Number(a.priority) || 999) - (Number(b.priority) || 999));
  const seen = new Set();
  const models = [];
  for (const m of visible) {
    const id = m.slug.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const label = typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : id;
    const model = { id, label };
    if (Array.isArray(m.supported_reasoning_levels)) {
      model.efforts = ['low', 'medium', 'high'].filter(effort =>
        m.supported_reasoning_levels.some(level => level && level.effort === effort));
    }
    models.push(model);
  }
  return models;
}

// Build the selectable agent/model map from installed CLIs and discovered models.
function buildDetectedAgents(baseAgents, { hasAgy, hasCodex, hasClaude, agyModels = [], codexModels = [], commandExists } = {}) {
  const out = {};
  if (hasAgy && baseAgents.agy) {
    if (agyModels.length) {
      for (const m of agyModels) {
        out[`agy:${m.id}`] = {
          ...baseAgents.agy,
          label: m.label,
          group: 'Antigravity CLI',
          args: [...baseAgents.agy.args, '--model', m.id],
        };
      }
    } else {
      out.agy = { ...baseAgents.agy, label: 'Antigravity CLI (Default)', group: 'Antigravity CLI' };
    }
  }
  if (hasCodex && baseAgents.codex) {
    if (codexModels.length) {
      for (const m of codexModels) {
        const key = `codex:${m.id}`;
        const model = {
          ...baseAgents.codex,
          label: m.label,
          group: 'Codex',
          args: [...baseAgents.codex.args, '--model', m.id],
        };
        out[key] = model;
        for (const effort of m.efforts || []) {
          const name = effort.charAt(0).toUpperCase() + effort.slice(1);
          out[`${key}:${effort}`] = {
            ...model,
            label: `${m.label} (${name})`,
            args: [...model.args, '-c', `model_reasoning_effort="${effort}"`],
          };
        }
      }
    } else {
      out.codex = { ...baseAgents.codex, label: 'Codex (Default)', group: 'Codex' };
    }
  }
  if (hasClaude && baseAgents.claude) {
    for (const m of CLAUDE_MODELS) {
      out[`claude:${m.id}`] = {
        ...baseAgents.claude,
        label: m.label,
        group: 'Claude Code',
        args: [...baseAgents.claude.args, '--model', m.id],
      };
    }
  }
  for (const [id, def] of Object.entries(baseAgents)) {
    if (id === 'agy' || id === 'codex' || id === 'claude') continue;
    if (!commandExists || commandExists(def.command)) {
      out[id] = { ...def, group: 'Custom' };
    }
  }
  // If no known CLI is installed yet, fall back to the base list so the dropdown isn't empty.
  return Object.keys(out).length ? out : baseAgents;
}

// Defaults, then the user's agents.json on top. `user` is the parsed file (or null).
function mergeAgents(user) {
  const merged = {};
  for (const [id, def] of Object.entries(DEFAULT_CLI)) merged[id] = { ...def };
  for (const [id, def] of Object.entries(user || {})) {
    if (!def || typeof def !== 'object') continue;
    merged[id] = { ...(merged[id] || { label: id, format: 'text' }), ...def };
  }
  for (const [id, def] of Object.entries(merged)) {
    if (typeof def.command !== 'string' || !def.command.trim()) { delete merged[id]; continue; }
    if (typeof def.label !== 'string') def.label = id;
    if (def.format !== 'claude-stream' && def.format !== 'codex-stream') def.format = 'text';
    for (const f of LIST_FIELDS) def[f] = Array.isArray(def[f]) ? def[f].map(String) : [];
  }
  return merged;
}

// An agent keeps its own conversation ids only if it can both create and resume one by id.
function usesSessionIds(def) {
  return def.newSessionArgs.length > 0 && def.resumeArgs.length > 0;
}

function fillId(args, id) {
  return args.map((a) => a.split('{id}').join(id));
}

// ---- Claude Code `--output-format stream-json` (one JSON object per line) ----
const TOOL_VERBS = {
  Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', NotebookEdit: 'Editing',
  Bash: 'Running', Grep: 'Searching', Glob: 'Finding files', WebFetch: 'Browsing', WebSearch: 'Searching the web',
  Task: 'Delegating', Agent: 'Delegating',
};

function describeTool(name, input) {
  const i = input || {};
  const verb = TOOL_VERBS[name] || `Using ${name}`;
  let target = '';
  if (typeof i.file_path === 'string') target = path.basename(i.file_path.replace(/\\/g, '/'));
  else if (typeof i.command === 'string') target = i.command.split('\n')[0].slice(0, 60);
  else if (typeof i.pattern === 'string') target = i.pattern.slice(0, 60);
  return target ? `${verb} ${target}` : verb;
}

// feed(chunk) returns events: {type:'init', sessionId} | {type:'text', text} | {type:'tool', text} |
// {type:'result', isError, text, sessionId}. A line that is not JSON is passed on as plain text.
function createStreamParser() {
  let buf = '';

  function lineEvents(line) {
    const s = line.trim();
    if (!s) return [];
    let obj;
    try { obj = JSON.parse(s); } catch { return [{ type: 'text', text: line + '\n' }]; }
    if (!obj || typeof obj !== 'object') return [];
    if (obj.type === 'system' && obj.subtype === 'init') return [{ type: 'init', sessionId: obj.session_id }];
    if (obj.type === 'assistant' && obj.message && Array.isArray(obj.message.content)) {
      const out = [];
      for (const b of obj.message.content) {
        if (b.type === 'text' && b.text) out.push({ type: 'text', text: b.text });
        else if (b.type === 'tool_use') out.push({ type: 'tool', text: describeTool(b.name, b.input) });
      }
      // How long the conversation is now (everything the model read for this reply); src/cli.js starts a fresh one when it gets slow.
      const u = obj.message.usage;
      if (u && !obj.parent_tool_use_id) out.push({ type: 'usage', tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) });
      return out;
    }
    if (obj.type === 'result') {
      return [{
        type: 'result', isError: !!obj.is_error || (obj.subtype && obj.subtype !== 'success'),
        text: typeof obj.result === 'string' ? obj.result : '', sessionId: obj.session_id,
      }];
    }
    return [];
  }

  return {
    feed(chunk) {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      return lines.flatMap(lineEvents);
    },
    flush() {
      const rest = buf;
      buf = '';
      return lineEvents(rest);
    },
  };
}

// ---- Codex CLI `exec --json` (one JSON object per line) ----
function createCodexStreamParser() {
  let buf = '';

  function lineEvents(line) {
    const s = line.trim();
    if (!s) return [];
    let obj;
    try { obj = JSON.parse(s); } catch { return []; }
    if (!obj || typeof obj !== 'object') return [];
    if (obj.type === 'thread.started' && obj.thread_id) {
      return [{ type: 'init', sessionId: obj.thread_id }];
    }
    if (obj.type === 'item.started' && obj.item) {
      const it = obj.item;
      if (it.type === 'command_execution') {
        const cmd = typeof it.command === 'string' ? it.command.split('\n')[0].slice(0, 60) : '';
        return [{ type: 'tool', text: cmd ? `Running ${cmd}` : 'Running command' }];
      }
      if (it.type === 'mcp_tool_call') {
        return [{ type: 'tool', text: `Using ${it.tool || it.server || 'tool'}` }];
      }
      if (it.type === 'web_search') return [{ type: 'tool', text: 'Searching the web' }];
      if (it.type === 'file_change') return [{ type: 'tool', text: 'Editing files' }];
      return [];
    }
    if (obj.type === 'item.completed' && obj.item) {
      const it = obj.item;
      if (it.type === 'agent_message' && typeof it.text === 'string' && it.text) {
        return [{ type: 'text', text: it.text }];
      }
      return [];
    }
    if (obj.type === 'turn.completed' && obj.usage) {
      const u = obj.usage;
      return [{ type: 'usage', tokens: (u.input_tokens || 0) + (u.cached_input_tokens || 0) }];
    }
    if (obj.type === 'turn.failed' || obj.type === 'error') {
      const msg = (obj.error && obj.error.message) || obj.message || '';
      return [{ type: 'result', isError: true, text: typeof msg === 'string' ? msg : '' }];
    }
    return [];
  }

  return {
    feed(chunk) {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      return lines.flatMap(lineEvents);
    },
    flush() {
      const rest = buf;
      buf = '';
      return lineEvents(rest);
    },
  };
}

// ---- plain terminal output ----
const ANSI = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;
const ANSI_PARTIAL = /\x1B(?:\[[0-?]*[ -/]*|\][^\x07\x1B]*\x1B?)?$/;

// Removes ANSI codes even when an escape sequence is split across two chunks.
function createAnsiStripper() {
  let pending = '';
  return (chunk) => {
    let s = pending + chunk;
    pending = '';
    const m = ANSI_PARTIAL.exec(s);
    if (m) { pending = m[0]; s = s.slice(0, m.index); }
    return s.replace(ANSI, '');
  };
}

// "first=1.2s total=8.4s" for the app log; first is the wait until the first words (n/a if none came).
function timingNote(startMs, firstMs, endMs) {
  const sec = (ms) => (ms / 1000).toFixed(1) + 's';
  return `first=${firstMs == null ? 'n/a' : sec(firstMs - startMs)} total=${sec(endMs - startMs)}`;
}

module.exports = {
  timingNote, DEFAULT_CLI, CLAUDE_MODELS, mergeAgents, parseAgyModels, parseCodexModels, buildDetectedAgents,
  usesSessionIds, fillId, describeTool, createStreamParser, createCodexStreamParser, createAnsiStripper,
};
