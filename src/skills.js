'use strict';
// Discovers installed SKILL.md files (project, Claude, Antigravity) and builds the skill prompt.
const fs = require('fs');
const os = require('os');
const path = require('path');

function parseSkillFrontmatter(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s);
  if (!m) return {};
  const out = {};
  let currentKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (currentKey && /^[ \t]+\S/.test(line)) {
      out[currentKey] = out[currentKey] ? `${out[currentKey]} ${line.trim()}` : line.trim();
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) { currentKey = null; continue; }
    currentKey = kv[1].toLowerCase();
    let val = kv[2].trim();
    if (val === '|' || val === '>') val = '';
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[currentKey] = val;
  }
  return out;
}

function defaultSkillRoots(appDir, workdir) {
  const home = os.homedir();
  return [
    { dir: path.join(appDir, 'skills'), source: 'Dev' },
    { dir: path.join(workdir, '.claude', 'skills'), source: 'Workspace' },
    { dir: path.join(home, '.claude', 'skills'), source: 'Claude' },
    { dir: path.join(home, '.gemini', 'antigravity-cli', 'skills'), source: 'Antigravity' },
  ];
}

function discoverSkills(roots) {
  const byName = new Map();
  for (const root of roots || []) {
    if (!root || !root.dir) continue;
    let entries;
    try { entries = fs.readdirSync(root.dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const skillFile = path.join(root.dir, ent.name, 'SKILL.md');
      let raw;
      try { raw = fs.readFileSync(skillFile, 'utf8'); } catch { continue; }
      const meta = parseSkillFrontmatter(raw);
      const name = (meta.name || ent.name).trim();
      if (!name || byName.has(name)) continue;
      byName.set(name, {
        name,
        description: (meta.description || '').trim(),
        source: root.source || '',
        path: skillFile,
      });
    }
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function buildSkillPrompt(skills, enabledNames) {
  if (!Array.isArray(enabledNames) || !enabledNames.length) return '';
  const wanted = new Set(enabledNames);
  const picked = (skills || []).filter((s) => wanted.has(s.name));
  if (!picked.length) return '';
  const list = picked.map((s) => (s.path ? `${s.name} (${s.path})` : s.name)).join(', ');
  return `Focus on these skills for this: ${list}. Read their SKILL.md instructions before proceeding.`;
}

module.exports = { parseSkillFrontmatter, defaultSkillRoots, discoverSkills, buildSkillPrompt };
