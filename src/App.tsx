import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { BRAND, SYSTEM_NOISE_ALERTS } from '@/config/brand';
import {
  DEFAULT_CLUSTER_ID,
  fetchAvailableClusters,
  loadSavedClusterId,
  saveClusterId,
  type ClusterInfo,
} from '@/lib/clusterRegistry';
import {
  fetchAuthStatus,
  installAuth401Interceptor,
  logoutSession,
} from '@/lib/authApi';
import {
  buildApprovalMessage,
  createSession,
  deleteSession,
  generateId,
  getSessionTasks,
  listAgents,
  listSessions,
  renameSession,
  streamA2AMessage,
  type ApprovalPayload,
} from '@/lib/kagentApi';
import {
  detectNewAlertToasts,
  detectNewApprovalToasts,
  type LiveToastItem,
} from '@/lib/liveNotifications';
import { buildRouteHash, parseRouteFromHash } from '@/lib/routeHash';
import {
  applyStreamEvent,
  deriveSessionTitle,
  extractAgentRef,
  extractResourceTarget,
  findAgentById,
  makeCleanSessionTitle,
  parseSessionTasks,
} from '@/lib/taskParser';
import { fetchClusterTelemetry, fetchTelemetryRange } from '@/lib/telemetryApi';
import { applyTheme, getInitialTheme, type ThemeMode } from '@/lib/theme';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import type {
  A2AMessage,
  A2ATask,
  AgentResponse,
  ApprovalReceipt,
  ClusterTelemetry,
  PendingApproval,
  Session,
  TelemetryRangeSeries,
  TimeRangeMinutes,
} from '@/types/kagent';
import {
  fetchAmAlerts,
  fetchAmSilences,
  fetchDeliveryLogs,
  type DeliveryLogItem,
  type DeliveryStats24h,
  type EnrichedAmAlert,
} from '@/lib/alertsApi';
import {
  ApprovalsPage,
  type PendingInboxItem,
  type ReceiptHistoryItem,
} from './components/ApprovalsPage';
import { AlertsCenterPage } from './components/AlertsCenterPage';
import { ChatWorkspace } from './components/ChatWorkspace';
import {
  ClusterOnboardingModal,
  type ClusterModalTab,
} from './components/ClusterOnboardingModal';
import { ClusterResourcesPage } from './components/ClusterResourcesPage';
import { CommandCenterOverlay } from './components/CommandCenterOverlay';
import { CommandPalette } from './components/CommandPalette';
import { FaultDrillModal } from './components/FaultDrillModal';
import { LiveToastStack } from './components/LiveToastStack';
import { LogInsightsPage } from './components/LogInsightsPage';
import { LoginPage } from './components/LoginPage';
import { MetricsExplorerPage } from './components/MetricsExplorerPage';
import { ModelConfigModal } from './components/ModelConfigModal';
import { OverviewPage } from './components/OverviewPage';
import { SecurityOpsPage } from './components/SecurityOpsPage';
import { SideNav, type NavTab } from './components/SideNav';
import { SubagentModal } from './components/SubagentModal';

interface SessionIndexEntry {
  updatedAt: string;
  pendingApproval: PendingApproval | null;
  receipts: ApprovalReceipt[];
  rcaSummary: string;
  firstUserText: string;
  subagentSessionIds: string[];
}

const EMPTY_TELEMETRY: ClusterTelemetry = {
  nodesReady: null,
  nodesTotal: null,
  nodeLoad1: null,
  nodes: [],
  podsRunning: null,
  podsAbnormal: null,
  restarts1h: null,
  namespacesCount: null,
  deploymentsTotal: null,
  deploymentsUnavailable: null,
  cpuPercent: null,
  cpuCoresUsed: null,
  cpuCoresTotal: null,
  memoryPercent: null,
  memoryUsedBytes: null,
  memoryTotalBytes: null,
  diskPercent: null,
  diskUsedBytes: null,
  diskTotalBytes: null,
  netRxBytesPerSec: null,
  netTxBytesPerSec: null,
  podPhases: { Running: 0, Succeeded: 0, Pending: 0, Failed: 0, Unknown: 0 },
  namespacePods: [],
  topCpuPods: [],
  topMemPods: [],
  promAlerts: [],
  promAvailable: false,
  dispatchedAlerts: [],
  dispatcherAvailable: false,
  fetchedAt: 0,
};

const EMPTY_RANGE: TelemetryRangeSeries = {
  windowMinutes: 60,
  cpuSeries: [],
  memSeries: [],
  netRxSeries: [],
  netTxSeries: [],
};

function writeRouteToHash(tab: NavTab, sessionId?: string, replace = false) {
  const nextHash = buildRouteHash(tab, sessionId);
  if (window.location.hash !== nextHash) {
    if (replace) {
      window.history.replaceState(null, '', nextHash);
    } else {
      window.history.pushState(null, '', nextHash);
    }
  }
}

interface AuthenticatedAppProps {
  theme: ThemeMode;
  onToggleTheme: (next?: ThemeMode) => void;
  authUsername: string;
  onLogout: (allDevices?: boolean) => void;
}

