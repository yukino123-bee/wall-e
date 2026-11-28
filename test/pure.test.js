'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tidy } = require('../renderer/tidy');
const G = require('../src/geometry');
const A = require('../src/agents');
const M = require('../src/memory');
const R = require('../src/remote');
const S = require('../src/skills');
const fs = require('fs');
const path = require('path');
const os = require('os');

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

test('buildDetectedAgents exposes only installed CLIs and their models', () => {
  const base = A.mergeAgents(null);
  const agyOnly = A.buildDetectedAgents(base, {
    hasAgy: true,
    hasClaude: false,
    agyModels: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }],
  });
  assert.deepEqual(Object.keys(agyOnly), ['agy:gemini-4-neon-high']);
  assert.equal(agyOnly['agy:gemini-4-neon-high'].group, 'Antigravity');
  assert.equal(agyOnly['agy:gemini-4-neon-high'].label, 'Gemini 4 Neon (High)');
  assert.deepEqual(agyOnly['agy:gemini-4-neon-high'].args.slice(-2), ['--model', 'gemini-4-neon-high']);

  const both = A.buildDetectedAgents(base, {
    hasAgy: true,
    hasClaude: true,
    agyModels: [{ id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' }],
  });
  assert.equal(both['claude:sonnet'].group, 'Claude Code');
  assert.deepEqual(both['claude:opus'].args.slice(-2), ['--model', 'opus']);
  assert.equal(both['agy:gemini-4-neon-medium'].group, 'Antigravity');

  const none = A.buildDetectedAgents(base, { hasAgy: false, hasClaude: false, agyModels: [] });
  assert.deepEqual(Object.keys(none), ['claude', 'agy']);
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
    assert.equal(def.identity.name, 'wall-e junior');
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

test('remote module returns local ip and handles info request', async () => {
  const ip = R.getLocalIp();
  assert.equal(typeof ip, 'string');
  assert.equal(ip.length > 0, true);

  const testPort = 3334;
  R.start(null, testPort);
  try {
    const res = await fetch(`http://127.0.0.1:${testPort}/api/info`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.name, 'wall-e junior');
    assert.equal(data.port, testPort);
  } finally {
    R.stop();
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
