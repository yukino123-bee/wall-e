'use strict';
const $ = (id) => document.getElementById(id);
const els = {
  folder: $('folder'), state: $('state'), stateText: $('stateText'), agent: $('agentSelect'), skillBtn: $('skillBtn'), skillPanel: $('skillPanel'),
  messages: $('messages'), attachments: $('attachments'), input: $('input'),
  activity: $('activity'), send: $('btnSend'), stop: $('btnStop'), wave: $('wave'),
};

let info = { agents: [] };
let currentAgent = '';
let attachments = [];
let mode = 'chat';
let skillOn = []; // names of the skill groups switched on in the Skills panel
let runMode = 'chat';
let busy = false;
let operating = false; // "operate: <task>" is working on the screen; Stop ends it
let watching = false; // "watch my screen", a screen alert or the mic ("start listening") is on
const watchers = {}; // which of them is on
let cliBlock = null;
let cliRaw = '';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function scrollDown() {
  els.messages.scrollTop = els.messages.scrollHeight;
}

function add(node) {
  const empty = $('empty');
  if (empty) empty.remove();
  els.messages.appendChild(node);
  scrollDown();
  return node;
}

const MODE_HINTS = {
  chat: 'Ask a question, or ask about your snip...',
  run: 'Tell me what to do or run...',
  research: 'Ask about the code...',
  video: 'Name the video and what to do with it...',
};
const WORKING_LABEL = { chat: 'Thinking', run: 'Working', research: 'Researching', video: 'Editing' };

try { const saved = localStorage.getItem('mode'); if (saved in MODE_HINTS) mode = saved; } catch { /* storage unavailable */ }

function setMode(next) {
  mode = next;
  try { localStorage.setItem('mode', mode); } catch { /* storage unavailable */ }
  for (const b of document.querySelectorAll('button.mode')) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  els.input.placeholder = MODE_HINTS[mode];
  useModeAgent();
}

// Each mode has its own agent (settings.json "modeAgents"); switching modes switches the Agent box too.
async function useModeAgent() {
  const want = info.modeAgents && info.modeAgents[mode];
  if (!want || want === currentAgent || !info.agents.some((a) => a.id === want)) return;
  await pickAgent(want);
}

function refreshUi() {
  els.send.disabled = false;
  els.stop.hidden = !((busy && cliBlock) || operating);
}


function updateState() {
  const working = busy || operating;
  let label = working ? WORKING_LABEL[runMode] + '...' : 'Idle';
  if (operating && !busy) label = 'Working on your screen...';
  if (!working && watching) label = watchers.mic && !watchers.screen && !watchers.alert ? 'Listening for "Hey Wall-e"' : 'Watching your screen';
  els.stateText.textContent = label;
  els.state.classList.toggle('active', working);
}

async function pickAgent(id) {
  const res = await window.api.selectAgent(id);
  currentAgent = res.id;
  els.agent.value = currentAgent;
  refreshUi();
  renderEmpty();
}

// A finished task that Mark has not looked at yet: after a while, a hand waves in the background
const WAVE_AFTER_MS = 40000;
let waveTimer = null;

function scheduleWave() {
  clearTimeout(waveTimer);
  waveTimer = setTimeout(() => { els.wave.hidden = false; }, WAVE_AFTER_MS);
}

function hideWave() {
  clearTimeout(waveTimer);
  waveTimer = null;
  els.wave.hidden = true;
}

function setBusy(v) {
  const wasBusy = busy;
  busy = v;
  if (!v) cliBlock = null;
  if (v) hideWave();
  else if (wasBusy) scheduleWave(); // only a task that just finished, not a cleared chat
  updateState();
  refreshUi();
}

// Any touch of the panel means the reply was seen, so the wave goes away
for (const type of ['pointerdown', 'keydown', 'wheel', 'focus']) {
  window.addEventListener(type, hideWave, { passive: true });
}

function renderAttachments() {
  els.attachments.textContent = '';
  els.attachments.hidden = attachments.length === 0;
  attachments.forEach((url, i) => {
    const wrap = el('div', 'att');
    const img = el('img');
    img.src = url;
    const rm = el('button', null, '×');
    rm.title = 'Remove';
    rm.addEventListener('click', () => {
      attachments.splice(i, 1);
      renderAttachments();
    });
    wrap.append(img, rm);
    els.attachments.appendChild(wrap);
  });
}

function addUser(text, images) {
  const box = el('div', 'msg user');
  if (images.length) {
    const t = el('div', 'thumbs');
    for (const url of images) {
      const img = el('img');
      img.src = url;
      t.appendChild(img);
    }
    box.appendChild(t);
  }
  if (text) box.appendChild(el('div', null, text));
  add(box);
}