function AuthenticatedApp({
  theme,
  onToggleTheme: handleToggleTheme,
  authUsername,
  onLogout,
}: AuthenticatedAppProps) {
  const initialRoute = useMemo(
    () => parseRouteFromHash(typeof window !== 'undefined' ? window.location.hash : ''),
    [],
  );

  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [clusters, setClusters] = useState<ClusterInfo[]>([
    { id: DEFAULT_CLUSTER_ID, label: DEFAULT_CLUSTER_ID, source: 'incluster' },
  ]);
  const [activeCluster, setActiveCluster] = useState<string>(() => loadSavedClusterId());
  const [agents, setAgents] = useState<AgentResponse[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [telemetry, setTelemetry] = useState<ClusterTelemetry>(EMPTY_TELEMETRY);
  const [timeWindow, setTimeWindow] = useState<TimeRangeMinutes>(60);
  const [nodeFilter, setNodeFilter] = useState<string>('ALL');
  const [rangeSeries, setRangeSeries] = useState<TelemetryRangeSeries>(EMPTY_RANGE);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedAgent, setSelectedAgent] = useState<AgentResponse | null>(null);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [tasks, setTasks] = useState<A2ATask[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [submittingSessionIds, setSubmittingSessionIds] = useState<Set<string>>(() => new Set());
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [initialIndexDone, setInitialIndexDone] = useState(false);

  const [cmdOpen, setCmdOpen] = useState(false);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [drillModalOpen, setDrillModalOpen] = useState(false);
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [clusterModalTab, setClusterModalTab] = useState<ClusterModalTab>('add');
  const [commandCenterOpen, setCommandCenterOpen] = useState(false);
  const [ccAlerts, setCcAlerts] = useState<EnrichedAmAlert[]>([]);
  const [ccActiveSilences, setCcActiveSilences] = useState(0);
  const [ccDeliveryLogs, setCcDeliveryLogs] = useState<DeliveryLogItem[]>([]);
  const [ccDeliveryStats, setCcDeliveryStats] = useState<DeliveryStats24h>({
    total: 0,
    ok: 0,
    fail: 0,
  });
  const [metricsDeepLink, setMetricsDeepLink] = useState<{ query: string; nonce: number }>({
    query: '',
    nonce: 0,
  });
  const [clusterDeepLink, setClusterDeepLink] = useState<{ path?: string; nonce: number }>({
    nonce: 0,
  });
  const [chatPrefill, setChatPrefill] = useState<{ text: string; nonce: number }>({
    text: '',
    nonce: 0,
  });
  const [subagentModalId, setSubagentModalId] = useState<string | null>(null);
  const [subagentTasks, setSubagentTasks] = useState<A2ATask[]>([]);
  const [loadingSubagent, setLoadingSubagent] = useState(false);

  const [sessionIndex, setSessionIndex] = useState<Record<string, SessionIndexEntry>>({});
  const [liveToasts, setLiveToasts] = useState<LiveToastItem[]>([]);
  const [securityPendingCount, setSecurityPendingCount] = useState(0);

  const seenApprovalIdsRef = useRef<Set<string>>(new Set());
  const baselineApprovalsDoneRef = useRef(false);
  const seenAlertKeysRef = useRef<Set<string>>(new Set());
  const baselineAlertsDoneRef = useRef(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeTabRef = useRef<NavTab>(initialRoute.tab);
  const activeSessionIdRef = useRef<string | null>(null);
  const timeWindowRef = useRef<TimeRangeMinutes>(60);
  const nodeFilterRef = useRef<string>('ALL');
  const activeClusterRef = useRef<string>(activeCluster);
  const telemetryNodesRef = useRef<ClusterTelemetry['nodes']>([]);
  const rangeReqIdRef = useRef(0);
  const clusterSwitchReqIdRef = useRef(0);
  const agentsRef = useRef<AgentResponse[]>([]);
  const sessionsRef = useRef<Session[]>([]);
  const loadReqIdRef = useRef(0);
  const subagentReqIdRef = useRef(0);
  const isStreamingRef = useRef(false);
  const fetchInFlightRef = useRef(false);
  const lastFetchedAtRef = useRef(0);
  const sessionIndexRef = useRef<Record<string, SessionIndexEntry>>({});
  const pendingDeepLinkSessionIdRef = useRef<string | undefined>(initialRoute.sessionId);
  const fromHashChangeRef = useRef(false);
  const hasSyncedInitialHashRef = useRef(false);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession]);

  useEffect(() => {
    timeWindowRef.current = timeWindow;
  }, [timeWindow]);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  useEffect(() => {
    if (!commandCenterOpen) return;
    let active = true;
    const sync = async () => {
      const [a, s, l] = await Promise.all([
        fetchAmAlerts(),
        fetchAmSilences(),
        fetchDeliveryLogs(60),
      ]);
      if (!active) return;
      if (a.ok) setCcAlerts(a.alerts);
      if (s.ok) {
        setCcActiveSilences(s.silences.filter((it) => it.status?.state === 'active').length);
      }
      if (l.ok) {
        setCcDeliveryLogs(l.logs);
        setCcDeliveryStats(l.stats24h);
      }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [commandCenterOpen]);

  useEffect(() => {
    sessionIndexRef.current = sessionIndex;
  }, [sessionIndex]);

  useEffect(() => {
    if (pendingDeepLinkSessionIdRef.current) {
      return;
    }
    if (fromHashChangeRef.current) {
      fromHashChangeRef.current = false;
      return;
    }
    const replace = !hasSyncedInitialHashRef.current;
    hasSyncedInitialHashRef.current = true;
    writeRouteToHash(activeTab, activeSession?.id, replace);
  }, [activeTab, activeSession?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshRangeForScope = useCallback(
    (win: TimeRangeMinutes, targetNodeName: string, targetCluster?: string) => {
      const reqId = ++rangeReqIdRef.current;
      const cid = targetCluster ?? activeClusterRef.current;
      const nodes = telemetryNodesRef.current;
      const matchedNode =
        targetNodeName !== 'ALL'
          ? nodes.find((n) => n.nodeName === targetNodeName) ?? {
              nodeName: targetNodeName,
              internalIP: '',
              instance: '',
            }
          : null;
      const includePeak = !matchedNode && nodes.length >= 2;
      void fetchTelemetryRange(win, matchedNode, includePeak, cid).then((next) => {
        if (rangeReqIdRef.current === reqId) {
          setRangeSeries(next);
        }
      });
    },
    [],
  );

  const handleChangeCluster = useCallback((nextClusterId: string) => {
    const cid = (nextClusterId || DEFAULT_CLUSTER_ID).trim() || DEFAULT_CLUSTER_ID;
    if (cid === activeClusterRef.current) return;
    activeClusterRef.current = cid;
    setActiveCluster(cid);
    saveClusterId(cid);
    setNodeFilter('ALL');
    nodeFilterRef.current = 'ALL';
    telemetryNodesRef.current = [];
    const reqId = ++clusterSwitchReqIdRef.current;
    setRefreshing(true);
    void fetchClusterTelemetry(cid)
      .then(async (tel) => {
        if (clusterSwitchReqIdRef.current !== reqId) return;
        telemetryNodesRef.current = tel.nodes;
        setTelemetry(tel);
        const nextRange = await fetchTelemetryRange(
          timeWindowRef.current,
          null,
          tel.nodes.length >= 2,
          cid,
        );
        if (clusterSwitchReqIdRef.current !== reqId) return;
        setRangeSeries(nextRange);
      })
      .finally(() => {
        if (clusterSwitchReqIdRef.current === reqId) {
          setRefreshing(false);
        }
      });
  }, []);

  const handleChangeTimeWindow = useCallback(
    (win: TimeRangeMinutes) => {
      setTimeWindow(win);
      timeWindowRef.current = win;
      refreshRangeForScope(win, nodeFilterRef.current);
    },
    [refreshRangeForScope],
  );

  const handleChangeNodeFilter = useCallback(
    (nextNode: string) => {
      const normalized = nextNode || 'ALL';
      setNodeFilter(normalized);
      nodeFilterRef.current = normalized;
      refreshRangeForScope(timeWindowRef.current, normalized);
    },
    [refreshRangeForScope],
  );

  const handleOpenClusterOnboarding = useCallback((tab: ClusterModalTab = 'add') => {
    setClusterModalTab(tab);
    setClusterModalOpen(true);
  }, []);

  const handleClustersChanged = useCallback(
    (nextActiveCluster?: string) => {
      void fetchAvailableClusters().then((list) => {
        setClusters(list);
        const target =
          nextActiveCluster && list.some((c) => c.id === nextActiveCluster)
            ? nextActiveCluster
            : !list.some((c) => c.id === activeClusterRef.current)
              ? DEFAULT_CLUSTER_ID
              : undefined;
        if (target && target !== activeClusterRef.current) {
          handleChangeCluster(target);
        } else {
          void fetchClusterTelemetry(activeClusterRef.current).then(setTelemetry);
        }
      });
    },
    [handleChangeCluster],
  );

  const indexTasksForSession = useCallback(
    (sessionId: string, updatedAt: string, taskList: A2ATask[]) => {
      const parsed = parseSessionTasks(taskList);
      const receipts = parsed.turns.flatMap((t) => t.approvalReceipts);
      setSessionIndex((prev) => ({
        ...prev,
        [sessionId]: {
          updatedAt,
          pendingApproval: parsed.pendingApproval,
          receipts,
          rcaSummary: parsed.rcaSummary,
          firstUserText: parsed.firstUserText,
          subagentSessionIds: parsed.subagentSessionIds,
        },
      }));
    },
    [],
  );

  const scanSessionsIndex = useCallback(async (sessList: Session[], forceAll = false) => {
    const target = sessList.slice(0, 50);
    const cache = sessionIndexRef.current;
    const toFetch = forceAll
      ? target
      : target.filter((s) => !cache[s.id] || cache[s.id].updatedAt !== s.updated_at);

    if (toFetch.length === 0) return;

    const batchSize = 6;
    const nextEntries: Record<string, SessionIndexEntry> = {};
    for (let i = 0; i < toFetch.length; i += batchSize) {
      const chunk = toFetch.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        chunk.map(async (s) => {
          const t = await getSessionTasks(s.id);
          const parsed = parseSessionTasks(t);
          return {
            id: s.id,
            updatedAt: s.updated_at,
            pendingApproval: parsed.pendingApproval,
            receipts: parsed.turns.flatMap((turn) => turn.approvalReceipts),
            rcaSummary: parsed.rcaSummary,
            firstUserText: parsed.firstUserText,
            subagentSessionIds: parsed.subagentSessionIds,
          };
        }),
      );
      for (const r of results) {
        if (r.status === 'fulfilled') {
          nextEntries[r.value.id] = {
            updatedAt: r.value.updatedAt,
            pendingApproval: r.value.pendingApproval,
            receipts: r.value.receipts,
            rcaSummary: r.value.rcaSummary,
            firstUserText: r.value.firstUserText,
            subagentSessionIds: r.value.subagentSessionIds,
          };
        }
      }
    }
    if (Object.keys(nextEntries).length > 0) {
      setSessionIndex((prev) => ({ ...prev, ...nextEntries }));
    }
  }, []);

  const loadSessionDetail = useCallback(
    async (session: Session, agentsOverride?: AgentResponse[]) => {
      if (activeSessionIdRef.current && activeSessionIdRef.current !== session.id) {
        abortRef.current?.abort();
        setIsStreaming(false);
      }

      const reqId = ++loadReqIdRef.current;
      activeSessionIdRef.current = session.id;
      setActiveSession(session);
      const agSource = agentsOverride || agentsRef.current;
      const matchedAgent = findAgentById(agSource, session.agent_id);
      if (matchedAgent) setSelectedAgent(matchedAgent);
      setLoadingTasks(true);
      try {
        const list = await getSessionTasks(session.id);
        if (loadReqIdRef.current !== reqId) return;
        setTasks(list);
        indexTasksForSession(session.id, session.updated_at, list);
      } catch (err) {
        if (loadReqIdRef.current !== reqId) return;
        setErrorBanner(err instanceof Error ? err.message : '加载会话任务失败');
        setTasks([]);
      } finally {
        if (loadReqIdRef.current === reqId) {
          setLoadingTasks(false);
        }
      }
    },
    [indexTasksForSession],
  );

  const fetchAllData = useCallback(
    async (forceScan = false) => {
      if (fetchInFlightRef.current && !forceScan) return;
      fetchInFlightRef.current = true;
      try {
        const curCluster = activeClusterRef.current;
        const curNodeName = nodeFilterRef.current;
        const curNodes = telemetryNodesRef.current;
        const matchedCurNode =
          curNodeName !== 'ALL'
            ? curNodes.find((n) => n.nodeName === curNodeName) ?? null
            : null;
        const [agList, sessList, clusterList, tel, range] = await Promise.all([
          listAgents(),
          listSessions(),
          fetchAvailableClusters(),
          fetchClusterTelemetry(curCluster),
          fetchTelemetryRange(
            timeWindowRef.current,
            matchedCurNode,
            !matchedCurNode && curNodes.length >= 2,
            curCluster,
          ),
        ]);
        setClusters(clusterList);
        if (
          clusterList.length > 0 &&
          !clusterList.some((c) => c.id === activeClusterRef.current)
        ) {
          activeClusterRef.current = DEFAULT_CLUSTER_ID;
          setActiveCluster(DEFAULT_CLUSTER_ID);
          saveClusterId(DEFAULT_CLUSTER_ID);
        }
        const agentOrder: Record<string, number> = {
          'sre-orchestrator': 0,
          'auto-ops-agent': 1,
          'my-first-k8s-agent': 2,
        };
        const sortedAgents = [...agList].sort((a, b) => {
          const na = extractAgentRef(a).name;
          const nb = extractAgentRef(b).name;
          const oa = agentOrder[na] ?? 99;
          const ob = agentOrder[nb] ?? 99;
          return oa !== ob ? oa - ob : na.localeCompare(nb);
        });
        const sortedSessions = [...sessList].sort(
          (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
        );
        agentsRef.current = sortedAgents;
        sessionsRef.current = sortedSessions;
        telemetryNodesRef.current = tel.nodes;
        lastFetchedAtRef.current = Date.now();
        setAgents(sortedAgents);
        setSessions(sortedSessions);
        setTelemetry(tel);
        setRangeSeries(range);
        // If multi-node cluster detected on first load and range didn't fetch peak yet, refresh once
        if (
          curNodeName === 'ALL' &&
          tel.nodes.length >= 2 &&
          !range.cpuPeakSeries &&
          curNodes.length < 2
        ) {
          refreshRangeForScope(timeWindowRef.current, 'ALL');
        }

        setSelectedAgent((cur) => {
          if (cur && sortedAgents.some((a) => a.id === cur.id)) return cur;
          return (
            sortedAgents.find((a) => extractAgentRef(a).name === BRAND.defaultAgentName) ||
            sortedAgents[0] ||
            null
          );
        });

        if (pendingDeepLinkSessionIdRef.current) {
          const targetId = pendingDeepLinkSessionIdRef.current;
          pendingDeepLinkSessionIdRef.current = undefined;
          const found = sortedSessions.find((s) => s.id === targetId);
          if (found) {
            hasSyncedInitialHashRef.current = true;
            void loadSessionDetail(found, sortedAgents);
          } else {
            hasSyncedInitialHashRef.current = true;
            writeRouteToHash('chat', undefined, true);
          }
        }

        void scanSessionsIndex(sortedSessions, forceScan).finally(() => {
          setInitialIndexDone(true);
        });
      } finally {
        fetchInFlightRef.current = false;
      }
    },
    [loadSessionDetail, refreshRangeForScope, scanSessionsIndex],
  );

  const fetchAllDataRef = useRef(fetchAllData);
  useEffect(() => {
    fetchAllDataRef.current = fetchAllData;
  }, [fetchAllData]);

  const handleManualRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchAllDataRef.current(true);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '加载集群数据失败');
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Initial load + 20s background live polling (pauses when tab hidden or streaming)
  useEffect(() => {
    let active = true;
    const runInitial = async () => {
      try {
        await fetchAllDataRef.current(false);
      } catch (err) {
        if (active) {
          setInitialIndexDone(true);
          setErrorBanner(err instanceof Error ? err.message : '加载集群数据失败');
        }
      }
    };
    void runInitial();

    const timer = window.setInterval(() => {
      if (isStreamingRef.current || document.visibilityState === 'hidden') return;
      void fetchAllDataRef.current(false).catch(() => {
        // Silent background poll failure
      });
    }, 20000);

    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'visible' &&
        !isStreamingRef.current &&
        Date.now() - lastFetchedAtRef.current >= 18000
      ) {
        void fetchAllDataRef.current(false).catch(() => {
          // Silent background refresh failure
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const onHistoryNav = () => {
      const route = parseRouteFromHash(window.location.hash);
      const currentTab = activeTabRef.current;
      const currentSid = activeSessionIdRef.current;

      if (route.tab === 'chat') {
        if (route.sessionId && route.sessionId !== currentSid) {
          const found = sessionsRef.current.find((s) => s.id === route.sessionId);
          if (found) {
            fromHashChangeRef.current = true;
            activeTabRef.current = 'chat';
            setActiveTab('chat');
            void loadSessionDetail(found);
            return;
          }
          if (currentTab !== 'chat') {
            fromHashChangeRef.current = true;
            activeTabRef.current = 'chat';
            setActiveTab('chat');
          }
          writeRouteToHash('chat', currentSid || undefined, true);
          return;
        }
        if (!route.sessionId && currentSid) {
          fromHashChangeRef.current = true;
          abortRef.current?.abort();
          setIsStreaming(false);
          activeSessionIdRef.current = null;
          activeTabRef.current = 'chat';
          setActiveTab('chat');
          setActiveSession(null);
          setTasks([]);
          return;
        }
      }

      if (route.tab !== currentTab) {
        fromHashChangeRef.current = true;
        activeTabRef.current = route.tab;
        setActiveTab(route.tab);
      } else {
        writeRouteToHash(
          route.tab,
          route.tab === 'chat' ? currentSid || undefined : undefined,
          true,
        );
      }
    };
    window.addEventListener('hashchange', onHistoryNav);
    window.addEventListener('popstate', onHistoryNav);
    return () => {
      window.removeEventListener('hashchange', onHistoryNav);
      window.removeEventListener('popstate', onHistoryNav);
    };
  }, [loadSessionDetail]);

  const handleInspectSubagent = useCallback(async (subSid: string) => {
    const reqId = ++subagentReqIdRef.current;
    setSubagentModalId(subSid);
    setLoadingSubagent(true);
    setSubagentTasks([]);
    try {
      const list = await getSessionTasks(subSid);
      if (subagentReqIdRef.current !== reqId) return;
      setSubagentTasks(list);
    } catch {
      if (subagentReqIdRef.current !== reqId) return;
      setSubagentTasks([]);
    } finally {
      if (subagentReqIdRef.current === reqId) {
        setLoadingSubagent(false);
      }
    }
  }, []);

  const handleOpenSession = useCallback(
    (session: Session) => {
      setActiveTab('chat');
      void loadSessionDetail(session);
    },
    [loadSessionDetail],
  );

  const handleOpenAgentChat = useCallback((agent: AgentResponse) => {
    abortRef.current?.abort();
    setIsStreaming(false);
    activeSessionIdRef.current = null;
    setSelectedAgent(agent);
    setActiveSession(null);
    setTasks([]);
    setActiveTab('chat');
  }, []);

  const streamUserMessage = useCallback(
    async (targetAgent: AgentResponse, targetSession: Session, text: string) => {
      const { namespace, name } = extractAgentRef(targetAgent);
      const userMsg: A2AMessage = {
        kind: 'message',
        messageId: generateId(),
        role: 'user',
        contextId: targetSession.id,
        parts: [{ kind: 'text', text }],
        metadata: { timestamp: Date.now() },
      };

      const optimisticTaskId = `optimistic-${generateId()}`;
      if (activeSessionIdRef.current === targetSession.id) {
        setTasks((prev) => [
          ...prev,
          {
            id: optimisticTaskId,
            contextId: targetSession.id,
            kind: 'task',
            history: [userMsg],
            artifacts: [],
            status: { state: 'working' },
          },
        ]);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setIsStreaming(true);
      setErrorBanner(null);

      try {
        for await (const ev of streamA2AMessage(namespace, name, userMsg, controller.signal)) {
          if (activeSessionIdRef.current !== targetSession.id) continue;
          const realTaskId =
            (typeof ev.taskId === 'string' && ev.taskId) ||
            (ev.kind === 'task' && typeof ev.id === 'string' ? ev.id : '');

          setTasks((prev) => {
            const hadOptimistic = realTaskId
              ? prev.some((t) => t.id === optimisticTaskId)
              : false;
            const base = hadOptimistic
              ? prev.filter((t) => t.id !== optimisticTaskId)
              : prev;
            const next = applyStreamEvent(base, ev, targetSession.id);
            if (!hadOptimistic || !realTaskId) return next;
            return next.map((t) => {
              if (t.id !== realTaskId) return t;
              const hist = t.history || [];
              const hasUserMsg = hist.some((m) => m.role === 'user');
              if (hasUserMsg) return t;
              return { ...t, history: [userMsg, ...hist] };
            });
          });
        }
      } catch (err) {
        if (!(err instanceof Error && err.name === 'AbortError')) {
          setErrorBanner(err instanceof Error ? err.message : '对话请求异常');
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setIsStreaming(false);
        try {
          const [fresh, refreshedSessions] = await Promise.all([
            getSessionTasks(targetSession.id),
            listSessions(),
          ]);
          const sorted = [...refreshedSessions].sort(
            (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
          );
          setSessions(sorted);
          const freshSess = sorted.find((s) => s.id === targetSession.id);
          indexTasksForSession(
            targetSession.id,
            freshSess?.updated_at || targetSession.updated_at,
            fresh,
          );
          if (activeSessionIdRef.current === targetSession.id) {
            setTasks(fresh);
          }
        } catch {
          // ignore secondary refresh errors
        }
      }
    },
    [indexTasksForSession],
  );

  const handleSendMessage = useCallback(
    async (text: string) => {
      const targetAgent =
        (activeSession && findAgentById(agents, activeSession.agent_id)) ||
        selectedAgent ||
        agents[0];
      if (!targetAgent) {
        setErrorBanner('未检测到可用的智能体');
        return;
      }

      let sess = activeSession;
      if (!sess) {
        const { namespace, name } = extractAgentRef(targetAgent);
        try {
          sess = await createSession(namespace, name, makeCleanSessionTitle(text));
          setSessions((prev) => [sess!, ...prev]);
          activeSessionIdRef.current = sess.id;
          setActiveSession(sess);
        } catch (err) {
          setErrorBanner(err instanceof Error ? err.message : '创建会话失败');
          return;
        }
      }

      await streamUserMessage(targetAgent, sess, text);
    },
    [activeSession, agents, selectedAgent, streamUserMessage],
  );

  const handleQuickDiagnose = useCallback(
    async (agentName: string, prompt: string, customTitle?: string) => {
      const targetAgent =
        agents.find((a) => extractAgentRef(a).name === agentName) ||
        selectedAgent ||
        agents[0];
      if (!targetAgent) return;

      abortRef.current?.abort();
      setSelectedAgent(targetAgent);
      setActiveTab('chat');
      setTasks([]);

      const { namespace, name } = extractAgentRef(targetAgent);
      try {
        const sessionTitle = customTitle?.trim() || makeCleanSessionTitle(prompt);
        const newSess = await createSession(namespace, name, sessionTitle);
        setSessions((prev) => [newSess, ...prev]);
        activeSessionIdRef.current = newSess.id;
        setActiveSession(newSess);
        await streamUserMessage(targetAgent, newSess, prompt);
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : '快捷排障启动失败');
      }
    },
    [agents, selectedAgent, streamUserMessage],
  );

  const handleSubmitApproval = useCallback(
    async (
      approval: PendingApproval,
      payload: ApprovalPayload,
      label: string,
      overrideSession?: Session,
    ) => {
      const sess = overrideSession || activeSession;
      if (!sess) return;
      const targetAgent =
        findAgentById(agents, sess.agent_id) || selectedAgent || agents[0];
      if (!targetAgent) return;

      const { namespace, name } = extractAgentRef(targetAgent);
      const msg = buildApprovalMessage(sess.id, approval.taskId, payload, label);
      const startedInCurrentChat = activeSessionIdRef.current === sess.id;

      if (overrideSession) {
        setSubmittingSessionIds((prev) => {
          const next = new Set(prev);
          next.add(sess.id);
          return next;
        });
      } else {
        setSubmittingApproval(true);
      }
      setErrorBanner(null);

      if (startedInCurrentChat) {
        setTasks((prev) =>
          prev.map((t) => {
            if (t.id !== approval.taskId) return t;
            return {
              ...t,
              history: [...(t.history || []), msg],
              status: { ...t.status, state: 'working' },
            };
          }),
        );
      }

      const controller = new AbortController();
      if (startedInCurrentChat) {
        abortRef.current = controller;
        setIsStreaming(true);
      }

      try {
        for await (const ev of streamA2AMessage(namespace, name, msg, controller.signal)) {
          if (activeSessionIdRef.current === sess.id) {
            setTasks((prev) => applyStreamEvent(prev, ev, sess.id));
          }
        }
      } catch (err) {
        if (!(err instanceof Error && err.name === 'AbortError')) {
          setErrorBanner(err instanceof Error ? err.message : '审批执行失败');
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsStreaming(false);
        }
        if (overrideSession) {
          setSubmittingSessionIds((prev) => {
            if (!prev.has(sess.id)) return prev;
            const next = new Set(prev);
            next.delete(sess.id);
            return next;
          });
        } else {
          setSubmittingApproval(false);
        }

        try {
          const [fresh, refreshedSessions] = await Promise.all([
            getSessionTasks(sess.id),
            listSessions(),
          ]);
          const sorted = [...refreshedSessions].sort(
            (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
          );
          setSessions(sorted);
          const freshSess = sorted.find((s) => s.id === sess.id);
          indexTasksForSession(sess.id, freshSess?.updated_at || sess.updated_at, fresh);
          if (activeSessionIdRef.current === sess.id) {
            setTasks(fresh);
          }
          if (approval.subagentSessionId) {
            const subSess = sorted.find((s) => s.id === approval.subagentSessionId);
            if (subSess) {
              const subFresh = await getSessionTasks(subSess.id);
              indexTasksForSession(subSess.id, subSess.updated_at, subFresh);
            }
          }
          void fetchClusterTelemetry(activeClusterRef.current).then(setTelemetry);
        } catch {
          // ignore
        }
      }
    },
    [activeSession, agents, indexTasksForSession, selectedAgent],
  );

  const handleRenameSession = useCallback(async (sessionId: string, newName: string) => {
    try {
      await renameSession(sessionId, newName);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, name: newName } : s)),
      );
      setActiveSession((prev) =>
        prev && prev.id === sessionId ? { ...prev, name: newName } : prev,
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '重命名会话失败');
    }
  }, []);

  const handleDeleteSession = useCallback(async (sessionId: string) => {
    try {
      await deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setSessionIndex((prev) => {
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
      if (activeSessionIdRef.current === sessionId) {
        abortRef.current?.abort();
        setIsStreaming(false);
        activeSessionIdRef.current = null;
        setActiveSession(null);
        setTasks([]);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '删除会话失败');
    }
  }, []);

  const getSessionTitle = useCallback(
    (session: Session) =>
      deriveSessionTitle(session.name, sessionIndex[session.id]?.firstUserText),
    [sessionIndex],
  );

  const childSubagentSessionIds = useMemo(() => {
    const set = new Set<string>();
    for (const entry of Object.values(sessionIndex)) {
      for (const subId of entry.subagentSessionIds) {
        set.add(subId);
      }
    }
    return set;
  }, [sessionIndex]);

  const pendingSessionIds = useMemo(() => {
    const set = new Set<string>();
    const sessionById = new Map(sessions.map((s) => [s.id, s]));
    for (const [sid, entry] of Object.entries(sessionIndex)) {
      if (!entry.pendingApproval) continue;
      const sess = sessionById.get(sid);
      if (childSubagentSessionIds.has(sid) || sess?.source === 'agent') continue;
      set.add(sid);
    }
    return set;
  }, [childSubagentSessionIds, sessionIndex, sessions]);

  const pendingInboxItems = useMemo<PendingInboxItem[]>(() => {
    const items: PendingInboxItem[] = [];
    for (const sess of sessions) {
      if (!pendingSessionIds.has(sess.id)) continue;
      const entry = sessionIndex[sess.id];
      if (entry?.pendingApproval) {
        items.push({
          session: sess,
          agent: findAgentById(agents, sess.agent_id),
          approval: entry.pendingApproval,
          rcaSummary: entry.rcaSummary,
        });
      }
    }
    return items;
  }, [agents, pendingSessionIds, sessionIndex, sessions]);

  const receiptHistoryItems = useMemo<ReceiptHistoryItem[]>(() => {
    const items: ReceiptHistoryItem[] = [];
    for (const sess of sessions) {
      if (sess.source === 'agent' || childSubagentSessionIds.has(sess.id)) continue;
      const entry = sessionIndex[sess.id];
      if (entry?.receipts.length) {
        const ag = findAgentById(agents, sess.agent_id);
        for (const rec of entry.receipts) {
          items.push({
            session: sess,
            agent: ag,
            receipt: rec,
            updatedAt: sess.updated_at,
          });
        }
      }
    }
    return items;
  }, [agents, childSubagentSessionIds, sessionIndex, sessions]);

  const activeAlertCount = useMemo(
    () =>
      telemetry.promAlerts.filter(
        (a) =>
          a.state === 'firing' && !SYSTEM_NOISE_ALERTS.has(a.labels?.alertname || ''),
      ).length,
    [telemetry.promAlerts],
  );

  const handleDismissToast = useCallback((id: string) => {
    setLiveToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Detect newly arrived pending approvals after baseline scan
  useEffect(() => {
    if (!initialIndexDone) return;
    const snapshots = pendingInboxItems.map((item) => {
      const firstCall = item.approval.calls[0];
      const target = firstCall ? extractResourceTarget(firstCall.name, firstCall.args) : null;
      const toolSummary = firstCall
        ? target
          ? `${firstCall.name} (${target})`
          : firstCall.name
        : '';
      const approvalKey = `${item.approval.taskId}:${item.approval.calls.map((c) => c.id).join(',')}`;
      return {
        sessionId: item.session.id,
        approvalKey,
        title: getSessionTitle(item.session),
        toolSummary,
      };
    });
    const isBaseline = !baselineApprovalsDoneRef.current;
    const { toasts, nextSeen } = detectNewApprovalToasts(
      snapshots,
      seenApprovalIdsRef.current,
      isBaseline,
    );
    seenApprovalIdsRef.current = nextSeen;
    baselineApprovalsDoneRef.current = true;
    if (toasts.length > 0) {
      setLiveToasts((prev) => [...prev, ...toasts].slice(-3));
    }
  }, [initialIndexDone, pendingInboxItems, getSessionTitle]);

  // Detect newly firing non-noise Prometheus alerts after baseline telemetry load
  useEffect(() => {
    if (telemetry.fetchedAt === 0 || !telemetry.promAvailable) return;
    const isBaseline = !baselineAlertsDoneRef.current;
    const { toasts, nextSeen } = detectNewAlertToasts(
      telemetry.promAlerts,
      SYSTEM_NOISE_ALERTS,
      seenAlertKeysRef.current,
      isBaseline,
    );
    seenAlertKeysRef.current = nextSeen;
    baselineAlertsDoneRef.current = true;
    if (toasts.length > 0) {
      setLiveToasts((prev) => [...prev, ...toasts].slice(-3));
    }
  }, [telemetry.fetchedAt, telemetry.promAvailable, telemetry.promAlerts]);

  const handleOpenHeadlamp = useCallback((path?: string) => {
    if (path) {
      setClusterDeepLink((cur) => ({ path, nonce: cur.nonce + 1 }));
    }
    setActiveTab('cluster');
  }, []);

  const handleAskAiPrefill = useCallback((prompt: string, agentName?: string) => {
    const preferredName = agentName || BRAND.defaultAgentName;
    const matched =
      agentsRef.current.find((a) => extractAgentRef(a).name === preferredName) ||
      agentsRef.current[0];
    abortRef.current?.abort();
    setIsStreaming(false);
    activeSessionIdRef.current = null;
    if (matched) setSelectedAgent(matched);
    setActiveSession(null);
    setTasks([]);
    setChatPrefill((cur) => ({ text: prompt, nonce: cur.nonce + 1 }));
    setActiveTab('chat');
  }, []);

  const activeModelLabel = useMemo(() => {
    const primary = selectedAgent || agents[0];
    if (!primary?.model) return undefined;
    return primary.model.split('/').pop() || primary.model;
  }, [agents, selectedAgent]);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-canvas text-ink lg:flex-row">
      <SideNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        pendingApprovalCount={pendingInboxItems.length}
        activeAlertCount={activeAlertCount}
        securityPendingCount={securityPendingCount}
        clusterOnline={agents.some((a) => a.deploymentReady)}
        clusters={clusters}
        activeCluster={activeCluster}
        onChangeCluster={handleChangeCluster}
        onOpenClusterOnboarding={handleOpenClusterOnboarding}
        refreshing={refreshing}
        activeModelLabel={activeModelLabel}
        authUsername={authUsername}
        onLogout={onLogout}
        onRefresh={() => void handleManualRefresh()}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenModelConfig={() => setModelModalOpen(true)}
        onOpenFaultDrill={() => setDrillModalOpen(true)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {errorBanner && (
          <div
            role="alert"
            className="shrink-0 border-b border-err-line bg-err-soft px-4 py-2 text-[12.5px] text-err-ink"
          >
            <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-2">
              <span>{errorBanner}</span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="font-medium hover:opacity-80"
              >
                关闭
              </button>
            </div>
          </div>
        )}

        {activeTab === 'overview' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <OverviewPage
              clusterId={activeCluster}
              clusters={clusters}
              onChangeCluster={handleChangeCluster}
              onOpenClusterOnboarding={handleOpenClusterOnboarding}
              agents={agents}
              sessions={sessions}
              telemetry={telemetry}
              rangeSeries={rangeSeries}
              timeWindow={timeWindow}
              nodeFilter={nodeFilter}
              refreshing={refreshing}
              onRefresh={() => void handleManualRefresh()}
              onChangeTimeWindow={handleChangeTimeWindow}
              onChangeNodeFilter={handleChangeNodeFilter}
              pendingSessionIds={pendingSessionIds}
              getSessionTitle={getSessionTitle}
              onOpenAgentChat={handleOpenAgentChat}
              onQuickDiagnose={(agName, prompt, title) =>
                void handleQuickDiagnose(agName, prompt, title)
              }
              onAskAiPrefill={handleAskAiPrefill}
              onOpenSession={handleOpenSession}
              onGoToApprovals={() => setActiveTab('approvals')}
              onOpenHeadlamp={handleOpenHeadlamp}
              onOpenFaultDrill={() => setDrillModalOpen(true)}
              onOpenCommandCenter={() => setCommandCenterOpen(true)}
            />
          </div>
        )}

        {activeTab === 'alerts' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <AlertsCenterPage
              activeCluster={activeCluster}
              authUsername={authUsername}
              onOpenCommandCenter={() => setCommandCenterOpen(true)}
              onQuickDiagnose={(agName, prompt, title) =>
                void handleQuickDiagnose(agName, prompt, title)
              }
              onOpenInMetricsExplorer={(promql) => {
                setMetricsDeepLink((prev) => ({ query: promql, nonce: prev.nonce + 1 }));
                setActiveTab('metrics');
              }}
            />
          </div>
        )}

        {activeTab === 'metrics' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MetricsExplorerPage
              activeCluster={activeCluster}
              initialQuery={metricsDeepLink}
              onQuickDiagnose={(agName, prompt, title) =>
                void handleQuickDiagnose(agName, prompt, title)
              }
            />
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <LogInsightsPage onAskAiPrefill={handleAskAiPrefill} />
          </div>
        )}

        {/* Keep ChatWorkspace mounted across tab switches */}
        <div
          className={
            activeTab === 'chat'
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : 'hidden'
          }
        >
          <ChatWorkspace
            agents={agents}
            sessions={sessions}
            selectedAgent={selectedAgent}
            activeSession={activeSession}
            tasks={tasks}
            loadingTasks={loadingTasks}
            isStreaming={isStreaming}
            submittingApproval={submittingApproval}
            pendingSessionIds={pendingSessionIds}
            getSessionTitle={getSessionTitle}
            onSelectAgent={(ag) => {
              abortRef.current?.abort();
              setIsStreaming(false);
              activeSessionIdRef.current = null;
              setSelectedAgent(ag);
              setActiveSession(null);
              setTasks([]);
            }}
            onSelectSession={(sess) => void loadSessionDetail(sess)}
            onNewChat={() => {
              abortRef.current?.abort();
              setIsStreaming(false);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setTasks([]);
            }}
            onRenameSession={handleRenameSession}
            onDeleteSession={handleDeleteSession}
            onSendMessage={handleSendMessage}
            onStopStreaming={() => abortRef.current?.abort()}
            onInspectSubagent={(subId) => void handleInspectSubagent(subId)}
            onOpenModelConfig={() => setModelModalOpen(true)}
            onOpenFaultDrill={() => setDrillModalOpen(true)}
            onOpenHeadlamp={handleOpenHeadlamp}
            prefillPrompt={chatPrefill.text}
            prefillNonce={chatPrefill.nonce}
            onSubmitApproval={(approval, payload, label) =>
              handleSubmitApproval(approval, payload, label)
            }
          />
        </div>

        {/* Keep Native ClusterResourcesPage mounted across tab switches for 0ms instant switching */}
        <div
          className={
            activeTab === 'cluster'
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : 'hidden'
          }
        >
          <ClusterResourcesPage
            key={activeCluster}
            clusterId={activeCluster}
            clusters={clusters}
            onChangeCluster={handleChangeCluster}
            onOpenClusterOnboarding={handleOpenClusterOnboarding}
            deepLinkPath={clusterDeepLink.path}
            deepLinkNonce={clusterDeepLink.nonce}
            onDiagnoseResource={(prompt, title, agentName) =>
              void handleQuickDiagnose(agentName || BRAND.defaultAgentName, prompt, title)
            }
          />
        </div>

        {activeTab === 'approvals' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ApprovalsPage
              pendingItems={pendingInboxItems}
              receiptItems={receiptHistoryItems}
              loading={!initialIndexDone}
              submittingSessionIds={submittingSessionIds}
              getSessionTitle={getSessionTitle}
              onOpenSession={handleOpenSession}
              onInspectSubagent={(subId) => void handleInspectSubagent(subId)}
              onDecide={(item, payload, label) =>
                handleSubmitApproval(item.approval, payload, label, item.session)
              }
            />
          </div>
        )}

        {activeTab === 'security' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SecurityOpsPage
              onStatsChange={setSecurityPendingCount}
              onSendToKubeSightAi={(prompt, title, agentName) =>
                void handleQuickDiagnose(agentName || BRAND.defaultAgentName, prompt, title)
              }
            />
          </div>
        )}
      </div>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        agents={agents}
        sessions={sessions}
        pendingSessionIds={pendingSessionIds}
        getSessionTitle={getSessionTitle}
        onChangeTab={setActiveTab}
        onOpenAgentChat={handleOpenAgentChat}
        onOpenSession={handleOpenSession}
        onQuickDiagnose={(agName, prompt, title) =>
          void handleQuickDiagnose(agName, prompt, title)
        }
        onRefresh={() => void handleManualRefresh()}
        onOpenModelConfig={() => setModelModalOpen(true)}
        onOpenFaultDrill={() => setDrillModalOpen(true)}
        onOpenClusterOnboarding={() => handleOpenClusterOnboarding('add')}
        onOpenCommandCenter={() => setCommandCenterOpen(true)}
      />

      <CommandCenterOverlay
        open={commandCenterOpen}
        onClose={() => setCommandCenterOpen(false)}
        activeCluster={activeCluster}
        clusters={clusters}
        onChangeCluster={handleChangeCluster}
        telemetry={telemetry}
        rangeSeries={rangeSeries}
        alerts={ccAlerts}
        silencesActiveCount={ccActiveSilences}
        deliveryLogs={ccDeliveryLogs}
        deliveryStats24h={ccDeliveryStats}
        refreshing={refreshing}
        onRefresh={() => {
          void handleManualRefresh();
          void Promise.all([fetchAmAlerts(), fetchAmSilences(), fetchDeliveryLogs(60)]).then(
            ([a, s, l]) => {
              if (a.ok) setCcAlerts(a.alerts);
              if (s.ok) {
                setCcActiveSilences(
                  s.silences.filter((it) => it.status?.state === 'active').length,
                );
              }
              if (l.ok) {
                setCcDeliveryLogs(l.logs);
                setCcDeliveryStats(l.stats24h);
              }
            },
          );
        }}
        onInspectAlert={() => {
          setCommandCenterOpen(false);
          setActiveTab('alerts');
        }}
      />

      <ClusterOnboardingModal
        open={clusterModalOpen}
        initialTab={clusterModalTab}
        activeCluster={activeCluster}
        onClose={() => setClusterModalOpen(false)}
        onSelectCluster={handleChangeCluster}
        onClustersChanged={handleClustersChanged}
      />

      <FaultDrillModal
        open={drillModalOpen}
        onClose={() => setDrillModalOpen(false)}
        onLaunchAutoOps={(prompt, title) =>
          void handleQuickDiagnose('auto-ops-agent', prompt, title)
        }
      />

      <ModelConfigModal
        open={modelModalOpen}
        onClose={() => setModelModalOpen(false)}
        agents={agents}
        onSaved={() => void handleManualRefresh()}
      />

      <SubagentModal
        sessionId={subagentModalId}
        tasks={subagentTasks}
        loading={loadingSubagent}
        onClose={() => {
          subagentReqIdRef.current++;
          setSubagentModalId(null);
        }}
      />

      <LiveToastStack
        toasts={liveToasts}
        onDismiss={handleDismissToast}
        onGoToApprovals={() => setActiveTab('approvals')}
        onGoToOverview={() => setActiveTab('overview')}
        onOpenSession={(sid) => {
          const found = sessions.find((s) => s.id === sid);
          if (found) handleOpenSession(found);
        }}
      />
    </div>
  );
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [authState, setAuthState] = useState<
    'checking' | 'unauthenticated' | 'authenticated' | 'error'
  >('checking');
  const [authUsername, setAuthUsername] = useState<string>('');
  const [authConfigured, setAuthConfigured] = useState<boolean>(true);
  const [totpRequired, setTotpRequired] = useState<boolean>(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authCheckError, setAuthCheckError] = useState<string | null>(null);

  const handleToggleTheme = useCallback((next?: ThemeMode) => {
    setTheme((cur) => {
      const resolved = next ?? (cur === 'dark' ? 'light' : 'dark');
      applyTheme(resolved);
      return resolved;
    });
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const checkAuth = useCallback(async () => {
    setAuthState('checking');
    setAuthCheckError(null);
    try {
      const status = await fetchAuthStatus();
      setAuthConfigured(status.configured);
      setTotpRequired(status.totpRequired);
      if (status.authenticated && status.username) {
        setAuthUsername(status.username);
        setAuthNotice(null);
        setAuthState('authenticated');
      } else {
        setAuthUsername('');
        setAuthState('unauthenticated');
      }
    } catch (err) {
      setAuthUsername('');
      setAuthCheckError(
        err instanceof Error ? err.message : '无法连接鉴权网关，请确认 kubesight-auth 已就绪',
      );
      setAuthState('error');
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetchAuthStatus()
      .then((status) => {
        if (!active) return;
        setAuthConfigured(status.configured);
        setTotpRequired(status.totpRequired);
        if (status.authenticated && status.username) {
          setAuthUsername(status.username);
          setAuthState('authenticated');
        } else {
          setAuthState('unauthenticated');
        }
      })
      .catch((err) => {
        if (!active) return;
        setAuthCheckError(
          err instanceof Error ? err.message : '无法连接鉴权网关，请确认 kubesight-auth 已就绪',
        );
        setAuthState('error');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (authState !== 'authenticated') return;
    return installAuth401Interceptor(() => {
      setAuthUsername('');
      setAuthNotice('登录会话已过期或已在其他设备注销，请重新登录');
      setAuthState('unauthenticated');
    });
  }, [authState]);

  const handleLogout = useCallback((allDevices = false) => {
    void logoutSession(allDevices).finally(() => {
      setAuthUsername('');
      setAuthNotice(allDevices ? '已注销所有设备上的登录会话' : '您已安全退出登录');
      setAuthState('unauthenticated');
    });
  }, []);

  if (authState === 'checking') {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center gap-3 bg-canvas text-ink">
        <Loader2 className="h-6 w-6 animate-spin text-chart-1" />
        <div className="text-[13px] font-medium text-muted">正在校验安全会话…</div>
      </div>
    );
  }

  if (authState === 'error') {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center bg-canvas px-4 text-ink">
        <div className="w-full max-w-[380px] rounded-2xl border border-line bg-surface p-6 text-center shadow-lg">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-err-line bg-err-soft text-err-ink">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <h1 className="text-[16px] font-semibold text-ink">鉴权网关暂不可达</h1>
          <p className="mt-1.5 text-[12.5px] text-muted">
            {authCheckError || '为保障集群安全，未完成身份校验前禁止访问控制台。'}
          </p>
          <button
            type="button"
            onClick={() => void checkAuth()}
            className="ks-tap mt-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-[12.5px] font-semibold text-canvas hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重新连接验证</span>
          </button>
        </div>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <LoginPage
        theme={theme}
        onToggleTheme={handleToggleTheme}
        configured={authConfigured}
        totpRequired={totpRequired}
        notice={authNotice}
        onAuthenticated={(username) => {
          setAuthUsername(username);
          setAuthNotice(null);
          setAuthState('authenticated');
        }}
      />
    );
  }

  return (
    <ErrorBoundary>
      <AuthenticatedApp
        theme={theme}
        onToggleTheme={handleToggleTheme}
        authUsername={authUsername}
        onLogout={handleLogout}
      />
    </ErrorBoundary>
  );
}

export default App;
