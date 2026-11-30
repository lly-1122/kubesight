import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowDown,
  Bot,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cpu,
  Download,
  Edit3,
  FileDown,
  FlaskConical,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Microscope,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { WRITE_TOOLS, getAgentProfile } from '@/config/brand';
import {
  DEFAULT_GUARD_STATUS,
  DEEP_MODE_PROMPT_PREFIX,
  fetchGuardModeStatus,
  formatDeepModeRemaining,
  setGuardMode,
  type GuardModeStatus,
} from '@/lib/guardApi';
import {
  AUTO_ARCHIVE_OPTIONS,
  archiveOlderSessionsInState,
  archiveSessionInState,
  buildArchiveIndexMarkdown,
  getArchiveReason,
  groupArchivedByMonth,
  loadArchiveState,
  partitionSessions,
  restoreSessionInState,
  saveArchiveState,
  type AutoArchiveDays,
  type SessionArchiveState,
} from '@/lib/sessionArchive';
import { resourceTargetToHeadlampPath } from '@/lib/headlampLink';
import { classifySession } from '@/lib/sessionCategory';
import { formatSessionDisplay } from '@/lib/sessionTitleFormat';
import type { ApprovalPayload } from '@/lib/kagentApi';
import {
  extractAgentRef,
  extractResourceTarget,
  formatDurationMs,
  formatRelativeTime,
  parseSessionTasks,
} from '@/lib/taskParser';
import type {
  A2ATask,
  AgentResponse,
  PendingApproval,
  Session,
} from '@/types/kagent';
import { ApprovalDock } from './ApprovalDock';
import { ExecutionSteps } from './ExecutionSteps';
import { CopyTextButton } from './MarkdownView';
import { ReportExportModal } from './ReportExportModal';
import { StructuredReplyCard } from './StructuredReplyCard';

interface ChatWorkspaceProps {
  agents: AgentResponse[];
  sessions: Session[];
  selectedAgent: AgentResponse | null;
  activeSession: Session | null;
  tasks: A2ATask[];
  loadingTasks: boolean;
  isStreaming: boolean;
  submittingApproval: boolean;
  pendingSessionIds: Set<string>;
  getSessionTitle: (session: Session) => string;
  onSelectAgent: (agent: AgentResponse) => void;
  onSelectSession: (session: Session) => void;
  onNewChat: () => void;
  onRenameSession: (sessionId: string, newName: string) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onStopStreaming: () => void;
  onInspectSubagent: (subagentSessionId: string) => void;
  onOpenModelConfig: () => void;
  onOpenFaultDrill: () => void;
  onOpenHeadlamp: (path?: string) => void;
  prefillPrompt?: string;
  prefillNonce?: number;
  onSubmitApproval: (
    approval: PendingApproval,
    payload: ApprovalPayload,
    label: string,
  ) => Promise<void>;
}

