'use strict';
// Groups for the Skills panel in the chat. A skill not listed here goes into "Other", so new skills still show up.
const GROUPS = [
  ['Clone an app', ['replica-architect', 'replica-backend', 'replica-brand', 'replica-build', 'replica-deploy', 'replica-design',
    'replica-diff', 'replica-entrepreneur', 'replica-launch', 'replica-recon', 'replica-test']],
  ['Web and frontend', ['agent-reach', 'chrome-devtools', 'clarity', 'context7-mcp', 'web-tools']],
  ['Security testing', ['offensive-api-abuse', 'offensive-api-security', 'offensive-crypto-attacks', 'offensive-fuzzing',
    'offensive-jwt', 'offensive-oauth', 'offensive-tls-attacks', 'offensive-vuln-classes', 'reverse-engineer-anything']],
  ['Privacy and law', ['gdpr-compliance', 'iso27701', 'philippines-data-privacy']],
  ['Files, video and computer', ['desktop-control', 'file-tools', 'ffmpeg-skill', 'video-edit', 'voice-control']],
  ['Claude tools', ['graphify']],
  ['Writing', ['humanizer']],
  ['Ponytail (lazy coding)', ['ponytail:ponytail', 'ponytail:ponytail-audit', 'ponytail:ponytail-debt', 'ponytail:ponytail-gain',
    'ponytail:ponytail-help', 'ponytail:ponytail-review']],
  ['Anthropic skills', ['anthropic-skills:docs', 'anthropic-skills:docx', 'anthropic-skills:pdf', 'anthropic-skills:pptx',
    'anthropic-skills:xlsx', 'anthropic-skills:google-workspace', 'anthropic-skills:import-memory', 'anthropic-skills:morning',
    'anthropic-skills:skill-creator']],
  ['Built-in tools', ['code-review', 'simplify', 'security-review', 'init', 'loop', 'schedule', 'claude-api', 'run',
    'plugin-authoring', 'update-config', 'keybindings-help', 'fewer-permission-prompts', 'dataviz']],
  ['Godot', ['gamedev:godot-gdscript', 'gamedev:godot-nodes-scenes', 'gamedev:godot-signals-groups', 'gamedev:godot-2d-movement',
    'gamedev:godot-tilemap', 'gamedev:godot-physics', 'gamedev:godot-ui-control', 'gamedev:godot-animation', 'gamedev:godot-shaders',
    'gamedev:godot-3d-essentials', 'gamedev:godot-resources', 'gamedev:godot-audio', 'gamedev:godot-multiplayer', 'gamedev:godot-export',
    'gamedev:godot-csharp', 'gamedev:godot-gdscript-headless-testing']],
  ['Unity and Unreal', ['gamedev:unity-csharp-scripting', 'gamedev:unity-input-system', 'gamedev:unity-physics', 'gamedev:unity-animation',
    'gamedev:unity-scriptableobjects', 'gamedev:unity-tilemap-2d', 'gamedev:unity-navmesh', 'gamedev:unity-build-pipeline',
    'gamedev:unreal-blueprints', 'gamedev:unreal-cpp-gameplay', 'gamedev:unreal-enhanced-input', 'gamedev:unreal-behavior-trees',
    'gamedev:unreal-niagara', 'gamedev:unreal-packaging']],
  ['Roblox and other engines', ['gamedev:roblox-luau', 'gamedev:roblox-datastores', 'gamedev:roblox-ui', 'gamedev:roblox-networking',
    'gamedev:roblox-characters', 'gamedev:roblox-physics', 'gamedev:roblox-studio-workflow', 'gamedev:roblox-simulator-economy',
    'gamedev:ebitengine-game', 'gamedev:phaser-core', 'gamedev:phaser-arcade-physics', 'gamedev:pixijs-rendering',
    'gamedev:threejs-scene-setup', 'gamedev:threejs-gltf-loading', 'gamedev:threejs-materials-lighting', 'gamedev:bevy-ecs',
    'gamedev:pygame-core', 'gamedev:love2d-core', 'gamedev:defold-core']],
  ['Game design', ['gamedev:router', 'gamedev:create-game-assets', 'gamedev:game-ai', 'gamedev:procedural-gen', 'gamedev:dialogue-systems',
    'gamedev:save-systems', 'gamedev:audio-design', 'gamedev:shader-programming', 'gamedev:physics-tuning', 'gamedev:level-design',
    'gamedev:input-systems', 'gamedev:game-feel', 'gamedev:game-ui-ux', 'gamedev:camera-systems', 'gamedev:performance-optimization',
    'gamedev:ai-behavior-trees-utility-ai', 'gamedev:platformer', 'gamedev:roguelike', 'gamedev:rpg', 'gamedev:fps-shooter',
    'gamedev:tower-defense', 'gamedev:card-game', 'gamedev:visual-novel', 'gamedev:survival-crafting', 'gamedev:puzzle',
    'gamedev:game-jam', 'gamedev:prototype-fast', 'gamedev:steam-publish', 'gamedev:itch-publish']],
];

// Every skill name the panel knows: the ones found on disk plus the plugin and built-in ones listed above.
function withListed(names) {
  return [...new Set([...names, ...GROUPS.flatMap(([, list]) => list)])];
}

// names: every skill found on disk. Returns [{ name, skills }] with only the groups that have a skill.
function groupSkills(names) {
  const left = new Set(names);
  const groups = [];
  for (const [name, list] of GROUPS) {
    const skills = list.filter((s) => left.has(s));
    skills.forEach((s) => left.delete(s));
    if (skills.length) groups.push({ name, skills });
  }
  if (left.size) groups.push({ name: 'Other', skills: [...left].sort() });
  return groups;
}

module.exports = { GROUPS, groupSkills, withListed };