// Streamed text is drawn at most once per frame, however fast it arrives.
let drawQueued = false;
function drawCli() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    if (cliBlock) { cliBlock.textContent = window.tidy(cliRaw); scrollDown(); }
  });
}

function setActivity(text) {
  els.activity.textContent = text || '';
  els.activity.hidden = !text;
}

function handleEvent(ev) {
  switch (ev.type) {
    case 'text': add(el('div', 'msg assistant', ev.text)); break;
    case 'cli-start':
      cliBlock = add(el('div', 'msg assistant'));
      cliRaw = '';
      refreshUi();
      break;
    case 'cli-data':
      if (cliBlock) { cliRaw += ev.text; drawCli(); }
      break;
    case 'cli-activity': setActivity(ev.text); break;
    case 'cli-end':
      if (cliBlock) {
        cliBlock.textContent = window.tidy(cliRaw);
        if (!cliBlock.textContent.trim()) cliBlock.remove();
      }
      cliBlock = null;
      setActivity('');
      add(el('div', 'msg status', ev.message));
      refreshUi();
      break;
    case 'error': add(el('div', 'msg error', ev.message)); break;
    case 'proposal': showProposal(ev.proposal); break;
    case 'act-ask': showActAsk(ev); break;
    case 'act-ask-end': { const c = document.getElementById('act-ask-' + ev.id); if (c) c.remove(); break; }
    case 'health': add(window.createHealthCard(ev.data)); break;
    case 'operate': operating = Boolean(ev.on); refreshUi(); updateState(); break;
    case 'watching':
      watchers[ev.source || 'screen'] = Boolean(ev.on);
      watching = Object.values(watchers).some(Boolean);
      updateState();
      break;
    case 'heard': { // Mark said "Hey Wall-e, ..." (src/listen.js); it goes out like a typed message
      const music = window.parseMusic(ev.text);
      addUser(ev.text, []);
      if (music) runMusic(music);
      else enqueue({ text: ev.text, images: [], mode, voice: true, lang: ev.lang });
      break;
    }
    case 'auto-send': // Wall-e sends this itself (the task picked up after a usage limit); it waits behind a running reply
      addUser(ev.text, []);
      enqueue({ text: ev.text, images: [], mode: ev.mode || mode });
      break;
    case 'done': setBusy(false); setActivity(''); sendNext(); break;
    default: break;
  }
}

// An upgrade the agent made on its own: nothing is changed until Mark answers here.
function showProposal(p) {
  if (!p || document.getElementById('proposal-' + p.id)) return;
  const card = el('div', 'msg proposal');
  card.id = 'proposal-' + p.id;
  card.appendChild(el('div', 'p-title', 'Upgrade idea: ' + p.title));
  if (p.goal) card.appendChild(el('div', 'p-line', 'Goal: ' + p.goal));
  card.appendChild(el('div', null, p.why));
  if (p.evidence) card.appendChild(el('div', 'p-line', 'Checked: ' + p.evidence));
  if (p.risk) card.appendChild(el('div', 'p-line', 'Risk: ' + p.risk));
  card.appendChild(el('div', 'p-line', p.checks + ' Files: ' + p.files.join(', ')));
  if (p.touchesGate) card.appendChild(el('div', 'p-warn', 'This changes the self-upgrade rules themselves. Read it carefully.'));
  const reason = el('input');
  reason.placeholder = 'Reason if you say no (optional)';
  const row = el('div', 'p-row');
  const yes = el('button', 'primary', 'Approve');
  const no = el('button', null, 'Reject');
  const answer = async (approve) => {
    yes.disabled = true;
    no.disabled = true;
    const res = await window.api.evolveDecide(approve, reason.value);
    if (res.ok) { card.remove(); add(el('div', 'msg status', res.message)); return; }
    yes.disabled = false;
    no.disabled = false;
    add(el('div', 'msg error', res.message));
  };
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));
  row.append(yes, no);
  card.append(reason, row);
  add(card);
}

// The agent asks to use the mouse and keyboard during Mark's task; nothing happens until he answers here.
function showActAsk({ id, text }) {
  const card = el('div', 'msg proposal');
  card.id = 'act-ask-' + id;
  card.appendChild(el('div', null, text));
  const row = el('div', 'p-row');
  const yes = el('button', 'primary', 'Allow for this task');
  const no = el('button', null, 'No');
  const answer = (allow) => {
    window.api.actAnswer(id, allow);
    card.remove();
    add(el('div', 'msg status', allow ? 'Allowed for this task.' : 'Not allowed.'));
  };
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));
  row.append(yes, no);
  card.appendChild(row);
  add(card);
}

