'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tidy } = require('../renderer/tidy');
const G = require('../src/geometry');
const A = require('../src/agents');
const M = require('../src/memory');
const B = require('../src/brain');
const S = require('../src/skills');
const LB = require('../src/loqBridge');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { commandExists, IS_WIN } = require('../src/platform');

test('Windows agent lookup handles quoted PATH entries, PATHEXT, and newly installed commands', { skip: !IS_WIN }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loq path '));
  const oldPath = process.env.PATH;
  const oldExtensions = process.env.PATHEXT;
  try {
    process.env.PATH = `"${dir}";${oldPath}`;
    process.env.PATHEXT = '.CMD;.EXE';
    const agent = path.basename(dir) + '-agent';
    fs.mkdirSync(path.join(dir, agent + '.exe'));
    assert.equal(commandExists(agent), false);
    fs.writeFileSync(path.join(dir, agent + '.cmd'), '@echo off');
    assert.equal(commandExists(agent), true);
    assert.equal(commandExists(`"${agent}.cmd"`), true);
  } finally {
    process.env.PATH = oldPath;
    if (oldExtensions === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = oldExtensions;
    fs.rmSync(dir, { recursive: true });
  }
});

test('tidy drops markdown but keeps code', () => {
  assert.equal(tidy('**Hello** world'), 'Hello world');
  assert.equal(tidy('# Title\n* one\n* two'), 'Title\n\u2022 one\n\u2022 two');
  assert.equal(tidy('run `rm *.txt` now'), 'run `rm *.txt` now');
  assert.equal(tidy('```\n*x*\n```'), '```\n*x*\n```');
  assert.equal(tidy('2*3 is 6'), '2*3 is 6');
});

test('cropRect scales the selection onto the image', () => {
  const r = G.cropRect({ width: 2000, height: 1000 }, { x: 10, y: 20, w: 100, h: 50, vw: 1000, vh: 500 });
  assert.deepEqual(r, { x: 20, y: 40, width: 200, height: 100 });
  assert.throws(() => G.cropRect({ width: 100, height: 100 }, { x: 200, y: 0, w: 10, h: 10, vw: 100, vh: 100 }), /Empty/);
});

test('validSelection rejects bad input', () => {
  assert.equal(G.validSelection({ x: 0, y: 0, w: 5, h: 5, vw: 10, vh: 10 }), true);
  assert.equal(G.validSelection({ x: 0, y: 0, w: NaN, h: 5, vw: 10, vh: 10 }), false);
  assert.equal(G.validSelection({ x: 0, y: 0, w: 5, h: 5, vw: 0, vh: 10 }), false);
  assert.equal(G.validSelection(null), false);
});

test('displayRegion finds a monitor inside a whole-desktop image', () => {
  const bounds = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }];
  const r = G.displayRegion({ width: 3840, height: 1080 }, bounds, bounds[1]);
  assert.deepEqual(r, { x: 1920, y: 0, width: 1920, height: 1080 });
});

test('mergeAgents applies defaults, user overrides and drops invalid agents', () => {
  const m = A.mergeAgents({
    agy: { args: ['--x'] },
    mine: { label: 'Mine', command: 'mine', args: ['--go'], resumeArgs: ['--resume', '{id}'] },
    broken: { label: 'No command' },
    bad: 5,
  });
  assert.deepEqual(m.agy.args, ['--x']);
  assert.equal(m.mine.format, 'text');
  assert.equal(m.broken, undefined);
  assert.equal(m.bad, undefined);
  assert.equal(A.usesSessionIds(m.claude), true);
  assert.equal(A.usesSessionIds(m.mine), false);
  assert.deepEqual(A.fillId(m.claude.resumeArgs, 'abc'), ['--resume', 'abc']);
});

test('parseAgyModels parses tab-separated agy models output', () => {
  const raw = 'Fetching available models...\n'
    + 'gemini-4-neon-high\tGemini 4 Neon (High)\r\n'
    + 'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\n'
    + 'gemini-4-neon-high\tDuplicate Ignored\n'
    + 'not-a-model-line\n';
  assert.deepEqual(A.parseAgyModels(raw), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
  ]);
});

