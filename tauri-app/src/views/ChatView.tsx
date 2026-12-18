import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/bridge';
import { tidy } from '../utils/tidy';
import type {
  AgentListItem,
  AppInfo,
  ChatEvent,
  CompletionNotice,
} from '../types';
import '../styles/chat.css';

type MessageItem =
  | { id: string; kind: 'user'; text: string; images: string[] }
  | { id: string; kind: 'assistant'; text: string }
  | { id: string; kind: 'status'; text: string }
  | { id: string; kind: 'error'; text: string }
  | { id: string; kind: 'loq-alert'; summary: string }
  | { id: string; kind: 'loq-done'; notice: CompletionNotice };

interface PendingJob {
  text: string;
  images: string[];
  mode: string;
}

interface ConfirmPromptState {
  agentId: string;
  agentLabel: string;
  action: { type: 'select' } | { type: 'send'; job: PendingJob };
}

let nextMsgId = 1;
const uid = () => `m-${nextMsgId++}`;

async function pastedPng(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1568 / bmp.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return canvas.toDataURL('image/png');
  } catch {
    const rawUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = rawUrl;
    });
    const scale = Math.min(1, 1568 / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }
}

export function ChatView() {
  const [info, setInfo] = useState<AppInfo>({
    workdir: '',
    agents: [],
    selected: '',
    detecting: false,
    skills: [],
    enabledSkills: [],
    hotkey: '',
    modeAgents: {},
  });
  const [currentAgent, setCurrentAgent] = useState('');
  const [currentGroup, setCurrentGroup] = useState('');
  const [enabledSkills, setEnabledSkills] = useState<Set<string>>(new Set());
  const [controlsOpen, setControlsOpen] = useState(false);
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [agentStatus, setAgentStatus] = useState<{ text: string; error: boolean }>({
    text: '',
    error: false,
  });

  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [inputText, setInputText] = useState('');
  const [busy, setBusy] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [activity, setActivity] = useState('');
  const [confirmModal, setConfirmModal] = useState<ConfirmPromptState | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);

  const lastModelByGroupRef = useRef<Map<string, string>>(new Map());
  const queueRef = useRef<PendingJob[]>([]);
  const busyRef = useRef(false);
  const cliRawRef = useRef('');
  const streamingIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const btnControlsRef = useRef<HTMLButtonElement | null>(null);
  const skillPanelRef = useRef<HTMLDivElement | null>(null);
  const skillBtnRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pasteFiredRef = useRef(false);

  const scrollDown = useCallback(() => {
    const el = messagesEndRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    scrollDown();
  }, [messages, scrollDown]);

  const groups = useMemo(() => {
    const map = new Map<string, AgentListItem[]>();
    for (const a of info.agents) {
      const g = a.group || 'Other';
      const arr = map.get(g) ?? [];
      arr.push(a);
      map.set(g, arr);
    }
    return map;
  }, [info.agents]);

  const activeItem = useMemo(
    () => info.agents.find((a) => a.id === currentAgent),
    [info.agents, currentAgent],
  );

  const activeCliName =
    activeItem?.group === 'Custom'
      ? activeItem.label
      : activeItem?.group || activeItem?.label || 'Select CLI';

  useEffect(() => {
    if (activeItem) {
      const g = activeItem.group || 'Other';
      setCurrentGroup(g);
      lastModelByGroupRef.current.set(g, activeItem.id);
    } else if (!groups.has(currentGroup)) {
      const first = groups.keys().next().value ?? '';
      setCurrentGroup(first);
    }
  }, [activeItem, groups, currentGroup]);

  const dispatch = useCallback(async (job: PendingJob) => {
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await api.send({
        text: job.text,
        images: job.images,
        mode: job.mode || 'chat',
      });
      if (res?.needsConfirm && res.pendingId) {
        busyRef.current = false;
        setBusy(false);
        setDontAskAgain(false);
        setConfirmModal({
          agentId: res.pendingId,
          agentLabel: res.agentLabel || res.pendingId,
          action: { type: 'send', job },
        });
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { id: uid(), kind: 'error', text: String(err) },
      ]);
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const enqueue = useCallback(
    (job: PendingJob) => {
      if (busyRef.current) {
        queueRef.current.push(job);
        const len = queueRef.current.length;
        setActivity(`${len} message${len > 1 ? 's' : ''} waiting`);
        return;
      }
      void dispatch(job);
    },
    [dispatch],
  );

  const sendNext = useCallback(() => {
    const next = queueRef.current.shift();
    if (next) void dispatch(next);
  }, [dispatch]);

  const handleChatEvent = useCallback(
    (ev: ChatEvent) => {
      switch (ev.type) {
        case 'text':
          setMessages((prev) => [...prev, { id: uid(), kind: 'assistant', text: ev.text }]);
          break;
        case 'cli-start': {
          const id = uid();
          cliRawRef.current = '';
          streamingIdRef.current = id;
          setStreamingId(id);
          setMessages((prev) => [...prev, { id, kind: 'assistant', text: '' }]);
          break;
        }
        case 'cli-data': {
          const id = streamingIdRef.current;
          if (!id) break;
          cliRawRef.current += ev.text;
          const formatted = tidy(cliRawRef.current);
          setMessages((prev) =>
            prev.map((m) => (m.id === id && m.kind === 'assistant' ? { ...m, text: formatted } : m)),
          );
          break;
        }
        case 'cli-activity':
          setActivity(ev.text || '');
          break;
        case 'cli-end': {
          const id = streamingIdRef.current;
          const formatted = tidy(cliRawRef.current);
          streamingIdRef.current = null;
          setStreamingId(null);
          setActivity('');
          setMessages((prev) => {
            const updated = prev
              .map((m) =>
                m.id === id && m.kind === 'assistant' ? { ...m, text: formatted } : m,
              )
              .filter((m) => !(m.id === id && m.kind === 'assistant' && !m.text.trim()));
            return [...updated, { id: uid(), kind: 'status', text: ev.message }];
          });
          break;
        }
        case 'error':
          setMessages((prev) => [...prev, { id: uid(), kind: 'error', text: ev.message }]);
          break;
        case 'done':
          busyRef.current = false;
          streamingIdRef.current = null;
          setStreamingId(null);
          setBusy(false);
          setActivity('');
          sendNext();
          break;
      }
    },
    [sendNext],
  );

  useEffect(() => {
    let active = true;
    void api.getInfo().then((data) => {
      if (!active) return;
      setInfo(data);
      setCurrentAgent(data.selected);
      setEnabledSkills(new Set(data.enabledSkills || []));
      setDetecting(Boolean(data.detecting));
      if (data.detecting) {
        setAgentStatus({ text: 'Checking agents…', error: false });
      }
    });

    const unsubs = [
      api.onAgentsUpdated((res) => {
        setInfo((prev) => ({ ...prev, agents: res.agents, selected: res.selected, detecting: res.detecting }));
        setCurrentAgent(res.selected);
        setDetecting(res.detecting);
        if (!res.detecting) {
          setAgentStatus((prev) =>
            prev.text === 'Checking agents…' ? { text: '', error: false } : prev,
          );
        }
      }),
      api.onChatEvent(handleChatEvent),
      api.onAutoMessage((payload) => {
        if (!payload?.prompt) return;
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            kind: 'loq-alert',
            summary: payload.summary || 'The LOQ tool reported an error.',
          },
        ]);
        enqueue({ text: payload.prompt, images: [], mode: payload.mode || 'chat' });
      }),
      api.onLoqComplete((payload) => {
        if (!payload?.notice) return;
        setMessages((prev) => [
          ...prev,
          { id: uid(), kind: 'loq-done', notice: payload.notice },
        ]);
      }),
      api.onSnip((url) => {
        setAttachments((prev) => [...prev, url]);
        inputRef.current?.focus();
      }),
      api.onReset(() => {
        setActivity('');
        setMessages([]);
        setAttachments([]);
        queueRef.current = [];
        busyRef.current = false;
        streamingIdRef.current = null;
        setStreamingId(null);
        setBusy(false);
      }),
      api.onFileDrop((paths) => {
        if (!paths.length) return;
        const formatted = paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
        setInputText((prev) => {
          const lead = prev && !/\s$/.test(prev) ? ' ' : '';
          return `${prev}${lead}${formatted} `;
        });
        inputRef.current?.focus();
      }),
    ];

    return () => {
      active = false;
      for (const p of unsubs) void p.then((u) => u());
    };
  }, [handleChatEvent, enqueue]);

  // Dismiss dropdowns on outside click / Escape
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        skillPanelOpen &&
        skillPanelRef.current &&
        !skillPanelRef.current.contains(target) &&
        skillBtnRef.current &&
        !skillBtnRef.current.contains(target)
      ) {
        setSkillPanelOpen(false);
      }
      if (
        controlsOpen &&
        controlsRef.current &&
        !controlsRef.current.contains(target) &&
        btnControlsRef.current &&
        !btnControlsRef.current.contains(target)
      ) {
        setControlsOpen(false);
        setSkillPanelOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmModal) {
        setConfirmModal(null);
      } else if (skillPanelOpen) {
        setSkillPanelOpen(false);
        skillBtnRef.current?.focus();
      } else if (controlsOpen) {
        setControlsOpen(false);
        btnControlsRef.current?.focus();
      }
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [controlsOpen, skillPanelOpen, confirmModal]);

  const pickAgent = async (id: string) => {
    const res = await api.selectAgent(id);
    if (res.needsConfirm && res.pendingId) {
      setDontAskAgain(false);
      setConfirmModal({
        agentId: res.pendingId,
        agentLabel: res.agentLabel || res.pendingId,
        action: { type: 'select' },
      });
      return;
    }
    setCurrentAgent(res.id);
    const picked = info.agents.find((a) => a.id === res.id);
    if (picked) {
      const g = picked.group || 'Other';
      setCurrentGroup(g);
      lastModelByGroupRef.current.set(g, picked.id);
    }
  };

  const handleConfirmApprove = async () => {
    if (!confirmModal) return;
    const modal = confirmModal;
    setConfirmModal(null);
    if (modal.action.type === 'select') {
      const res = await api.selectAgent(modal.agentId, true, dontAskAgain);
      setCurrentAgent(res.id);
    } else {
      await api.confirmCliPermission(modal.agentId, dontAskAgain);
      void dispatch(modal.action.job);
    }
  };

  const handleRefreshAgents = async () => {
    if (detecting) return;
    setDetecting(true);
    setAgentStatus({ text: 'Checking agents…', error: false });
    try {
      const res = await api.refreshAgents();
      setInfo((prev) => ({ ...prev, agents: res.agents, selected: res.selected }));
      setCurrentAgent(res.selected);
      setAgentStatus({ text: 'Agents refreshed', error: false });
    } catch {
      setAgentStatus({ text: 'Refresh failed. Try again.', error: true });
    } finally {
      setDetecting(false);
    }
  };

  const toggleSkill = async (name: string) => {
    const next = new Set(enabledSkills);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    const saved = await api.setSkills(Array.from(next));
    setEnabledSkills(new Set(saved));
  };

  const handleSend = () => {
    const text = inputText.trim();
    const images = attachments.slice();
    if (!text && !images.length) return;
    setInputText('');
    setAttachments([]);
    setMessages((prev) => [...prev, { id: uid(), kind: 'user', text, images }]);
    enqueue({ text, images, mode: 'chat' });
  };

  const folderDisplay =
    info.workdir.length > 30 ? '…' + info.workdir.slice(-29) : info.workdir;

  const visibleModels = groups.get(currentGroup) ?? info.agents;

  const validSkillNames = new Set(info.skills.map((s) => s.name));
  const pickedSkills = Array.from(enabledSkills).filter((n) => validSkillNames.has(n));
  const skillLabel = !pickedSkills.length
    ? info.skills.length
      ? `None (${info.skills.length} available)`
      : 'No skills found'
    : pickedSkills.length <= 2
      ? pickedSkills.join(', ')
      : `${pickedSkills.length} skills active`;

  return (
    <div className="chat-root">
      <div className="chat-chrome">
        <header>
          <div className="titlebar">
            <img
              id="appTitle"
              className="wordmark"
              src="/loq-wordmark.svg"
              alt="LOQ"
              width={74}
              height={26}
            />
            <div className={`state${busy ? ' active' : ''}`} id="state" role="status">
              <span className="dot" aria-hidden="true" />
              <span id="stateText">{busy ? 'Thinking...' : 'Idle'}</span>
            </div>
          </div>
          <button
            ref={btnControlsRef}
            id="btnControls"
            className="hbtn controls-toggle chevron"
            type="button"
            aria-expanded={controlsOpen}
            aria-controls="controls"
            title="Agent, model & skills"
            onClick={(e) => {
              e.stopPropagation();
              setControlsOpen((v) => {
                if (v) setSkillPanelOpen(false);
                return !v;
              });
            }}
          >
            <svg className="action-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m5 7 5 5-5 5m8 0h6" />
            </svg>
            <span id="activeCli">{activeCliName}</span>
          </button>
        </header>

        <div className="toolbar">
          <div className="folder" id="folder" title={info.workdir}>
            {folderDisplay}
          </div>
          <div className="hactions">
            <button
              id="btnSnip"
              className="hbtn snip-action"
              type="button"
              onClick={() => void api.startSnip()}
            >
              <svg className="action-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 4H5a1 1 0 0 0-1 1v3m12-4h3a1 1 0 0 1 1 1v3M4 16v3a1 1 0 0 0 1 1h3m8 0h3a1 1 0 0 0 1-1v-3M9 12h6m-3-3v6" />
              </svg>
              Snip
            </button>
            <button
              id="btnNew"
              className="hbtn new-action"
              type="button"
              onClick={() => void api.newChat()}
            >
              <svg className="action-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              New chat
            </button>
          </div>
        </div>

        <div ref={controlsRef} id="controls" className="controls-dropdown" hidden={!controlsOpen}>
          <div className="provider-heading">
            <span id="agentLabel" className="field-label">
              Agent
            </span>
            <span id="agentStatus" role="status" data-error={agentStatus.error ? 'true' : undefined}>
              {agentStatus.text}
            </span>
            <button
              id="btnRefreshAgents"
              className="icon refresh"
              type="button"
              title="Refresh agents and models"
              aria-label="Refresh agents and models"
              aria-disabled={detecting}
              onClick={() => void handleRefreshAgents()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 7v5h-5M4 17v-5h5M5.4 8a7 7 0 0 1 11.5-2L20 9m-16 6 3.1 3a7 7 0 0 0 11.5-2" />
              </svg>
            </button>
          </div>

          <div id="agentTabs" className="agent-tabs" role="group" aria-labelledby="agentLabel">
            {groups.size === 0 ? (
              <div className="agent-empty">No agents detected</div>
            ) : (
              Array.from(groups.entries()).map(([groupName, items]) => (
                <button
                  key={groupName}
                  type="button"
                  className="agent-tab"
                  aria-pressed={groupName === currentGroup}
                  title={`${groupName} (${items.length} model${items.length === 1 ? '' : 's'})`}
                  onClick={() => {
                    if (groupName === currentGroup) return;
                    const remembered = lastModelByGroupRef.current.get(groupName);
                    const target = items.find((a) => a.id === remembered) || items[0];
                    if (target) void pickAgent(target.id);
                  }}
                >
                  {groupName}
                </button>
              ))
            )}
          </div>

          <div className="agentrow">
            <label className="field-label" htmlFor="agentSelect">
              Model
            </label>
            <div className="model-field chevron">
              <select
                id="agentSelect"
                value={currentAgent}
                disabled={visibleModels.length === 0}
                onChange={(e) => void pickAgent(e.target.value)}
              >
                {visibleModels.length === 0 ? (
                  <option value="">No models available</option>
                ) : currentGroup ? (
                  <optgroup label={currentGroup}>
                    {visibleModels.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  visibleModels.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="agentrow">
            <span id="skillsLabel" className="field-label">
              Skills
            </span>
            <button
              ref={skillBtnRef}
              id="skillBtn"
              className="skillbtn chevron"
              type="button"
              aria-expanded={skillPanelOpen}
              aria-controls="skillPanel"
              aria-labelledby="skillsLabel skillSelection"
              title={pickedSkills.length ? pickedSkills.join(', ') : 'Click to choose skills'}
              onClick={(e) => {
                e.stopPropagation();
                setSkillPanelOpen((v) => !v);
              }}
            >
              <span id="skillSelection">{skillLabel}</span>
            </button>
          </div>

          <div ref={skillPanelRef} id="skillPanel" className="skillpanel" hidden={!skillPanelOpen}>
            {info.skills.length === 0 ? (
              <div className="sempty">No skills found</div>
            ) : (
              info.skills.map((s) => (
                <div
                  key={s.name}
                  className="srow"
                  title={s.description || undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleSkill(s.name);
                  }}
                >
                  <span className="sname">
                    {s.name}
                    {s.source && <small>{s.source}</small>}
                  </span>
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-checked={enabledSkills.has(s.name)}
                    aria-label={s.name}
                  />
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <main ref={messagesEndRef} id="messages">
        {messages.length === 0 ? (
          <div className="empty" id="empty">
            <div className="e-title">Snip your screen and ask</div>
            <div>
              {info.hotkey ? (
                <>
                  Press <kbd>{info.hotkey.replace('Control', 'Ctrl')}</kbd> or click Snip, then
                  describe what you need.
                </>
              ) : (
                'Click Snip, then describe what you need.'
              )}
            </div>
          </div>
        ) : (
          messages.map((m) => {
            if (m.kind === 'user') {
              return (
                <div key={m.id} className="msg user">
                  {m.images.length > 0 && (
                    <div className="thumbs">
                      {m.images.map((url, idx) => (
                        <img key={idx} src={url} alt="" />
                      ))}
                    </div>
                  )}
                  {m.text && <div>{m.text}</div>}
                </div>
              );
            }
            if (m.kind === 'assistant') {
              return (
                <div key={m.id} className="msg assistant">
                  {m.text}
                </div>
              );
            }
            if (m.kind === 'status') {
              return (
                <div key={m.id} className="msg status">
                  {m.text}
                </div>
              );
            }
            if (m.kind === 'error') {
              return (
                <div key={m.id} className="msg error">
                  {m.text}
                </div>
              );
            }
            if (m.kind === 'loq-alert') {
              return (
                <div key={m.id} className="msg loq-alert">
                  <div className="loq-alert-badge">LOQ tool error</div>
                  <div>{m.summary}</div>
                </div>
              );
            }
            return (
              <div key={m.id} className="msg loq-done">
                <div className="loq-done-badge">{m.notice.title || 'LOQ Finished'}</div>
                <div className="loq-done-head">{m.notice.headline}</div>
                {m.notice.locations.length > 0 && (
                  <div className="loq-done-where">
                    <span className="loq-done-lbl">Where: </span>
                    <code>{m.notice.locations.join('\n')}</code>
                  </div>
                )}
                {m.notice.summaryPreview && (
                  <div className="loq-done-summary">{m.notice.summaryPreview}</div>
                )}
                {m.notice.openTarget && (
                  <div className="actions">
                    <button
                      type="button"
                      className="loq-open-btn"
                      onClick={() => void api.revealPath(m.notice.openTarget)}
                    >
                      Open in Explorer
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </main>

      <div id="activity" hidden={!activity}>
        {activity}
      </div>

      <div id="attachments" hidden={attachments.length === 0}>
        {attachments.map((url, idx) => (
          <div key={idx} className="att">
            <img src={url} alt="" />
            <button
              type="button"
              title="Remove"
              onClick={() =>
                setAttachments((prev) => prev.filter((_, i) => i !== idx))
              }
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <footer>
        <div className="composer">
          <textarea
            ref={inputRef}
            id="input"
            rows={2}
            aria-label="Message to LOQ"
            placeholder="Ask LOQ or describe a task…"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSend();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
                pasteFiredRef.current = false;
                window.setTimeout(async () => {
                  if (pasteFiredRef.current) return;
                  const nativeUrl = await api.readClipboardImage();
                  if (nativeUrl) {
                    setAttachments((prev) => [...prev, nativeUrl]);
                  }
                }, 60);
              }
            }}
            onPaste={async (e) => {
              pasteFiredRef.current = true;
              const dt = e.clipboardData;
              const fromItems = Array.from(dt?.items || [])
                .filter((i) => i.kind === 'file' && (i.type.startsWith('image/') || i.type === ''))
                .map((i) => i.getAsFile())
                .filter((f): f is File => Boolean(f));
              const fromFiles = Array.from(dt?.files || []).filter(
                (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name),
              );
              const files = fromItems.length ? fromItems : fromFiles;
              const plainText = dt?.getData('text/plain') || '';

              if (files.length) {
                e.preventDefault();
                const urls: string[] = [];
                for (const f of files) {
                  try {
                    urls.push(await pastedPng(f));
                  } catch {
                    /* try native clipboard fallback below */
                  }
                }
                if (urls.length) {
                  setAttachments((prev) => [...prev, ...urls]);
                  return;
                }
                const nativeUrl = await api.readClipboardImage();
                if (nativeUrl) {
                  setAttachments((prev) => [...prev, nativeUrl]);
                }
                return;
              }

              // WebView2 often omits Windows CF_DIB / Win+Shift+S screenshots from clipboardData.
              // When there is no plain text, ask Rust to read the native Windows clipboard image.
              if (!plainText) {
                const nativeUrl = await api.readClipboardImage();
                if (nativeUrl) {
                  e.preventDefault();
                  setAttachments((prev) => [...prev, nativeUrl]);
                }
              }
            }}
          />
          <div className="btncol">
            <button
              id="btnStop"
              className="danger"
              type="button"
              hidden={!(busy && streamingId)}
              onClick={() => {
                queueRef.current = [];
                void api.stop();
              }}
            >
              Stop
            </button>
            <button
              id="btnSend"
              className="primary send"
              type="button"
              title="Send"
              aria-label="Send"
              onClick={handleSend}
            >
              ↑
            </button>
          </div>
        </div>
      </footer>

      {confirmModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirmTitle">
          <div className="modal-card">
            <h2 id="confirmTitle" className="modal-title">
              Turn off permission prompts?
            </h2>
            <p className="modal-body">
              {confirmModal.agentLabel} will run without asking for permission. It can create,
              change, and delete files and run commands anywhere this Windows account can.
            </p>
            <label className="modal-check">
              <input
                type="checkbox"
                checked={dontAskAgain}
                onChange={(e) => setDontAskAgain(e.target.checked)}
              />
              Don&apos;t ask again
            </label>
            <div className="modal-actions">
              <button type="button" onClick={() => setConfirmModal(null)}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => void handleConfirmApprove()}>
                Turn off prompts
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