export function ChatWorkspace({
  agents,
  sessions,
  selectedAgent,
  activeSession,
  tasks,
  loadingTasks,
  isStreaming,
  submittingApproval,
  pendingSessionIds,
  getSessionTitle,
  onSelectAgent,
  onSelectSession,
  onNewChat,
  onRenameSession,
  onDeleteSession,
  onSendMessage,
  onStopStreaming,
  onInspectSubagent,
  onOpenModelConfig,
  onOpenFaultDrill,
  onOpenHeadlamp,
  prefillPrompt,
  prefillNonce = 0,
  onSubmitApproval,
}: ChatWorkspaceProps) {
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  );
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true,
  );
  const [inspectorTab, setInspectorTab] = useState<'agent' | 'trace'>('agent');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSubagentSessions, setShowSubagentSessions] = useState(false);
  const [input, setInput] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [guardStatus, setGuardStatus] = useState<GuardModeStatus>(DEFAULT_GUARD_STATUS);
  const [switchingGuardMode, setSwitchingGuardMode] = useState(false);
  const [guardModeError, setGuardModeError] = useState<string | null>(null);
  const [sessionScope, setSessionScope] = useState<'active' | 'archived'>('active');
  const [sessionCategory, setSessionCategory] = useState<'qa' | 'alert'>('qa');
  const [archiveState, setArchiveState] = useState<SessionArchiveState>(() => loadArchiveState());
  const [archivePolicyOpen, setArchivePolicyOpen] = useState(false);
  const [archiveFeedback, setArchiveFeedback] = useState<string | null>(null);
  const [archiveNowMs, setArchiveNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setArchiveNowMs(Date.now()), 5 * 60_000);
    return () => window.clearInterval(id);
  }, []);

  const updateArchiveState = (next: SessionArchiveState) => {
    setArchiveState(next);
    saveArchiveState(next);
  };

  const showArchiveHint = (msg: string) => {
    setArchiveFeedback(msg);
    window.setTimeout(() => setArchiveFeedback(null), 2600);
  };

  const handleArchiveSession = (sessionId: string) => {
    if (pendingSessionIds.has(sessionId)) return;
    updateArchiveState(archiveSessionInState(archiveState, sessionId));
    showArchiveHint('已移入归档库，随时可翻看或还原');
  };

  const handleRestoreSession = (sessionId: string) => {
    updateArchiveState(restoreSessionInState(archiveState, sessionId));
    showArchiveHint('已还原到活跃列表并固定');
  };

  const handleBulkArchiveOld = () => {
    const hours = archiveState.autoArchiveDays > 0 ? archiveState.autoArchiveDays * 24 : 24;
    const { nextState, newlyArchivedCount } = archiveOlderSessionsInState(
      sessions,
      archiveState,
      pendingSessionIds,
      activeSession?.id,
      hours,
      Date.now(),
    );
    updateArchiveState(nextState);
    showArchiveHint(
      newlyArchivedCount > 0
        ? `已归档 ${newlyArchivedCount} 条历史会话`
        : '当前没有符合条件的可归档旧会话',
    );
  };

  useEffect(() => {
    let active = true;
    const syncGuard = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchGuardModeStatus()
        .then((st) => {
          if (active) setGuardStatus(st);
        })
        .catch(() => {
          // 轮询失败静默忽略，避免 unhandled rejection
        });
    };
    syncGuard();
    const timer = window.setInterval(syncGuard, 25_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const handleToggleTriageMode = async () => {
    if (switchingGuardMode) return;
    const nextMode = guardStatus.mode === 'deep' ? 'standard' : 'deep';
    setSwitchingGuardMode(true);
    setGuardModeError(null);
    try {
      const updated = await setGuardMode(nextMode, 15);
      setGuardStatus(updated);
    } catch (err) {
      setGuardModeError(err instanceof Error ? err.message : '模式切换失败');
    } finally {
      setSwitchingGuardMode(false);
    }
  };

  // 实时秒表已抽到 <LiveTurnStopwatch> 叶子组件，父组件不再持有 100ms 计时状态（消除整树 10fps 重渲染）。

  const [todayStartMs, setTodayStartMs] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      const next = d.getTime();
      setTodayStartMs((cur) => (cur === next ? cur : next));
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const appliedPrefillNonceRef = useRef(0);
  const agentMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!prefillPrompt || prefillNonce === 0 || appliedPrefillNonceRef.current === prefillNonce) {
      return;
    }
    appliedPrefillNonceRef.current = prefillNonce;
    const raf = window.requestAnimationFrame(() => {
      setInput(prefillPrompt);
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prefillPrompt.length, prefillPrompt.length);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [prefillPrompt, prefillNonce]);
  const deleteTimerRef = useRef<number | null>(null);
  const [scrolledAwaySessionId, setScrolledAwaySessionId] = useState<string | null>(null);

  const currentSessionKey = activeSession?.id || '__new__';
  const isNearBottom = scrolledAwaySessionId !== currentSessionKey;

  const parsed = useMemo(() => parseSessionTasks(tasks), [tasks]);

  const currentAgentRef = selectedAgent ? extractAgentRef(selectedAgent) : null;
  const currentProfile = getAgentProfile(currentAgentRef?.name || '');

  const subagentSessionCount = useMemo(
    () => sessions.filter((s) => s.source === 'agent').length,
    [sessions],
  );

  useEffect(() => {
    if (!agentMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (agentMenuRef.current && !agentMenuRef.current.contains(e.target as Node)) {
        setAgentMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAgentMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [agentMenuOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (typeof window === 'undefined') return;
      if (window.innerWidth < 768 && sidebarOpen) setSidebarOpen(false);
      if (window.innerWidth < 1280 && inspectorOpen) setInspectorOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen, inspectorOpen]);

  useEffect(() => {
    return () => {
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
    };
  }, []);

  const partitionedSessions = useMemo(() => {
    const visibleBase = sessions.filter((s) => {
      if (!showSubagentSessions && s.source === 'agent' && s.id !== activeSession?.id) {
        return false;
      }
      return true;
    });
    return partitionSessions(visibleBase, archiveState, pendingSessionIds, archiveNowMs);
  }, [sessions, showSubagentSessions, activeSession?.id, archiveState, pendingSessionIds, archiveNowMs]);

  // 告警会话判定（复用统一分类函数，见 src/lib/sessionCategory）
  const isAlertSession = (s: Session) => classifySession(s, getSessionTitle) === 'alert';

  const qaCount = useMemo(() => {
    const list =
      sessionScope === 'active'
        ? partitionedSessions.active
        : partitionedSessions.archived.map((x) => x.session);
    return list.filter((s) => !isAlertSession(s)).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionScope, partitionedSessions]);

  const alertCount = useMemo(() => {
    const list =
      sessionScope === 'active'
        ? partitionedSessions.active
        : partitionedSessions.archived.map((x) => x.session);
    return list.filter((s) => isAlertSession(s)).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionScope, partitionedSessions]);

  // 外部跳转 / 切换会话打开另一分类的会话时，自动切到其所属分类，避免当前会话“消失”；新建对话回问答
  useEffect(() => {
    if (!activeSession) {
      setSessionCategory('qa');
      return;
    }
    setSessionCategory(classifySession(activeSession, getSessionTitle) === 'alert' ? 'alert' : 'qa');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id]);

  const activeSessionArchiveReason = useMemo(() => {
    if (!activeSession) return null;
    return getArchiveReason(activeSession, archiveState, pendingSessionIds, archiveNowMs);
  }, [activeSession, archiveState, pendingSessionIds, archiveNowMs]);

  const groupedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = partitionedSessions.active.filter((s) => {
      if (isAlertSession(s) !== (sessionCategory === 'alert')) return false;
      if (!q) return true;
      return (
        getSessionTitle(s).toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q)
      );
    });

    const today: Session[] = [];
    const earlier: Session[] = [];
    for (const s of filtered) {
      const t = Date.parse(s.updated_at || s.created_at);
      if (!Number.isNaN(t) && t >= todayStartMs) {
        today.push(s);
      } else {
        earlier.push(s);
      }
    }
    return { today, earlier };
  }, [partitionedSessions, searchQuery, getSessionTitle, todayStartMs, sessionCategory]);

  const groupedArchivedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = partitionedSessions.archived.filter(({ session }) => {
      if (isAlertSession(session) !== (sessionCategory === 'alert')) return false;
      if (!q) return true;
      return (
        getSessionTitle(session).toLowerCase().includes(q) ||
        session.name.toLowerCase().includes(q)
      );
    });
    return groupArchivedByMonth(filtered);
  }, [partitionedSessions, searchQuery, getSessionTitle, sessionCategory]);

  const handleExportArchiveMarkdown = () => {
    const md = buildArchiveIndexMarkdown(partitionedSessions.archived, getSessionTitle);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kubesight-session-archive-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showArchiveHint(`已导出 ${partitionedSessions.archived.length} 条归档索引`);
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !isNearBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [tasks, isStreaming, isNearBottom]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [activeSession?.id]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom >= 120) {
      setScrolledAwaySessionId(currentSessionKey);
    } else if (scrolledAwaySessionId === currentSessionKey) {
      setScrolledAwaySessionId(null);
    }
  };

  const scrollToBottom = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setScrolledAwaySessionId(null);
  };

  const handleSubmit = async () => {
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput('');
    setScrolledAwaySessionId(null);
    const outgoing =
      guardStatus.mode === 'deep' && !text.startsWith('[详细排障模式')
        ? `${DEEP_MODE_PROMPT_PREFIX}${text}`
        : text;
    await onSendMessage(outgoing);
  };

  const handleCommitRename = async (sid: string) => {
    const trimmed = editingTitle.trim();
    setEditingSessionId(null);
    if (trimmed) {
      await onRenameSession(sid, trimmed);
    }
  };

  const handleRequestDelete = (sid: string) => {
    if (confirmDeleteId === sid) {
      setConfirmDeleteId(null);
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
      void onDeleteSession(sid);
      return;
    }
    setConfirmDeleteId(sid);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
    }
    deleteTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId(null);
      deleteTimerRef.current = null;
    }, 3200);
  };

  const agentTools = useMemo(() => {
    if (!selectedAgent) return { readTools: [], writeTools: [], subagents: [] as string[] };
    const tools =
      selectedAgent.tools || selectedAgent.agent?.spec?.declarative?.tools || [];
    const readTools: string[] = [];
    const writeTools: string[] = [];
    const subagents: string[] = [];
    for (const t of tools) {
      if (t.type === 'McpServer') {
        const approvalSet = new Set(t.mcpServer.requireApproval || []);
        for (const tn of t.mcpServer.toolNames || []) {
          if (approvalSet.has(tn) || WRITE_TOOLS.has(tn)) {
            writeTools.push(tn);
          } else {
            readTools.push(tn);
          }
        }
      } else if (t.type === 'Agent') {
        subagents.push(t.agent.name);
      }
    }
    return { readTools, writeTools, subagents };
  }, [selectedAgent]);

  const activeTitle = activeSession
    ? getSessionTitle(activeSession)
    : `${currentProfile.displayName} · 新对话`;

  const sidebarContent = (
    <>
      <div ref={agentMenuRef} className="relative border-b border-line-subtle p-3">
        <button
          type="button"
          onClick={() => setAgentMenuOpen((v) => !v)}
          className="ks-tap flex w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-2 text-left hover:border-line-strong"
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line-subtle bg-chip text-ink-2">
              <Bot className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-[12.5px] font-medium text-ink">
                {currentProfile.displayName}
              </div>
              <div className="truncate font-mono text-[10.5px] text-muted">
                {currentAgentRef?.name || '选择智能体'}
              </div>
            </div>
          </div>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${
              agentMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {agentMenuOpen && (
          <div className="ks-modal-panel absolute left-3 right-3 top-[60px] z-30 overflow-hidden rounded-lg border border-line bg-elevated p-1">
            {agents.map((ag) => {
              const ref = extractAgentRef(ag);
              const prof = getAgentProfile(ref.name);
              const isCur = ag.id === selectedAgent?.id;
              return (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => {
                    onSelectAgent(ag);
                    setAgentMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left transition-colors ${
                    isCur
                      ? 'bg-chip-active text-ink'
                      : 'text-ink-2 hover:bg-chip hover:text-ink'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium">{prof.displayName}</div>
                    <div className="truncate font-mono text-[10.5px] text-muted">
                      {ref.name}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 text-[10px] text-muted">
                    {prof.roleTag}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            setScrolledAwaySessionId(null);
            setSessionCategory('qa');
            onNewChat();
          }}
          className="ks-tap mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-cta px-3 py-1.5 text-sm font-semibold text-cta-fg hover:bg-cta-hover"
        >
          <Plus className="h-3.5 w-3.5 stroke-[2.2]" />
          <span>新建排障对话</span>
        </button>
      </div>

      {/* Active / Archive Vault Switcher + Policy + Search */}
      <div className="space-y-2 px-3 pt-2.5 pb-1.5">
        <div className="flex items-center gap-1">
          <div data-testid="session-cat-toggle" className="grid flex-1 grid-cols-2 rounded-lg border border-line-subtle bg-well p-0.5 text-[13px]">
            <button
              type="button"
              onClick={() => setSessionCategory('qa')}
              className={`ks-tap inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
                sessionCategory === 'qa' ? 'bg-surface text-ink shadow-2xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <span>问答</span>
              <span className="font-mono text-[10.5px] tabular-nums opacity-70">{qaCount}</span>
            </button>
            <button
              type="button"
              onClick={() => setSessionCategory('alert')}
              className={`ks-tap inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition-colors ${
                sessionCategory === 'alert' ? 'bg-surface text-ink shadow-2xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <span>告警</span>
              <span className="font-mono text-[10.5px] tabular-nums opacity-70">{alertCount}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setArchivePolicyOpen(false);
              setSessionScope((v) => (v === 'active' ? 'archived' : 'active'));
            }}
            title={sessionScope === 'archived' ? '正在查看：已归档（点击返回活跃）' : '查看已归档会话'}
            className={`ks-tap inline-flex h-[30px] shrink-0 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors ${
              sessionScope === 'archived'
                ? 'border-line-strong bg-chip-active text-ink shadow-2xs'
                : 'border-line-subtle bg-well text-muted hover:border-line-strong hover:text-ink'
            }`}
          >
            <Archive className="h-3.5 w-3.5" />
            <span className="font-mono tabular-nums">{partitionedSessions.archived.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setArchivePolicyOpen((v) => !v)}
            title="配置定期自动归档策略"
            className={`ks-tap inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border transition-colors ${
              archivePolicyOpen
                ? 'border-line-strong bg-surface text-ink'
                : 'border-line-subtle bg-well text-muted hover:border-line-strong hover:text-ink'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {archivePolicyOpen && (
          <div className="space-y-2 rounded-lg border border-line-subtle bg-surface p-2.5 text-[11px] animate-fade-in">
            <div className="flex items-center justify-between">
              <span className="font-medium text-ink">定期自动归档策略</span>
              <span className="text-[10px] text-muted">待审批自动跳过</span>
            </div>
            <select
              aria-label="自动归档周期"
              value={archiveState.autoArchiveDays}
              onChange={(e) => {
                const days = Number(e.target.value) as AutoArchiveDays;
                updateArchiveState({ ...archiveState, autoArchiveDays: days });
                showArchiveHint(
                  days === 0 ? '已关闭自动归档' : `已设为超过 ${days} 天自动归档`,
                );
              }}
              className="h-7 w-full rounded-md border border-line bg-well px-2 text-[11.5px] text-ink focus:border-line-strong focus:outline-none"
            >
              {AUTO_ARCHIVE_OPTIONS.map((opt) => (
                <option key={opt.days} value={opt.days}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleBulkArchiveOld}
                className="ks-tap flex-1 rounded-md border border-line bg-well px-2 py-1 font-medium text-ink-2 hover:border-line-strong hover:text-ink"
              >
                立即归档旧会话
              </button>
              {partitionedSessions.archived.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportArchiveMarkdown}
                  title="导出归档会话索引为 Markdown"
                  className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-well px-2 py-1 text-ink-2 hover:border-line-strong hover:text-ink"
                >
                  <Download className="h-3 w-3" />
                  <span>导出</span>
                </button>
              )}
            </div>
          </div>
        )}

        {archiveFeedback && (
          <div className="rounded-md border border-ok-line bg-ok-soft px-2.5 py-1 text-[11px] text-ok-ink animate-fade-in">
            {archiveFeedback}
          </div>
        )}

        <div className="flex items-center gap-2 rounded-md border border-line-subtle bg-surface px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 text-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              sessionScope === 'archived'
                ? sessionCategory === 'alert'
                  ? '搜索归档告警…'
                  : '搜索归档问答…'
                : sessionCategory === 'alert'
                  ? '筛选告警分析…'
                  : '筛选问答会话…'
            }
            className="w-full bg-transparent text-sm text-ink placeholder:text-muted focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-muted hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {sessionScope === 'archived' && (
          <div className="flex items-center justify-between rounded-md border border-line-subtle bg-well/60 px-2 py-1 text-[10.5px] text-muted">
            <span className="inline-flex items-center gap-1">
              <Archive className="h-3 w-3" />
              正在查看已归档会话
            </span>
            <button
              type="button"
              onClick={() => setSessionScope('active')}
              className="font-medium text-ink-2 transition-colors hover:text-ink"
            >
              返回活跃
            </button>
          </div>
        )}

        {subagentSessionCount > 0 && (
          <button
            type="button"
            onClick={() => setShowSubagentSessions((v) => !v)}
            className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-[10.5px] text-muted transition-colors hover:bg-chip hover:text-ink-2"
          >
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3 w-3" />
              <span>子智能体内部任务 ({subagentSessionCount})</span>
            </span>
            <span>{showSubagentSessions ? '隐藏' : '显示'}</span>
          </button>
        )}
      </div>

      {/* Sessions List (Active vs Archived Vault) */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-2">
        {sessionScope === 'active' ? (
          <>
            {[
              { label: '今天', items: groupedSessions.today },
              { label: '更早记录', items: groupedSessions.earlier },
            ].map(
              (group) =>
                group.items.length > 0 && (
                  <div key={group.label}>
                    <div className="px-2 pb-1 text-[10.5px] font-medium text-muted">
                      {group.label}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((sess) => {
                        const isActive = activeSession?.id === sess.id;
                        const isPending = pendingSessionIds.has(sess.id);
                        const isSubagent = sess.source === 'agent';
                        const title = getSessionTitle(sess);
                        const isAlert = isAlertSession(sess);
                        const disp = formatSessionDisplay(title);
                        const isEditing = editingSessionId === sess.id;
                        const isConfirmingDelete = confirmDeleteId === sess.id;

                        return (
                          <div
                            key={sess.id}
                            className={`group relative flex items-center rounded-lg px-2.5 py-2.5 transition-colors ${
                              isActive
                                ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line-subtle'
                                : 'text-ink-2 hover:bg-chip hover:text-ink'
                            }`}
                          >
                            {isEditing ? (
                              <input
                                type="text"
                                autoFocus
                                value={editingTitle}
                                onChange={(e) => setEditingTitle(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                  if (e.key === 'Enter') void handleCommitRename(sess.id);
                                  if (e.key === 'Escape') setEditingSessionId(null);
                                }}
                                onBlur={() => void handleCommitRename(sess.id)}
                                className="w-full rounded border border-line-strong bg-surface px-1.5 py-0.5 text-[12.5px] text-ink focus:outline-none"
                              />
                            ) : (
                              <button
                                type="button"
                                title={title}
                                onClick={() => {
                                  setScrolledAwaySessionId(null);
                                  onSelectSession(sess);
                                  if (window.innerWidth < 768) setSidebarOpen(false);
                                }}
                                className="flex min-w-0 flex-1 flex-col text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  {isAlert && (
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-err/60" />
                                  )}
                                  {isPending && (
                                    <span
                                      title="有待审批操作"
                                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn"
                                    />
                                  )}
                                  <span className="min-w-0 truncate text-sm font-medium text-ink">
                                    {disp.primary}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted tabular-nums">
                                  <span>{formatRelativeTime(sess.updated_at)}</span>
                                  {sessionCategory === 'alert'
                                    ? disp.namespace
                                      ? <span className="truncate">· {disp.namespace}</span>
                                      : null
                                    : isSubagent && (
                                        <span className="rounded bg-chip px-1 text-[9.5px] text-muted">
                                          子任务
                                        </span>
                                      )}
                                  {isPending && (
                                    <span className="rounded bg-warn-soft px-1 text-[9.5px] text-warn-ink">
                                      待审批
                                    </span>
                                  )}
                                </div>
                              </button>
                            )}

                            {!isEditing && (
                              <div
                                className={`ml-1 shrink-0 items-center gap-0.5 ${
                                  isConfirmingDelete ? 'flex' : 'hidden group-hover:flex'
                                }`}
                              >
                                {!isConfirmingDelete && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isPending}
                                      title={isPending ? '含待审批变更，处理后再归档' : '归档此会话'}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleArchiveSession(sess.id);
                                      }}
                                      className="ks-tap rounded p-1 text-muted hover:bg-chip-hover hover:text-ink disabled:opacity-35"
                                    >
                                      <Archive className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      title="重命名"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setEditingSessionId(sess.id);
                                        setEditingTitle(title);
                                      }}
                                      className="ks-tap rounded p-1 text-muted hover:bg-chip-hover hover:text-ink"
                                    >
                                      <Edit3 className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  title={isConfirmingDelete ? '再次点击确认删除' : '删除会话'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRequestDelete(sess.id);
                                  }}
                                  className={`ks-tap rounded px-1 py-0.5 ${
                                    isConfirmingDelete
                                      ? 'bg-err-soft text-[10.5px] font-medium text-err-ink'
                                      : 'p-1 text-muted hover:bg-err-soft hover:text-err-ink'
                                  }`}
                                >
                                  {isConfirmingDelete ? '确认删除' : <Trash2 className="h-3 w-3" />}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ),
            )}

            {groupedSessions.today.length === 0 && groupedSessions.earlier.length === 0 && (
              <div className="px-3 py-8 text-center text-[12px] text-muted">
                {searchQuery ? '未找到匹配的活跃会话' : '暂无活跃会话，点击上方新建或查看归档库'}
              </div>
            )}
          </>
        ) : (
          <>
            {groupedArchivedSessions.map((monthGrp) => (
              <div key={monthGrp.monthKey}>
                <div className="px-2 pb-1 text-[10.5px] font-medium text-muted">
                  {monthGrp.label} ({monthGrp.items.length})
                </div>
                <div className="space-y-0.5">
                  {monthGrp.items.map(({ session: sess, reason }) => {
                    const isActive = activeSession?.id === sess.id;
                    const title = getSessionTitle(sess);
                    const isConfirmingDelete = confirmDeleteId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        className={`group relative flex items-center rounded-lg px-2 py-2 transition-colors ${
                          isActive
                            ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line-subtle'
                            : 'text-ink-2 hover:bg-chip hover:text-ink'
                        }`}
                      >
                        <button
                          type="button"
                          title={title}
                          onClick={() => {
                            setScrolledAwaySessionId(null);
                            onSelectSession(sess);
                            if (window.innerWidth < 768) setSidebarOpen(false);
                          }}
                          className="flex min-w-0 flex-1 flex-col text-left"
                        >
                          <span className="truncate text-sm font-medium">{title}</span>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted">
                            <span>{formatRelativeTime(sess.updated_at)}</span>
                            <span className="rounded bg-chip px-1 text-[9.5px] text-muted">
                              {reason === 'auto' ? '自动归档' : '手动归档'}
                            </span>
                          </div>
                        </button>

                        <div
                          className={`ml-1 shrink-0 items-center gap-0.5 ${
                            isConfirmingDelete ? 'flex' : 'hidden group-hover:flex'
                          }`}
                        >
                          {!isConfirmingDelete && (
                            <button
                              type="button"
                              title="还原到活跃列表"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRestoreSession(sess.id);
                              }}
                              className="ks-tap rounded p-1 text-muted hover:bg-chip-hover hover:text-ink"
                            >
                              <ArchiveRestore className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            title={isConfirmingDelete ? '再次点击确认永久删除' : '永久删除'}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRequestDelete(sess.id);
                            }}
                            className={`ks-tap rounded px-1 py-0.5 ${
                              isConfirmingDelete
                                ? 'bg-err-soft text-[10.5px] font-medium text-err-ink'
                                : 'p-1 text-muted hover:bg-err-soft hover:text-err-ink'
                            }`}
                          >
                            {isConfirmingDelete ? '确认删除' : <Trash2 className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {groupedArchivedSessions.length === 0 && (
              <div className="px-3 py-8 text-center text-[12px] text-muted">
                {searchQuery
                  ? '归档库中未找到匹配会话'
                  : '归档库为空。悬停活跃会话点击归档图标，或等待超过周期自动收纳入库'}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );

  const inspectorContent = (
    <>
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line-subtle px-3">
        <button
          type="button"
          onClick={() => setInspectorTab('agent')}
          className={`ks-tap flex-1 rounded-md py-1 text-[12px] font-medium ${
            inspectorTab === 'agent'
              ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line-subtle'
              : 'text-muted hover:text-ink'
          }`}
        >
          智能体配置
        </button>
        <button
          type="button"
          onClick={() => setInspectorTab('trace')}
          className={`ks-tap flex-1 rounded-md py-1 text-[12px] font-medium ${
            inspectorTab === 'trace'
              ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line-subtle'
              : 'text-muted hover:text-ink'
          }`}
        >
          本轮取证 ({parsed.allToolCalls.length})
        </button>
        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          aria-label="关闭右侧详情"
          className="ks-tap ml-1 rounded-md p-1 text-muted hover:bg-chip-hover hover:text-ink xl:hidden"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-3.5">
        {inspectorTab === 'agent' ? (
          <>
            <div>
              <div className="text-[10.5px] font-medium uppercase tracking-wider text-muted">
                当前智能体
              </div>
              <div className="mt-2 rounded-lg border border-line-subtle bg-surface p-3">
                <div className="text-[13.5px] font-semibold text-ink">
                  {currentProfile.displayName}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted">
                  {currentAgentRef?.namespace}/{currentAgentRef?.name}
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded bg-chip px-2 py-0.5 font-mono text-ink-2">
                    {(selectedAgent?.model || 'model').split('/').pop()}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded bg-chip px-2 py-0.5 text-ink-2">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        selectedAgent?.deploymentReady ? 'bg-ok' : 'bg-warn'
                      }`}
                    />
                    {selectedAgent?.deploymentReady ? '就绪' : '启动中'}
                  </span>
                </div>
                <p className="mt-2.5 text-[12px] leading-relaxed text-ink-2">
                  {currentProfile.shortDesc}
                </p>
                <button
                  type="button"
                  onClick={onOpenModelConfig}
                  className="ks-tap mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-well px-2.5 py-1.5 text-[11.5px] font-medium text-ink-2 hover:border-line-strong hover:bg-surface hover:text-ink"
                >
                  <KeyRound className="h-3.5 w-3.5 text-info" />
                  <span>快捷配置模型与 API Key</span>
                </button>
              </div>
            </div>

            {/* Read-only Tools */}
            <div>
              <div className="flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wider text-muted">
                <span>只读取证工具</span>
                <span className="tabular-nums">{agentTools.readTools.length}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {agentTools.readTools.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 py-1 font-mono text-[11px] text-ink-2"
                  >
                    <Wrench className="h-2.5 w-2.5 text-muted" />
                    {t}
                  </span>
                ))}
              </div>
            </div>

            {/* Approval-gated Write Tools */}
            <div>
              <div className="flex items-center justify-between text-[10.5px] font-medium uppercase tracking-wider text-muted">
                <span>写操作（需人工审批）</span>
                <span className="tabular-nums">{agentTools.writeTools.length}</span>
              </div>
              {agentTools.writeTools.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {agentTools.writeTools.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-md border border-warn-line bg-warn-soft px-2 py-1 font-mono text-[11px] text-warn-ink"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      {t}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="mt-2 rounded-lg border border-line-subtle bg-surface px-3 py-2 text-[12px] text-muted">
                  此智能体无直接写入工具，写操作将委派子智能体审批执行。
                </div>
              )}
            </div>

            {agentTools.subagents.length > 0 && (
              <div>
                <div className="text-[10.5px] font-medium uppercase tracking-wider text-muted">
                  可调度子智能体
                </div>
                <div className="mt-2 space-y-1.5">
                  {agentTools.subagents.map((sa) => (
                    <div
                      key={sa}
                      className="flex items-center gap-2 rounded-lg border border-line-subtle bg-surface px-2.5 py-2 text-[12px] text-ink"
                    >
                      <Bot className="h-3.5 w-3.5 text-muted" />
                      <span className="font-mono">{sa}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="rounded-lg border border-line-subtle bg-surface p-3">
              <div className="text-[11px] font-medium text-muted">会话 Token 统计</div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center tabular-nums">
                <div>
                  <div className="text-[14px] font-semibold text-ink">
                    {parsed.tokenTotals.prompt.toLocaleString()}
                  </div>
                  <div className="text-[10.5px] text-muted">输入</div>
                </div>
                <div>
                  <div className="text-[14px] font-semibold text-ink">
                    {parsed.tokenTotals.completion.toLocaleString()}
                  </div>
                  <div className="text-[10.5px] text-muted">输出</div>
                </div>
                <div>
                  <div className="text-[14px] font-semibold text-ink">
                    {parsed.tokenTotals.total.toLocaleString()}
                  </div>
                  <div className="text-[10.5px] text-muted">总计</div>
                </div>
              </div>
            </div>

            <div>
              <div className="mb-2 text-[10.5px] font-medium uppercase tracking-wider text-muted">
                调用记录明细
              </div>
              {parsed.allToolCalls.length === 0 ? (
                <div className="rounded-lg border border-line-subtle bg-surface p-3 text-[12px] text-muted">
                  当前会话尚未产生工具调用。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {parsed.allToolCalls.map((tc) => {
                    const tgt = extractResourceTarget(tc.name, tc.args);
                    const hlPath = resourceTargetToHeadlampPath(tgt);
                    return (
                      <div
                        key={tc.id}
                        className="rounded-lg border border-line-subtle bg-surface px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono text-[11.5px] text-ink">
                            {tc.name}
                          </span>
                          {tc.status === 'error' ? (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-err" />
                          ) : tc.status === 'rejected' ? (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-err" />
                          ) : tc.status === 'pending_approval' ? (
                            <Clock className="h-3.5 w-3.5 shrink-0 text-warn" />
                          ) : tc.status === 'running' ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-info" />
                          ) : (
                            <Check className="h-3.5 w-3.5 shrink-0 text-ok" />
                          )}
                        </div>
                        {tgt && (
                          <div className="mt-1 flex items-center justify-between gap-1.5">
                            <span className="truncate font-mono text-[10.5px] text-muted">
                              {tgt}
                            </span>
                            {hlPath && (
                              <button
                                type="button"
                                onClick={() => onOpenHeadlamp(hlPath)}
                                title={`在 Headlamp 中查看 ${tgt}`}
                                className="ks-tap inline-flex shrink-0 items-center gap-0.5 rounded bg-chip px-1.5 py-0.5 text-[10px] text-ink-2 hover:bg-chip-hover hover:text-ink"
                              >
                                <Boxes className="h-2.5 w-2.5 text-chart-1" />
                                <span>定位</span>
                              </button>
                            )}
                          </div>
                        )}
                        {tc.subagentSessionId && (
                          <button
                            type="button"
                            onClick={() => onInspectSubagent(tc.subagentSessionId!)}
                            className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-info-ink hover:opacity-80"
                          >
                            <ShieldCheck className="h-3 w-3" />
                            <span>查看子智能体执行链</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-canvas">
      {/* Session List Sidebar */}
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 top-12 z-20 bg-black/45 backdrop-blur-[2px] md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="fixed bottom-0 left-0 top-12 z-30 flex w-[272px] shrink-0 flex-col border-r border-line-subtle bg-sidebar/75 md:static md:z-auto">
            {sidebarContent}
          </aside>
        </>
      )}

      {/* Center Conversation Stage */}
      <main className="relative flex min-w-0 flex-1 flex-col bg-canvas">
        {/* Chat Subheader with Quick API Key / Model Setup & Export Brief Action */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-subtle bg-surface/60 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? '收起会话栏' : '展开会话栏'}
              className="ks-tap rounded-md p-1 text-muted hover:bg-chip-hover hover:text-ink"
            >
              {sidebarOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>

            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13px] font-medium text-ink">
                {activeTitle}
              </span>
              <span className="hidden shrink-0 whitespace-nowrap rounded border border-line-subtle bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted sm:inline">
                {currentAgentRef?.name || 'agent'}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {parsed.tokenTotals.total > 0 && (
              <span className="hidden items-center gap-1 rounded-md border border-line-subtle bg-chip px-2 py-0.5 text-[11px] tabular-nums text-muted xl:inline-flex">
                <Cpu className="h-3 w-3" />
                {parsed.tokenTotals.total.toLocaleString()} tokens
              </span>
            )}

            <button
              type="button"
              onClick={onOpenFaultDrill}
              title="打开安全故障演练沙盒，测试告警自动取证与人工审批修复闭环"
              className="ks-tap inline-flex items-center gap-1.5 rounded-md border border-warn-line bg-warn-soft/75 px-2.5 py-1 text-[11.5px] font-medium text-warn-ink hover:bg-warn-soft"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span className="hidden md:inline">故障演练</span>
            </button>

            <button
              type="button"
              onClick={onOpenModelConfig}
              title="快捷修改大模型与 API Key"
              className="ks-tap inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <KeyRound className="h-3.5 w-3.5 text-info" />
              <span className="hidden sm:inline">API Key / 模型</span>
            </button>

            {parsed.turns.length > 0 && (
              <button
                type="button"
                onClick={() => setReportModalOpen(true)}
                title="一键生成并导出《K8s 故障处置简报》"
                className="ks-tap inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink hover:border-line-strong"
              >
                <FileDown className="h-3.5 w-3.5 text-info" />
                <span>导出简报</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              title={inspectorOpen ? '收起右侧详情' : '展开右侧详情'}
              className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink"
            >
              {inspectorOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">详情</span>
            </button>
          </div>
        </div>

        {activeSession && activeSessionArchiveReason && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-well/80 px-4 py-2 text-[12px] text-ink-2">
            <div className="flex items-center gap-1.5">
              <Archive className="h-3.5 w-3.5 text-muted" />
              <span>
                当前正在翻看
                {activeSessionArchiveReason === 'auto' ? '定期自动归档' : '已归档'}
                会话（完整记录保留于数据库，可随时继续追问或导出简报）
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleRestoreSession(activeSession.id)}
              className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-ink hover:border-line-strong"
            >
              <ArchiveRestore className="h-3 w-3" />
              <span>还原到活跃</span>
            </button>
          </div>
        )}

        {/* Scrollable Message Stream */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto"
          >
            <div className="mx-auto w-full max-w-[820px] px-4 py-6 sm:px-6">
              {loadingTasks && parsed.turns.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-20 text-[13px] text-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-info" />
                  <span>正在加载排障记录...</span>
                </div>
              ) : parsed.turns.length === 0 ? (
                <div className="mx-auto max-w-[600px] py-10 animate-fade-in">
                  <div className="inline-flex items-center gap-2 rounded-full border border-line-subtle bg-surface px-3 py-1 text-[11.5px] font-medium text-ink-2">
                    <Sparkles className="h-3.5 w-3.5 text-muted" />
                    <span>{currentProfile.displayName}</span>
                  </div>
                  <h2 className="mt-3.5 text-[20px] font-semibold tracking-tight text-ink">
                    有什么需要排查的集群问题？
                  </h2>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                    {currentProfile.shortDesc}
                  </p>

                  <div className="mt-5 space-y-2">
                    <div className="text-[13px] font-medium text-muted">推荐指令</div>
                    {currentProfile.suggestedPrompts.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void onSendMessage(p)}
                        className="ks-card-interactive flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm text-ink"
                      >
                        <span>{p}</span>
                        <Send className="h-3.5 w-3.5 shrink-0 text-muted" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-8">
                  {parsed.turns.map((turn, turnIdx) => {
                    const isLastTurn = turnIdx === parsed.turns.length - 1;
                    const isTurnRunning =
                      isLastTurn &&
                      (isStreaming ||
                        submittingApproval ||
                        turn.state === 'working' ||
                        turn.state === 'submitted');

                    const llmOnlyMs =
                      turn.durationMs !== undefined && turn.toolDurationMs !== undefined
                        ? Math.max(0, turn.durationMs - turn.toolDurationMs)
                        : undefined;

                    return (
                      <div key={turn.taskId} className="space-y-4 animate-fade-in">
                        {turn.userText && (
                          <div className="group flex flex-col items-end gap-1">
                            <div className="max-w-[85%] rounded-2xl border border-line bg-surface px-4 py-2.5 text-[13.5px] leading-relaxed text-ink shadow-2xs whitespace-pre-wrap">
                              {turn.userText}
                            </div>
                            <div className="flex items-center gap-1 pr-1 text-[11px] text-muted">
                              {turn.startedAtMs !== undefined && (
                                <span className="tabular-nums opacity-80">
                                  {formatRelativeTime(turn.startedAtMs)}
                                </span>
                              )}
                              <CopyTextButton
                                text={turn.userText}
                                iconOnly
                                title="复制消息"
                                copiedLabel="已复制"
                              />
                            </div>
                          </div>
                        )}

                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="flex h-5 w-5 items-center justify-center rounded-md border border-line-subtle bg-surface text-ink-2">
                                <Bot className="h-3 w-3" />
                              </div>
                              <span className="font-medium text-ink">
                                {currentProfile.displayName}
                              </span>

                              {/* Per-Turn Live Stopwatch / Completed Latency Pill */}
                              {isTurnRunning ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-info-line bg-info-soft px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-info-ink">
                                  <Timer className="h-3 w-3 animate-pulse" />
                                  <span>
                                    推理耗时{' '}
                                    <LiveTurnStopwatch
                                      startedAtMs={turn.startedAtMs}
                                      durationMs={turn.durationMs}
                                    />
                                  </span>
                                </span>
                              ) : turn.durationMs !== undefined ? (
                                <span
                                  title={
                                    llmOnlyMs !== undefined && turn.toolDurationMs !== undefined
                                      ? `总有效耗时 ${formatDurationMs(turn.durationMs)}（大模型推理约 ${formatDurationMs(llmOnlyMs)} + 工具查询 ${formatDurationMs(turn.toolDurationMs)}，已自动扣除人工审批等待时间）`
                                      : `本轮模型与取证有效耗时 ${formatDurationMs(turn.durationMs)}（已自动扣除人工审批等待时间）`
                                  }
                                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                                    turn.durationMs >= 20_000
                                      ? 'border-warn-line bg-warn-soft/70 text-warn-ink'
                                      : 'border-line-subtle bg-chip text-ink-2'
                                  }`}
                                >
                                  <Timer className="h-3 w-3 text-muted" />
                                  <span>
                                    耗时 {formatDurationMs(turn.durationMs)}
                                    {llmOnlyMs !== undefined && turn.toolDurationMs !== undefined
                                      ? ` (模型 ${formatDurationMs(llmOnlyMs)} · 工具 ${formatDurationMs(turn.toolDurationMs)})`
                                      : ''}
                                  </span>
                                </span>
                              ) : null}

                              {turn.tokenStats.total > 0 && (
                                <span className="tabular-nums text-[11px] text-muted">
                                  · {turn.tokenStats.total.toLocaleString()} tokens
                                </span>
                              )}
                            </div>
                          </div>

                          {turn.steps.length > 0 && (
                            <ExecutionSteps
                              steps={turn.steps}
                              isRunning={isTurnRunning}
                              onInspectSubagent={onInspectSubagent}
                            />
                          )}

                          {turn.intermediateReports.map((rep, rIdx) => (
                            <div key={`${turn.taskId}-rep-${rIdx}`} className="space-y-1">
                              <StructuredReplyCard
                                content={rep}
                                isStreaming={false}
                                label="阶段取证结论"
                              />
                              <div className="flex items-center gap-1 pl-0.5">
                                <CopyTextButton
                                  text={rep}
                                  iconOnly
                                  title="复制阶段结论"
                                  copiedLabel="已复制"
                                />
                              </div>
                            </div>
                          ))}

                          {turn.approvalReceipts.map((rec) => {
                            const isRejected = rec.decision === 'reject';
                            const isMixedBatch = rec.decision === 'batch';
                            const reasons = rec.rejectionReasons
                              ? Array.from(
                                  new Set(Object.values(rec.rejectionReasons).filter(Boolean)),
                                )
                              : [];
                            return (
                              <div
                                key={rec.id}
                                className={`space-y-1 rounded-lg border px-3.5 py-2.5 text-[12.5px] ${
                                  isRejected
                                    ? 'border-err-line bg-err-soft text-err-ink'
                                    : isMixedBatch
                                      ? 'border-warn-line bg-warn-soft text-warn-ink'
                                      : 'border-ok-line bg-ok-soft text-ok-ink'
                                }`}
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  {isRejected ? (
                                    <XCircle className="h-4 w-4 shrink-0 text-err" />
                                  ) : (
                                    <CheckCircle2
                                      className={`h-4 w-4 shrink-0 ${
                                        isMixedBatch ? 'text-warn' : 'text-ok'
                                      }`}
                                    />
                                  )}
                                  <span className="font-medium">
                                    {isRejected
                                      ? '已拒绝执行变更'
                                      : isMixedBatch
                                        ? `批量审批（${rec.approvedCount ?? 0} 批准 / ${rec.rejectedCount ?? 0} 拒绝）`
                                        : '已批准并执行变更'}
                                  </span>
                                  <span className="font-mono text-[11.5px] opacity-90">
                                    {rec.calls
                                      .map((c) => {
                                        const tgt = extractResourceTarget(c.name, c.args);
                                        return tgt ? `${c.name} (${tgt})` : c.name;
                                      })
                                      .join(' · ')}
                                  </span>
                                </div>
                                {reasons.length > 0 && (
                                  <div className="pl-6 text-[11.5px] opacity-90">
                                    拒绝说明：{reasons.join('；')}
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          {isLastTurn &&
                            parsed.pendingApproval &&
                            parsed.rcaSummary &&
                            turn.intermediateReports.length === 0 &&
                            !turn.finalReport && (
                              <div className="space-y-1">
                                <StructuredReplyCard
                                  content={parsed.rcaSummary}
                                  isStreaming={false}
                                  label="已转交子智能体的取证工单"
                                />
                                <div className="flex items-center gap-1 pl-0.5">
                                  <CopyTextButton
                                    text={parsed.rcaSummary}
                                    iconOnly
                                    title="复制取证内容"
                                    copiedLabel="已复制"
                                  />
                                </div>
                              </div>
                            )}

                          {turn.finalReport && (
                            <div className="space-y-1 pt-0.5">
                              <StructuredReplyCard
                                content={turn.finalReport}
                                isStreaming={isTurnRunning}
                              />
                              {!isTurnRunning && (
                                <div className="flex items-center gap-1 pl-0.5 text-[11px] text-muted">
                                  <CopyTextButton
                                    text={turn.finalReport}
                                    iconOnly
                                    title="复制回复"
                                    copiedLabel="已复制"
                                  />
                                </div>
                              )}
                            </div>
                          )}

                          {turn.errorMessage && (
                            <div className="space-y-1">
                              <div className="flex items-start gap-2.5 rounded-xl border border-err-line bg-err-soft px-4 py-3 text-[13px] text-err-ink">
                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-err" />
                                <div>
                                  <div className="font-medium">执行异常</div>
                                  <div className="mt-0.5 font-mono text-[12px] opacity-90">
                                    {turn.errorMessage}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 pl-0.5">
                                <CopyTextButton
                                  text={turn.errorMessage}
                                  iconOnly
                                  title="复制异常信息"
                                  copiedLabel="已复制"
                                />
                              </div>
                            </div>
                          )}

                          {isTurnRunning && !turn.finalReport && (
                            <div className="flex items-center gap-2 py-1 text-[12.5px] text-info-ink">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              <span>正在取证与推演根因，请稍候...</span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {!isNearBottom && parsed.turns.length > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              className="ks-tap absolute bottom-4 right-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated/95 px-3 py-1.5 text-[12px] font-medium text-ink shadow-md backdrop-blur hover:border-line-strong"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              <span>回到底部</span>
            </button>
          )}
        </div>

        {/* Sticky Approval Dock */}
        {parsed.pendingApproval && (
          <ApprovalDock
            key={`${parsed.pendingApproval.taskId}-${parsed.pendingApproval.confirmationId}`}
            approval={parsed.pendingApproval}
            submitting={submittingApproval}
            onInspectSubagent={onInspectSubagent}
            onSubmitDecision={(payload, label) =>
              onSubmitApproval(parsed.pendingApproval!, payload, label)
            }
          />
        )}

        {/* Bottom Composer */}
        <div className="shrink-0 border-t border-line-subtle bg-canvas px-4 py-3">
          <div className="mx-auto w-full max-w-[820px]">
            {guardStatus.mode === 'deep' && (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn-line bg-warn-soft/75 px-3 py-1.5 text-[11.5px] text-warn-ink animate-fade-in">
                <div className="flex items-center gap-1.5">
                  <Microscope className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    <strong>详细排障模式</strong>已开启（单条 ≤{guardStatus.limits.maxOutputChars.toLocaleString()} 字 · 日志 ≤{guardStatus.limits.maxLogTailLines} 行 · 最多 {guardStatus.limits.maxCallsPerWindow} 步 · Token 消耗会增加，约{' '}
                    {formatDeepModeRemaining(guardStatus.remainingSeconds)} 后自动回落标准模式）
                  </span>
                </div>
                <button
                  type="button"
                  disabled={switchingGuardMode}
                  onClick={() => void handleToggleTriageMode()}
                  className="ks-tap shrink-0 rounded border border-warn-line bg-surface px-2 py-0.5 text-[11px] font-medium text-warn-ink hover:bg-warn-soft disabled:opacity-50"
                >
                  切回标准模式
                </button>
              </div>
            )}
            {guardModeError && (
              <div className="mb-2 rounded-lg border border-err-line bg-err-soft px-3 py-1.5 text-[11.5px] text-err-ink">
                {guardModeError}
              </div>
            )}
            <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 shadow-2xs transition-colors focus-within:border-line-strong">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={
                  parsed.pendingApproval
                    ? '上方有待确认的变更审批；也可补充指令继续追问 (Enter 发送)...'
                    : isStreaming
                      ? '智能体正在取证执行中...'
                      : '输入 Kubernetes 排障问题、命名空间或 Pod 名称... (Enter 发送，Shift+Enter 换行)'
                }
                className="max-h-[180px] min-h-[36px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13.5px] leading-relaxed text-ink placeholder:text-muted focus:outline-none"
              />

              {isStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  title="中断当前生成"
                  className="ks-tap inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-err-line bg-err-soft px-3 text-[12.5px] font-medium text-err-ink"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!input.trim()}
                  onClick={() => void handleSubmit()}
                  className="ks-tap inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-cta px-3.5 text-[12.5px] font-semibold text-cta-fg hover:bg-cta-hover disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>发送</span>
                </button>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5">
                  {parsed.pendingApproval ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-warn" />
                      <span className="text-warn-ink">等待上方人工审批确认</span>
                    </>
                  ) : isStreaming ? (
                    <>
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" />
                      <span className="text-info-ink">正在流式取证中</span>
                    </>
                  ) : (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                      <span>就绪</span>
                    </>
                  )}
                </span>

                <button
                  type="button"
                  disabled={switchingGuardMode}
                  onClick={() => void handleToggleTriageMode()}
                  title={
                    guardStatus.mode === 'deep'
                      ? '当前为详细排障模式（单条 ≤16,000 字 / 日志 ≤300 行 / 最多 18 步），点击立即切回标准省流模式'
                      : '当前为标准省流模式（单条 ≤4,000 字 / 日志 ≤50 行 / 最多 8 步），疑难故障查不出时点击开启详细排障模式（15 分钟自动回落）'
                  }
                  className={`ks-tap inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    guardStatus.mode === 'deep'
                      ? 'border-warn-line bg-warn-soft text-warn-ink'
                      : 'border-line-subtle bg-well text-ink-2 hover:border-line-strong hover:text-ink'
                  }`}
                >
                  {switchingGuardMode ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : guardStatus.mode === 'deep' ? (
                    <Microscope className="h-3 w-3" />
                  ) : (
                    <Zap className="h-3 w-3 text-ok" />
                  )}
                  <span>
                    {guardStatus.mode === 'deep'
                      ? `详细排障 · ${formatDeepModeRemaining(guardStatus.remainingSeconds)}`
                      : '标准省流'}
                  </span>
                </button>
              </div>
              <span>写操作受审批门控保护 · 顶部支持一键导出处置简报</span>
            </div>
          </div>
        </div>
      </main>

      {/* Right Inspector Panel */}
      {inspectorOpen && (
        <>
          <div
            className="fixed inset-0 top-12 z-20 bg-black/45 backdrop-blur-[2px] lg:top-0 xl:hidden"
            onClick={() => setInspectorOpen(false)}
          />
          <aside className="fixed bottom-0 right-0 top-12 z-30 flex w-[288px] shrink-0 flex-col border-l border-line-subtle bg-sidebar/80 lg:top-0 xl:static xl:z-auto">
            {inspectorContent}
          </aside>
        </>
      )}

      {/* Incident Report Export Modal */}
      <ReportExportModal
        key={activeSession?.id || 'new'}
        open={reportModalOpen}
        onClose={() => setReportModalOpen(false)}
        sessionTitle={activeTitle}
        agentDisplayName={currentProfile.displayName}
        parsed={parsed}
      />
    </div>
  );
}

/**
 * 极小的实时秒表叶子组件：自身持有 100ms 计时器，只重渲染自己这一小块，
 * 不再把 1826 行的 ChatWorkspace 父组件拖入 10fps 整树重渲染。
 */
function LiveTurnStopwatch({
  startedAtMs,
  durationMs,
}: {
  startedAtMs?: number;
  durationMs?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(id);
  }, []);
  const elapsed =
    startedAtMs !== undefined && now - startedAtMs >= 0 && now - startedAtMs < 600_000
      ? now - startedAtMs
      : Math.max(100, durationMs ?? 0);
  return <>{formatDurationMs(elapsed)}</>;
}