test('parseCodexModels filters hidden models and sorts by priority', () => {
  const raw = JSON.stringify({
    models: [
      { slug: 'gpt-6-sol', display_name: 'GPT-6-Sol', visibility: 'list', priority: 5 },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 1 },
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 2 },
      { slug: 'gpt-6.2-sol', display_name: 'Duplicate', visibility: 'list', priority: 3 },
    ],
  });
  assert.deepEqual(A.parseCodexModels(raw), [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    { id: 'gpt-6-sol', label: 'GPT-6-Sol' },
  ]);
  assert.deepEqual(A.parseCodexModels('not json'), []);
});

test('buildDetectedAgents exposes only installed CLIs and their models', () => {
  const base = A.mergeAgents(null);
  const agyOnly = A.buildDetectedAgents(base, {
    hasAgy: true,
    hasCodex: false,
    hasClaude: false,
    agyModels: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }],
  });
  assert.deepEqual(Object.keys(agyOnly), ['agy:gemini-4-neon-high']);
  assert.equal(agyOnly['agy:gemini-4-neon-high'].group, 'Antigravity CLI');
  assert.equal(agyOnly['agy:gemini-4-neon-high'].label, 'Gemini 4 Neon (High)');
  assert.deepEqual(agyOnly['agy:gemini-4-neon-high'].args.slice(-2), ['--model', 'gemini-4-neon-high']);

  const agyAndCodex = A.buildDetectedAgents(base, {
    hasAgy: true,
    hasCodex: true,
    hasClaude: true,
    agyModels: [{ id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' }],
    codexModels: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }],
  });
  assert.equal(agyAndCodex['claude:sonnet'].group, 'Claude Code');
  assert.deepEqual(agyAndCodex['claude:opus'].args.slice(-2), ['--model', 'opus']);
  assert.equal(agyAndCodex['agy:gemini-4-neon-medium'].group, 'Antigravity CLI');
  assert.equal(agyAndCodex['codex:gpt-6.2-sol'].group, 'Codex');
  assert.equal(agyAndCodex['codex:gpt-6.2-sol'].label, 'GPT-6.2-Sol');
  assert.deepEqual(agyAndCodex['codex:gpt-6.2-sol'].args.slice(-2), ['--model', 'gpt-6.2-sol']);

  const none = A.buildDetectedAgents(base, { hasAgy: false, hasCodex: false, hasClaude: false, agyModels: [] });
  assert.deepEqual(Object.keys(none), ['claude', 'agy', 'codex']);
});

test('Codex model choices pass the supported reasoning levels to the CLI', () => {
  const levels = ['high', 'low', 'medium', 'xhigh'];
  const models = A.parseCodexModels(JSON.stringify({ models: [
    { slug: 'sample', supported_reasoning_levels: levels.map(effort => ({ effort })) },
    { slug: 'limited', supported_reasoning_levels: [{ effort: 'high' }] },
  ] }));
  const agents = A.buildDetectedAgents(A.mergeAgents(null), { hasCodex: true, codexModels: models });
  for (const effort of ['low', 'medium', 'high']) {
    const option = agents[`codex:sample:${effort}`];
    assert.equal(option.group, 'Codex');
    assert.deepEqual(option.args.slice(-4), ['--model', 'sample', '-c', `model_reasoning_effort="${effort}"`]);
  }
  assert.equal(agents['codex:sample:medium'].label, 'sample (Medium)');
  assert.equal(agents['codex:limited:low'], undefined);
  assert.equal(agents['codex:sample:xhigh'], undefined);
});

test('codex stream parser turns Codex JSONL lines into events', () => {
  const p = A.createCodexStreamParser();
  const lines = [
    { type: 'thread.started', thread_id: 'T1' },
    { type: 'item.started', item: { type: 'command_execution', command: 'npm test' } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'All good!' } },
    { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 500 } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';
  const ev = [...p.feed(lines.slice(0, 30)), ...p.feed(lines.slice(30))];
  assert.deepEqual(ev, [
    { type: 'init', sessionId: 'T1' },
    { type: 'tool', text: 'Running npm test' },
    { type: 'text', text: 'All good!' },
    { type: 'usage', tokens: 1500 },
  ]);
  assert.deepEqual(p.feed('{"type":"turn.failed","error":{"message":"boom"}}\n'), [
    { type: 'result', isError: true, text: 'boom' },
  ]);
});

