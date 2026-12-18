'use strict';
const $ = (id) => document.getElementById(id);
const els = {
  folder: $('folder'), state: $('state'), stateText: $('stateText'),
  agentTabs: $('agentTabs'), agent: $('agentSelect'),
  btnControls: $('btnControls'), activeCli: $('activeCli'), controls: $('controls'),
  refreshAgents: $('btnRefreshAgents'), agentStatus: $('agentStatus'),
  skillBtn: $('skillBtn'), skillSelection: $('skillSelection'), skillPanel: $('skillPanel'),
  messages: $('messages'), attachments: $('attachments'), input: $('input'),
  activity: $('activity'), send: $('btnSend'), stop: $('btnStop'),
};

let info = { agents: [], skills: [], enabledSkills: [] };
let currentAgent = '';
let currentGroup = '';
const lastModelByGroup = new Map();
let enabledSkills = new Set();
let attachments = [];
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

function refreshUi() {
  els.send.disabled = false;
  els.stop.hidden = !(busy && cliBlock);
}

function updateState() {
  els.stateText.textContent = busy ? 'Thinking...' : 'Idle';
  els.state.classList.toggle('active', busy);
}

async function pickAgent(id) {
  const res = await window.api.selectAgent(id);
  currentAgent = res.id;
  const picked = info.agents.find((a) => a.id === currentAgent);
  if (picked) {
    currentGroup = picked.group || 'Other';
    lastModelByGroup.set(currentGroup, picked.id);
  }
  fillAgents();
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

async function dispatch({ text, images, mode }) {
  setBusy(true);
  try {
    await window.api.send({ text, images, mode: mode || 'chat' });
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
  enqueue({ text, images, mode: 'chat' });
}

function enqueue(job) {
  if (busy) { queued.push(job); setActivity(`${queued.length} message${queued.length > 1 ? 's' : ''} waiting`); return; }
  dispatch(job);
}

function setDetecting(on) {
  els.refreshAgents.setAttribute('aria-disabled', String(Boolean(on)));
  if (on) setAgentStatus('Checking agents…');
  else if (els.agentStatus.textContent === 'Checking agents…') setAgentStatus('');
}

function setAgentStatus(message, error = false) {
  els.agentStatus.textContent = message;
  els.agentStatus.toggleAttribute('data-error', error);
}

function fillAgents() {
  const groups = new Map();
  for (const a of info.agents) {
    const g = a.group || 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(a);
  }
  const activeItem = info.agents.find((a) => a.id === currentAgent);
  const cliName = activeItem?.group === 'Custom' ? activeItem.label : activeItem?.group || activeItem?.label;
  els.activeCli.textContent = cliName || 'Select CLI';
  if (activeItem) {
    currentGroup = activeItem.group || 'Other';
    lastModelByGroup.set(currentGroup, activeItem.id);
  } else if (!groups.has(currentGroup)) {
    currentGroup = groups.keys().next().value || '';
  }

  const focusedGroup = els.agentTabs.contains(document.activeElement) ? document.activeElement.textContent : '';
  els.agentTabs.textContent = '';
  for (const [groupName, items] of groups) {
    const tab = el('button', 'agent-tab', groupName);
    tab.type = 'button';
    tab.setAttribute('aria-pressed', String(groupName === currentGroup));
    tab.title = `${groupName} (${items.length} model${items.length === 1 ? '' : 's'})`;
    tab.addEventListener('click', () => {
      if (groupName === currentGroup) return;
      const remembered = lastModelByGroup.get(groupName);
      const target = items.find((a) => a.id === remembered) || items[0];
      pickAgent(target.id);
    });
    els.agentTabs.appendChild(tab);
    if (groupName === focusedGroup) tab.focus();
  }

  els.agent.textContent = '';
  const visibleItems = groups.get(currentGroup) || info.agents;
  els.agent.disabled = !visibleItems.length;
  if (!visibleItems.length) {
    els.agentTabs.appendChild(el('div', 'agent-empty', 'No agents detected'));
    els.agent.appendChild(el('option', null, 'No models available'));
    return;
  }
  const parent = currentGroup ? document.createElement('optgroup') : els.agent;
  if (currentGroup) {
    parent.label = currentGroup;
    els.agent.appendChild(parent);
  }
  for (const a of visibleItems) {
    const o = el('option', null, a.label);
    o.value = a.id;
    parent.appendChild(o);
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

function updateSkillBtn() {
  const list = info.skills || [];
  const validNames = new Set(list.map((s) => s.name));
  const picked = Array.from(enabledSkills).filter((n) => validNames.has(n));
  if (!picked.length) {
    els.skillSelection.textContent = list.length ? `None (${list.length} available)` : 'No skills found';
    els.skillBtn.title = 'Click to choose skills';
  } else if (picked.length <= 2) {
    els.skillSelection.textContent = picked.join(', ');
    els.skillBtn.title = picked.join(', ');
  } else {
    els.skillSelection.textContent = `${picked.length} skills active`;
    els.skillBtn.title = picked.join(', ');
  }
}

async function toggleSkill(name) {
  if (enabledSkills.has(name)) enabledSkills.delete(name); else enabledSkills.add(name);
  const saved = await window.api.setSkills(Array.from(enabledSkills));
  enabledSkills = new Set(saved);
  renderSkills();
}

function renderSkills() {
  const focusedSkill = els.skillPanel.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : '';
  const scrollTop = els.skillPanel.scrollTop;
  let focusedSwitch;
  els.skillPanel.textContent = '';
  const list = info.skills || [];
  if (!list.length) {
    els.skillPanel.appendChild(el('div', 'sempty', 'No skills found'));
    updateSkillBtn();
    return;
  }
  for (const s of list) {
    const row = el('div', 'srow');
    if (s.description) row.title = s.description;
    const left = el('span', 'sname', s.name);
    if (s.source) left.appendChild(el('small', null, s.source));
    const sw = el('button', 'switch');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(enabledSkills.has(s.name)));
    sw.setAttribute('aria-label', s.name);
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSkill(s.name);
    });
    row.append(left, sw);
    els.skillPanel.appendChild(row);
    if (s.name === focusedSkill) focusedSwitch = sw;
  }
  els.skillPanel.scrollTop = scrollTop;
  focusedSwitch?.focus({ preventScroll: true });
  updateSkillBtn();
}

function setSkillPanelOpen(open) {
  els.skillPanel.hidden = !open;
  els.skillBtn.setAttribute('aria-expanded', String(open));
}

function setControlsOpen(open) {
  els.controls.hidden = !open;
  els.btnControls.setAttribute('aria-expanded', String(open));
  if (!open) setSkillPanelOpen(false);
}

async function init() {
  info = await window.api.getInfo();
  currentAgent = info.selected;
  info.skills = info.skills || [];
  enabledSkills = new Set(info.enabledSkills || []);
  els.folder.textContent = info.workdir.length > 30 ? '…' + info.workdir.slice(-29) : info.workdir;
  els.folder.title = info.workdir;
  setDetecting(info.detecting);
  fillAgents();
  renderSkills();
  refreshUi();
  renderEmpty();
}

els.btnControls.addEventListener('click', (e) => {
  e.stopPropagation();
  setControlsOpen(els.controls.hidden);
});
els.skillBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  setSkillPanelOpen(els.skillPanel.hidden);
});
document.addEventListener('click', (e) => {
  if (!els.skillPanel.hidden && !els.skillPanel.contains(e.target) && !els.skillBtn.contains(e.target)) {
    setSkillPanelOpen(false);
  }
  if (!els.controls.hidden && !els.controls.contains(e.target) && !els.btnControls.contains(e.target)) {
    setControlsOpen(false);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!els.skillPanel.hidden) {
      setSkillPanelOpen(false);
      els.skillBtn.focus();
    } else if (!els.controls.hidden) {
      setControlsOpen(false);
      els.btnControls.focus();
    }
  }
});

