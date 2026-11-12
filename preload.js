'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, cb) {
  ipcRenderer.on(channel, (_e, payload) => cb(payload));
}

contextBridge.exposeInMainWorld('api', {
  // toggle button
  toggleDragStart: (x, y) => ipcRenderer.send('toggle:drag-start', { x, y }),
  toggleDragMove: (x, y) => ipcRenderer.send('toggle:drag-move', { x, y }),
  toggleDragEnd: () => ipcRenderer.send('toggle:drag-end'),
  toggleClick: () => ipcRenderer.send('toggle:click'),
  toggleMenu: () => ipcRenderer.send('toggle:menu'),

  // snip overlay
  onSnipInit: (cb) => on('snip:init', cb),
  snipReady: () => ipcRenderer.send('snip:ready'),
  snipDone: (rect) => ipcRenderer.send('snip:done', rect),
  snipCancel: () => ipcRenderer.send('snip:cancel'),

  // pointer ring (show me where ...)
  onPointer: (cb) => on('pointer:show', cb),

  // chat
  getInfo: () => ipcRenderer.invoke('app:info'),
  quota: () => ipcRenderer.invoke('quota:get'),
  selectAgent: (id) => ipcRenderer.invoke('agent:select', id),
  send: (payload) => ipcRenderer.invoke('chat:send', payload),
  getFilePath: (file) => webUtils.getPathForFile(file),
  stop: () => ipcRenderer.send('chat:stop'),
  newChat: () => ipcRenderer.send('chat:new'),
  closeChat: () => ipcRenderer.send('chat:close'),
  musicSearch: (q) => ipcRenderer.invoke('music:search', q),
  musicStream: (id) => ipcRenderer.invoke('music:stream', id),
  evolvePending: () => ipcRenderer.invoke('evolve:pending'),
  evolveDecide: (approve, reason) => ipcRenderer.invoke('evolve:decide', { approve, reason }),
  actAnswer: (id, yes) => ipcRenderer.send('look:act-answer', { id, yes }),
  showChat: () => ipcRenderer.send('chat:show'),
  onToggleWorking: (cb) => on('toggle:working', cb),
  startSnip: () => ipcRenderer.send('snip:start'),
  onChatEvent: (cb) => on('chat:event', cb),
  onSnip: (cb) => on('chat:snip', cb),
  onReset: (cb) => on('chat:reset', cb),
});