test('stream parser turns Claude Code JSON lines into events', () => {
  const p = A.createStreamParser();
  const lines = [
    { type: 'system', subtype: 'init', session_id: 'S1' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'C:\\x\\main.js' } }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'Hi', session_id: 'S1' },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n';
  // fed in awkward pieces
  const ev = [...p.feed(lines.slice(0, 40)), ...p.feed(lines.slice(40))];
  assert.deepEqual(ev.map((e) => e.type), ['init', 'text', 'tool', 'result']);
  assert.equal(ev[0].sessionId, 'S1');
  assert.equal(ev[2].text, 'Editing main.js');
  assert.equal(ev[3].isError, false);
  assert.deepEqual(p.feed('plain words\n'), [{ type: 'text', text: 'plain words\n' }]);
  assert.equal(p.feed('{"type":"result","subtype":"error_max_turns"}').length, 0);
  assert.equal(p.flush()[0].isError, true);
});

test('stream parser reports the conversation size of each main reply, not of subagents', () => {
  const p = A.createStreamParser();
  const usage = { input_tokens: 2, cache_read_input_tokens: 113130, cache_creation_input_tokens: 3238, output_tokens: 99 };
  const ev = p.feed([
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }], usage } },
    { type: 'assistant', parent_tool_use_id: 't1', message: { content: [], usage } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  assert.deepEqual(ev, [{ type: 'text', text: 'Hi' }, { type: 'usage', tokens: 116370 }]);
});

test('ansi stripper handles escape codes split across chunks', () => {
  const strip = A.createAnsiStripper();
  assert.equal(strip('a\x1B[3'), 'a');
  assert.equal(strip('1mb\x1B[0m'), 'b');
  assert.equal(strip('plain'), 'plain');
});

test('memory module loads default, saves, adds notes, and builds prompt', () => {
  const tmpFile = path.join(os.tmpdir(), `walle-test-memory-${Date.now()}.json`);
  try {
    const def = M.loadMemory(tmpFile);
    assert.equal(def.identity.name, 'LOQ');
    assert.equal(def.identity.role, 'buddy');

    M.saveMemory({ identity: { name: 'wall-e junior', role: 'buddy' }, notes: ['hello'] }, tmpFile);
    const loaded = M.loadMemory(tmpFile);
    assert.deepEqual(loaded.notes, ['hello']);

    M.addNote('new note', tmpFile);
    assert.equal(M.loadMemory(tmpFile).notes.includes('new note'), true);

    const prompt = M.getMemoryPrompt(tmpFile);
    assert.match(prompt, /wall-e junior/);
    assert.match(prompt, /new note/);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore cleanup error */ }
  }
});

