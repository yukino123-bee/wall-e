export interface AgentListItem {
  id: string;
  label: string;
  group: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  category: string;
  source: string;
  path: string;
}

export interface AppInfo {
  workdir: string;
  agents: AgentListItem[];
  selected: string;
  detecting: boolean;
  skills: SkillInfo[];
  enabledSkills: string[];
  hotkey: string;
  modeAgents: Record<string, string>;
}

export interface AgentsUpdatedPayload {
  agents: AgentListItem[];
  selected: string;
  detecting: boolean;
}

export interface SelectAgentResult {
  ok: boolean;
  id: string;
  needsConfirm?: boolean;
  pendingId?: string;
  agentLabel?: string;
}

export interface SendResult {
  ok: boolean;
  needsConfirm?: boolean;
  pendingId?: string;
  agentLabel?: string;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'cli-start' }
  | { type: 'cli-data'; text: string }
  | { type: 'cli-activity'; text: string }
  | { type: 'cli-end'; message: string; ok: boolean }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface AutoMessagePayload {
  summary: string;
  prompt: string;
  mode?: string;
}

export interface CompletionNotice {
  title: string;
  headline: string;
  when: string;
  durationLabel: string;
  primaryLocation: string;
  openTarget: string;
  locations: string[];
  summaryPreview: string;
  notificationBody: string;
  brainNote: string;
}

export interface LoqCompletePayload {
  notice: CompletionNotice;
}

export interface SelectionRect {
  x: number;
  y: number;
  w: number;
  h: number;
  vw: number;
  vh: number;
}
