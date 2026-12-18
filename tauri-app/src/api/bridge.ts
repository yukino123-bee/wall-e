import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type {
  AgentsUpdatedPayload,
  AppInfo,
  AutoMessagePayload,
  ChatEvent,
  LoqCompletePayload,
  SelectionRect,
  SelectAgentResult,
  SendResult,
} from '../types';

export const api = {
  getInfo: () => invoke<AppInfo>('get_info'),
  refreshAgents: () => invoke<AgentsUpdatedPayload>('refresh_agents'),
  selectAgent: (id: string, confirmed?: boolean, dontAskAgain?: boolean) =>
    invoke<SelectAgentResult>('select_agent', {
      id,
      confirmed,
      dontAskAgain,
    }),
  confirmCliPermission: (id: string, dontAskAgain: boolean) =>
    invoke<boolean>('confirm_cli_permission', { id, dontAskAgain }),
  setSkills: (names: string[]) => invoke<string[]>('set_skills', { names }),
  send: (payload: { text: string; images: string[]; mode?: string }) =>
    invoke<SendResult>('chat_send', { payload }),
  stop: () => invoke<void>('chat_stop'),
  newChat: () => invoke<void>('chat_new'),
  closeChat: () => invoke<void>('chat_close'),
  showChat: () => invoke<void>('chat_show'),
  revealPath: (targetPath: string) =>
    invoke<{ ok: boolean; error?: string }>('reveal_path', { targetPath }),

  // Toggle window
  toggleDragStart: (x: number, y: number) => invoke<void>('toggle_drag_start', { x, y }),
  toggleDragMove: (x: number, y: number) => invoke<void>('toggle_drag_move', { x, y }),
  toggleDragEnd: () => invoke<void>('toggle_drag_end'),
  toggleClick: () => invoke<void>('toggle_click'),
  toggleMenu: () => invoke<void>('toggle_menu'),

  // Snip overlay
  startSnip: () => invoke<void>('start_snip'),
  snipGetImage: () => invoke<string | null>('snip_get_image'),
  snipReady: () => invoke<void>('snip_ready'),
  snipDone: (rect: SelectionRect) => invoke<void>('snip_done', { rect }),
  snipCancel: () => invoke<void>('snip_cancel'),
  readClipboardImage: () => invoke<string | null>('read_clipboard_image'),

  // Event subscriptions
  onAgentsUpdated: (cb: (payload: AgentsUpdatedPayload) => void): Promise<UnlistenFn> =>
    listen<AgentsUpdatedPayload>('agents:updated', (e) => cb(e.payload)),
  onChatEvent: (cb: (ev: ChatEvent) => void): Promise<UnlistenFn> =>
    listen<ChatEvent>('chat:event', (e) => cb(e.payload)),
  onAutoMessage: (cb: (payload: AutoMessagePayload) => void): Promise<UnlistenFn> =>
    listen<AutoMessagePayload>('chat:auto-message', (e) => cb(e.payload)),
  onLoqComplete: (cb: (payload: LoqCompletePayload) => void): Promise<UnlistenFn> =>
    listen<LoqCompletePayload>('chat:loq-complete', (e) => cb(e.payload)),
  onSnip: (cb: (dataUrl: string) => void): Promise<UnlistenFn> =>
    listen<string>('chat:snip', (e) => cb(e.payload)),
  onReset: (cb: () => void): Promise<UnlistenFn> =>
    listen<void>('chat:reset', () => cb()),
  onToggleWorking: (cb: (working: boolean) => void): Promise<UnlistenFn> =>
    listen<boolean>('toggle:working', (e) => cb(Boolean(e.payload))),
  onSnipInit: (cb: (payload: { dataUrl: string }) => void): Promise<UnlistenFn> =>
    listen<{ dataUrl: string }>('snip:init', (e) => cb(e.payload)),
  onFileDrop: (cb: (paths: string[]) => void): Promise<UnlistenFn> =>
    getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === 'drop' && event.payload.paths.length > 0) {
        cb(event.payload.paths);
      }
    }),
};