async function showPendingProposal() {
  try { showProposal(await window.api.evolvePending()); } catch { /* no proposal */ }
}

// Music commands are handled here, so they are instant and never reach the agent.
const player = window.createPlayer({
  onMessage(text) { add(el('div', 'msg status', text)); },
});

function runMusic({ cmd, query }) {
  if (cmd === 'play') { player.play(query); add(el('div', 'msg status', `Playing "${query}"`)); }
  else if (cmd === 'ask') { add(el('div', 'msg status', 'What should I play? Say "play" and a song or artist.')); }
  else player[cmd]();
}

// Messages typed while the agent is working wait here and go out one by one when it finishes.
let queued = [];

function sendNext() {
  const next = queued.shift();
  if (next) dispatch(next);
}

async function dispatch({ text, images, mode: sendMode, voice = false, lang = '' }) {
  setBusy(true);
  try {
    runMode = sendMode;
    await window.api.send({ text, images, mode: sendMode, voice, lang, skills: selectedSkills() });
  } catch (err) {
    add(el('div', 'msg error', String(err.message || err)));
    setBusy(false);
  }
}

async function send() {
  const text = els.input.value.trim();
  const images = attachments.slice();
  if (!text && !images.length) return;
  els.input.value = '';
  attachments = [];
  renderAttachments();
  const music = images.length ? null : window.parseMusic(text);
  if (music) { addUser(text, []); runMusic(music); return; }
  addUser(text, images);
  enqueue({ text, images, mode });
}

function enqueue(job) {
  if (busy) { queued.push(job); setActivity(`${queued.length} message${queued.length > 1 ? 's' : ''} waiting`); return; }
  dispatch(job);
}

function fillAgents() {
  els.agent.textContent = '';
  for (const a of info.agents) {
    const o = el('option', null, a.label);
    o.value = a.id;
    els.agent.appendChild(o);
  }
  els.agent.value = currentAgent;
}

// The Skills panel: one switch per group. Switched-on groups are used for every message until switched off.
function selectedSkills() {
  return (info.skillGroups || []).filter((g) => skillOn.includes(g.name)).flatMap((g) => g.skills);
}

function renderSkills() {
  const names = skillOn.filter((n) => info.skillGroups.some((g) => g.name === n));
  els.skillBtn.textContent = names.length ? names.join(', ') : 'Off';
  els.skillPanel.textContent = '';
  for (const g of info.skillGroups || []) {
    const row = el('div', 'srow');
    const label = el('span', null, g.name);
    label.appendChild(el('small', null, `(${g.skills.length})`));
    const sw = el('button', 'switch');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', g.name);
    sw.setAttribute('aria-checked', String(skillOn.includes(g.name)));
    sw.addEventListener('click', (e) => {
      e.stopPropagation(); // the panel is rebuilt below, so the outside-click check must not see this click
      skillOn = skillOn.includes(g.name) ? skillOn.filter((n) => n !== g.name) : [...skillOn, g.name];
      try { localStorage.setItem('skillGroups', JSON.stringify(skillOn)); } catch { /* storage unavailable */ }
      renderSkills();
      setActivity(skillOn.length ? `Focus: ${skillOn.join(', ')}` : 'Focus: no skills');
    });
    row.append(label, sw);
    els.skillPanel.appendChild(row);
  }
}

function toggleSkillPanel(open = els.skillPanel.hidden) {
  els.skillPanel.hidden = !open;
  els.skillBtn.setAttribute('aria-expanded', String(open));
}


function renderEmpty() {
  const old = $('empty');
  if (old) old.remove();
  if (els.messages.childElementCount) return;
  const box = el('div', 'empty');
  box.id = 'empty';
  box.appendChild(el('div', 'e-title', 'Snip your screen and ask'));
  const hint = el('div', null, 'Press ');
  if (info.hotkey) {
    hint.appendChild(el('kbd', null, info.hotkey.replace('Control', 'Ctrl')));
    hint.appendChild(document.createTextNode(' or click Snip, then describe what you need.'));
  } else {
    hint.textContent = 'Click Snip, then describe what you need.';
  }
  box.appendChild(hint);
  els.messages.appendChild(box);
}