els.agent.addEventListener('change', () => pickAgent(els.agent.value));
els.refreshAgents.addEventListener('click', async () => {
  if (els.refreshAgents.getAttribute('aria-disabled') === 'true') return;
  setDetecting(true);
  try {
    const res = await window.api.refreshAgents();
    if (res) {
      info.agents = res.agents;
      currentAgent = res.selected;
      fillAgents();
    }
    setAgentStatus(res ? 'Agents refreshed' : 'Refresh unavailable', !res);
  } catch {
    setAgentStatus('Refresh failed. Try again.', true);
  } finally {
    setDetecting(false);
  }
});
window.api.onAgentsUpdated((res) => {
  if (!res) return;
  info.agents = res.agents;
  currentAgent = res.selected;
  setDetecting(res.detecting);
  fillAgents();
});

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
// Stop the window from opening a file that was dropped outside the inputs
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (!els.input.contains(e.target)) {
    e.preventDefault();
  }
});
els.send.addEventListener('click', send);
els.stop.addEventListener('click', () => { queued = []; window.api.stop(); });
$('btnSnip').addEventListener('click', () => window.api.startSnip());
$('btnNew').addEventListener('click', () => window.api.newChat());

window.api.onChatEvent(handleEvent);
if (window.api.onAutoMessage) {
  window.api.onAutoMessage((payload) => {
    if (!payload || !payload.prompt) return;
    const card = el('div', 'msg loq-alert');
    card.appendChild(el('div', 'loq-alert-badge', 'LOQ tool error'));
    card.appendChild(el('div', null, payload.summary || 'The LOQ tool reported an error.'));
    add(card);
    enqueue({ text: payload.prompt, images: [], mode: payload.mode || 'chat' });
  });
}
if (window.api.onLoqComplete) {
  window.api.onLoqComplete((payload) => {
    if (!payload || !payload.notice) return;
    const { notice } = payload;
    const card = el('div', 'msg loq-done');
    card.appendChild(el('div', 'loq-done-badge', notice.title || 'LOQ Finished'));
    card.appendChild(el('div', 'loq-done-head', notice.headline));
    if (Array.isArray(notice.locations) && notice.locations.length) {
      const locWrap = el('div', 'loq-done-where');
      locWrap.appendChild(el('span', 'loq-done-lbl', 'Where: '));
      locWrap.appendChild(el('code', null, notice.locations.join('\n')));
      card.appendChild(locWrap);
    }
    if (notice.summaryPreview) {
      card.appendChild(el('div', 'loq-done-summary', notice.summaryPreview));
    }
    if (notice.openTarget && window.api.revealPath) {
      const actions = el('div', 'actions');
      const btn = el('button', 'loq-open-btn', 'Open in Explorer');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        window.api.revealPath(notice.openTarget);
      });
      actions.appendChild(btn);
      card.appendChild(actions);
    }
    add(card);
  });
}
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

init();