test('skills module parses frontmatter, discovers SKILL.md files, and builds prompt', () => {
  const meta = S.parseSkillFrontmatter('---\nname: "demo-skill"\ndescription: Helps with demos\n---\nBody');
  assert.deepEqual(meta, { name: 'demo-skill', description: 'Helps with demos' });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-skills-'));
  try {
    const skDir = path.join(tmpDir, 'my-skill');
    fs.mkdirSync(skDir);
    fs.writeFileSync(path.join(skDir, 'SKILL.md'), '---\nname: my-skill\ndescription: Does cool things\n---\n# Hi');

    const found = S.discoverSkills([{ dir: tmpDir, source: 'App' }]);
    assert.equal(found.length, 1);
    assert.equal(found[0].name, 'my-skill');
    assert.equal(found[0].description, 'Does cool things');
    assert.equal(found[0].source, 'App');

    const prompt = S.buildSkillPrompt(found, ['my-skill']);
    assert.match(prompt, /Focus on these skills for this: my-skill/);
    assert.equal(S.buildSkillPrompt(found, []), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('skills module excludes LOQ content creation skills and keeps coding skills', () => {
  assert.equal(S.isLoqContentSkill('video-edit', 'Edit short videos', 'video'), true);
  assert.equal(S.isLoqContentSkill('amv-fx', 'AMV transitions and beat-sync'), true);
  assert.equal(S.isLoqContentSkill('pptx-maker', 'Generate PowerPoint slide decks'), true);
  assert.equal(S.isLoqContentSkill('humanizer', 'Rewrite prose to sound human'), true);
  assert.equal(S.isLoqContentSkill('stop-slop', 'Remove AI prose patterns'), true);
  assert.equal(S.isLoqContentSkill('systematic-debugging', 'Debug code issues'), false);
  assert.equal(S.isLoqContentSkill('frontend-design', 'Design web interfaces', 'coding'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-filter-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'video-edit'));
    fs.writeFileSync(path.join(tmpDir, 'video-edit', 'SKILL.md'), '---\nname: video-edit\ndescription: Edit videos\ncategory: video\n---\n');
    fs.mkdirSync(path.join(tmpDir, 'humanizer'));
    fs.writeFileSync(path.join(tmpDir, 'humanizer', 'SKILL.md'), '---\nname: humanizer\ndescription: Polish prose\n---\n');
    fs.mkdirSync(path.join(tmpDir, 'systematic-debugging'));
    fs.writeFileSync(path.join(tmpDir, 'systematic-debugging', 'SKILL.md'), '---\nname: systematic-debugging\ndescription: Debug code\n---\n');

    const found = S.discoverSkills([{ dir: tmpDir, source: 'Dev' }]);
    assert.deepEqual(found.map((s) => s.name), ['systematic-debugging']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('brain module shares conversation history across agents, fresh sessions, and keeps long-term facts', () => {
  const tmpFile = path.join(os.tmpdir(), `walle-test-brain-${Date.now()}.json`);
  try {
    // Initially empty
    assert.equal(B.buildContextPrompt('claude:sonnet', { isFreshSession: true }, tmpFile), '');

    // Exchange on Claude
    B.recordExchange({
      agent: 'claude:sonnet',
      mode: 'chat',
      userText: 'Remember my project is called Apollo.',
      assistantText: 'Got it, Apollo!',
    }, tmpFile);

    // Continuing on Claude (not fresh) sees no duplicate unseen turns
    assert.equal(B.buildContextPrompt('claude:sonnet', { isFreshSession: false }, tmpFile), '');

    // Switching to agy automatically hands over Claude's turns
    const forAgy = B.buildContextPrompt('agy:gemini-4-neon-medium', { isFreshSession: true }, tmpFile);
    assert.match(forAgy, /Apollo/);
    assert.match(forAgy, /LOQ \(via claude:sonnet\): Got it, Apollo!/);

    // Exchange on agy
    B.recordExchange({
      agent: 'agy:gemini-4-neon-medium',
      mode: 'chat',
      userText: 'We decided to use TypeScript.',
      assistantText: 'TypeScript it is!',
    }, tmpFile);

    // Switching back to Claude gives ONLY the unseen agy turns
    const backToClaude = B.buildContextPrompt('claude:sonnet', { isFreshSession: false }, tmpFile);
    assert.doesNotMatch(backToClaude, /Apollo/);
    assert.match(backToClaude, /TypeScript/);
    assert.match(backToClaude, /LOQ \(via agy:gemini-4-neon-medium\): TypeScript it is!/);

    // Fresh session rollover gives the full recent history
    const freshClaude = B.buildContextPrompt('claude:sonnet', { isFreshSession: true }, tmpFile);
    assert.match(freshClaude, /Apollo/);
    assert.match(freshClaude, /TypeScript/);

    // Long-term facts survive clearing the active conversation
    B.addFact('User prefers concise plain text replies.', tmpFile);
    B.clearActiveConversation(tmpFile);
    const afterNew = B.buildContextPrompt('claude:sonnet', { isFreshSession: true }, tmpFile);
    assert.match(afterNew, /User prefers concise plain text replies\./);
    assert.doesNotMatch(afterNew, /Apollo/);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore cleanup error */ }
  }
});

test('loqBridge receives HTTP error reports, deduplicates, and drains offline inbox files', async () => {
  const inboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-loq-inbox-'));
  const received = [];
  const bridge = LB.createLoqBridge({
    port: 0,
    inboxDir,
    pollMs: 0,
    dedupeMs: 60000,
    onReport: (item) => received.push(item),
  });
  try {
    const port = await bridge.start();
    assert.ok(port > 0);

    const payload = {
      source: 'loq',
      kind: 'work_task_timeout',
      task_id: 'task-123',
      workspace: 'video',
      agent_id: 'antigravity',
      project_directory: 'C:\\Users\\cagat\\Desktop\\LOQ Projects',
      error: 'Timed out after 1800s',
      exit_code: -1,
      log_file: 'C:\\Users\\cagat\\Desktop\\LOQ Projects\\logs\\task_123.log',
      log_tail: '[error] Timed out after 1800s',
    };

    const res1 = await fetch(`http://127.0.0.1:${port}/api/loq-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LOQ-Source': 'loq' },
      body: JSON.stringify(payload),
    });
    assert.equal(res1.status, 202);
    const body1 = await res1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.deduplicated, false);
    assert.equal(received.length, 1);
    assert.match(received[0].summary, /LOQ auto-reported an error/);
    assert.match(received[0].prompt, /Timed out after 1800s/);
    assert.match(received[0].prompt, /task_123\.log/);

    // Duplicate report within window is deduplicated
    const res2 = await fetch(`http://127.0.0.1:${port}/api/loq-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(res2.status, 202);
    const body2 = await res2.json();
    assert.equal(body2.deduplicated, true);
    assert.equal(received.length, 1);

    // Offline inbox file is drained and deleted
    const offlineFile = path.join(inboxDir, 'offline_error.json');
    fs.writeFileSync(offlineFile, JSON.stringify({
      kind: 'chat_cli_error',
      error: 'agy exited with code 1',
      workspace: 'slides',
    }));
    const drained = bridge.drainInbox();
    assert.equal(drained, 1);
    assert.equal(fs.existsSync(offlineFile), false);
    assert.equal(received.length, 2);
    assert.match(received[1].prompt, /agy exited with code 1/);
  } finally {
    await bridge.stop();
    fs.rmSync(inboxDir, { recursive: true, force: true });
  }
});

test('loqBridge receives work completion notifications via HTTP and offline inbox', async () => {
  const inboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-loq-complete-'));
  const completed = [];
  const errors = [];
  const bridge = LB.createLoqBridge({
    port: 0,
    inboxDir,
    pollMs: 0,
    dedupeMs: 60000,
    onReport: (item) => errors.push(item),
    onComplete: (item) => completed.push(item),
  });
  try {
    const port = await bridge.start();
    assert.ok(port > 0);

    const payload = {
      event_type: 'completed',
      source: 'loq',
      task_id: 'task-done-1',
      workspace: 'video',
      agent_id: 'antigravity',
      project_directory: 'C:\\Users\\cagat\\Desktop\\LOQ Projects',
      output_files: ['C:\\Users\\cagat\\Desktop\\LOQ Projects\\Naoya_Edit\\renders\\Final_1080p60.mp4'],
      summary: 'Rendered Final_1080p60.mp4 with beat-synced transitions.',
      finished_at: '2026-12-10T04:30:00Z',
      duration_sec: 195,
    };

    const res = await fetch(`http://127.0.0.1:${port}/api/loq-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LOQ-Source': 'loq' },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 202);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.deduplicated, false);
    assert.equal(errors.length, 0);
    assert.equal(completed.length, 1);
    assert.equal(completed[0].notice.title, 'LOQ Finished (Video)');
    assert.equal(completed[0].notice.durationLabel, '3m 15s');
    assert.equal(completed[0].notice.openTarget, payload.output_files[0]);
    assert.match(completed[0].notice.brainNote, /Final_1080p60\.mp4/);

    // Offline completed file drains to onComplete, not onReport
    const offlineDone = path.join(inboxDir, 'loq_complete_offline.json');
    fs.writeFileSync(offlineDone, JSON.stringify({
      event_type: 'completed',
      task_id: 'task-done-2',
      workspace: 'slides',
      project_directory: 'C:\\Users\\cagat\\Desktop\\LOQ Projects\\Deck',
      output_files: ['C:\\Users\\cagat\\Desktop\\LOQ Projects\\Deck\\exports\\pitch.pptx'],
      summary: 'Exported pitch deck.',
      finished_at: '2026-12-10T04:35:00Z',
      duration_sec: 42,
    }));
    const drained = bridge.drainInbox();
    assert.equal(drained, 1);
    assert.equal(fs.existsSync(offlineDone), false);
    assert.equal(errors.length, 0);
    assert.equal(completed.length, 2);
    assert.equal(completed[1].notice.title, 'LOQ Finished (PowerPoint)');
    assert.equal(completed[1].notice.durationLabel, '42s');
  } finally {
    await bridge.stop();
    fs.rmSync(inboxDir, { recursive: true, force: true });
  }
});
