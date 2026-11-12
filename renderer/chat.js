'use strict';
const $ = (id) => document.getElementById(id);
const els = {
  folder: $('folder'), state: $('state'), stateText: $('stateText'), agent: $('agentSelect'),
  messages: $('messages'), attachments: $('attachments'), input: $('input'),
  activity: $('activity'), send: $('btnSend'), stop: $('btnStop'),
};

let info = { agents: [] };
let currentAgent = '';
let attachments = [];
let mode = 'chat';
let runMode = 'chat';
let busy = false;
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
  els.stop.hidden = !(busy && cliBlock);
}

function updateState() {
  els.stateText.textContent = busy ? WORKING_LABEL[runMode] + '...' : 'Idle';
  els.state.classList.toggle('active', busy);
}

async function pickAgent(id) {
  const res = await window.api.selectAgent(id);
  currentAgent = res.id;
  els.agent.value = currentAgent;
  refreshUi();
  renderEmpty();
}

function setBusy(v) {
  busy = v;
  if (!v) cliBlock = null;
  updateState();
  refreshUi();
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
    case 'done': setBusy(false); setActivity(''); sendNext(); break;
    default: break;
  }
}

// Messages typed while the agent is working wait here and go out one by one when it finishes.
let queued = [];

function sendNext() {
  const next = queued.shift();
  if (next) dispatch(next);
}

async function dispatch({ text, images, mode: sendMode }) {
  setBusy(true);
  try {
    runMode = sendMode;
    await window.api.send({ text, images, mode: sendMode });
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

async function init() {
  info = await window.api.getInfo();
  currentAgent = info.selected;
  els.folder.textContent = info.workdir.length > 30 ? '…' + info.workdir.slice(-29) : info.workdir;
  els.folder.title = info.workdir;
  fillAgents();
  refreshUi();
  useModeAgent();
  renderEmpty();
}

els.agent.addEventListener('change', () => pickAgent(els.agent.value));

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
  setActivity('');
  els.messages.textContent = '';
  attachments = [];
  renderAttachments();
  queued = [];
  setBusy(false);
  renderEmpty();
});

for (const b of document.querySelectorAll('button.mode')) b.addEventListener('click', () => setMode(b.dataset.mode));
setMode(mode);
init();