// Usage bars: refreshed every 30 seconds from the session logs.
async function refreshQuota() {
  let q = null;
  try { q = await window.api.quota(); } catch { /* try again on the next tick */ }
  if (!q) return;
  for (const [key, w] of [['Session', q.session], ['Week', q.week]]) {
    const bar = $('q' + key);
    bar.style.width = `${w.pct}%`;
    bar.className = w.pct >= 90 ? 'full' : w.pct >= 75 ? 'high' : '';
    $('q' + key + 'Pct').textContent = `${w.pct}%`;
  }
  const resets = (r) => (r ? new Date(r).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'no session running');
  $('quota').title = `Session resets: ${resets(q.session.resetsAt)}. Week resets: ${resets(q.week.resetsAt)}.`;
}

async function init() {
  info = await window.api.getInfo();
  currentAgent = info.selected;
  try { const saved = JSON.parse(localStorage.getItem('skillGroups') || '[]'); if (Array.isArray(saved)) skillOn = saved; } catch { /* storage unavailable or bad value */ }
  renderSkills();
  refreshQuota();
  setInterval(refreshQuota, 30000);
  els.folder.textContent = info.workdir.length > 30 ? '\u2026' + info.workdir.slice(-29) : info.workdir;
  els.folder.title = info.workdir;
  fillAgents();
  refreshUi();
  useModeAgent();
  renderEmpty();
  showPendingProposal();
}

els.agent.addEventListener('change', () => pickAgent(els.agent.value));

// The controls block (Agent, Skills, usage, Mode) can be hidden to give the messages more room. Remembered.
function setControlsOpen(open) {
  $('controls').hidden = !open;
  $('btnControls').textContent = open ? 'Hide' : 'Show';
  $('btnControls').setAttribute('aria-expanded', String(open));
  try { localStorage.setItem('controlsOpen', open ? '1' : '0'); } catch { /* storage unavailable */ }
}
$('btnControls').addEventListener('click', () => setControlsOpen($('controls').hidden));
setControlsOpen(localStorage.getItem('controlsOpen') !== '0');

els.skillBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleSkillPanel(); });
document.addEventListener('click', (e) => { if (!els.skillPanel.hidden && !els.skillPanel.contains(e.target)) toggleSkillPanel(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleSkillPanel(false); });

els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});

// Drop files onto the input box to put their full paths in it
els.input.addEventListener('dragover', (e) => {
  if (e.dataTransfer && e.dataTransfer.types.includes('Files')) e.preventDefault();
});
els.input.addEventListener('drop', (e) => {
  const files = Array.from(e.dataTransfer?.files || []);
  if (!files.length) return;
  e.preventDefault();
  const paths = files
    .map((f) => window.api.getFilePath(f))
    .filter(Boolean)
    .map((p) => (/\s/.test(p) ? `"${p}"` : p));
  if (!paths.length) return;
  const start = els.input.selectionStart ?? els.input.value.length;
  const end = els.input.selectionEnd ?? start;
  const before = els.input.value.slice(0, start);
  const after = els.input.value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const insert = `${lead}${paths.join(' ')} `;
  els.input.value = before + insert + after;
  const caret = before.length + insert.length;
  els.input.focus();
  els.input.setSelectionRange(caret, caret);
});
// Paste a copied image (a screenshot, a picture from a web page) to attach it like a snip: a PNG at most
// 1568 px wide, the same as snips (src/snip.js MAX_IMAGE_WIDTH)
async function pastedPng(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1568 / bmp.width);
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/png');
}
els.input.addEventListener('paste', async (e) => {
  const files = Array.from(e.clipboardData?.items || [])
    .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
    .map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length) return; // text pastes as usual
  e.preventDefault();
  for (const f of files) {
    try { attachments.push(await pastedPng(f)); } catch { /* not an image the browser can read */ }
  }
  renderAttachments();
});
// Stop the window from opening a file that was dropped outside the input box
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (!els.input.contains(e.target)) e.preventDefault();
});
els.send.addEventListener('click', send);
els.stop.addEventListener('click', () => { queued = []; window.api.stop(); });
$('btnSnip').addEventListener('click', () => window.api.startSnip());
$('btnClose').addEventListener('click', () => window.api.closeChat());
$('btnNew').addEventListener('click', () => window.api.newChat());

window.api.onChatEvent(handleEvent);
window.api.onSnip((url) => {
  attachments.push(url);
  renderAttachments();
  els.input.focus();
});
window.api.onReset(() => {
  player.stop();
  setActivity('');
  els.messages.textContent = '';
  attachments = [];
  renderAttachments();
  queued = [];
  setBusy(false);
  renderEmpty();
  showPendingProposal();
});

for (const b of document.querySelectorAll('button.mode')) b.addEventListener('click', () => setMode(b.dataset.mode));
setMode(mode);
init();
