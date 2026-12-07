import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Flame,
  Gauge,
  Layers,
  LayoutGrid,
  Lock,
  MoreHorizontal,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ResponsiveGridLayout, useContainerWidth, type Layout } from 'react-grid-layout';
import {
  QUICK_DIAGNOSTICS,
  SYSTEM_NOISE_ALERTS,
  getAgentProfile,
} from '@/config/brand';
import { DEFAULT_CLUSTER_ID, type ClusterInfo } from '@/lib/clusterRegistry';
import {
  BUILTIN_WIDGET_CATALOG,
  DASHBOARD_GRID_MARGIN_Y,
  DASHBOARD_GRID_ROW_HEIGHT,
  appendWidgetToLayout,
  buildPresetCapacityLayout,
  buildPresetOverviewLayout,
  exportDashboardConfigJson,
  findMetricWidgetDef,
  getDefaultSizeForWidget,
  importDashboardConfigJson,
  loadDashboardConfig,
  saveDashboardConfig,
  type BuiltinWidgetId,
  type DashboardGridItem,
  type DashboardStorageV1,
  type DashboardViewConfig,
  type MetricWidgetDefinition,
} from '@/lib/dashboardConfig';
import {
  computeBottleneckMetric,
  extractInstanceHost,
  sortNodesByHealthAndPressure,
} from '@/lib/nodeTelemetry';
import { buildWidgetAiPrompt, formatWindowLabel } from '@/lib/promCustomApi';
import { extractAgentRef, formatRelativeTime } from '@/lib/taskParser';
import type {
  AgentResponse,
  ClusterTelemetry,
  PromAlert,
  Session,
  TelemetryRangeSeries,
  TimeRangeMinutes,
} from '@/types/kagent';
import { AiProbeFab, type AiProbeMode } from './AiProbeFab';
import {
  InteractiveTrendChart,
  PodDonutChart,
  PodHotspotBars,
  RadialGauge,
} from './DashboardCharts';
import {
  DashboardCardFrame,
  MetricWidgetCard,
  WidgetErrorBoundary,
  type ProbeTargetEntry,
} from './MetricWidgetCard';
import { NodeComparisonCard } from './NodeComparisonCard';
import { WidgetLibraryDrawer } from './WidgetLibraryDrawer';

interface OverviewPageProps {
  clusterId?: string;
  clusters?: ClusterInfo[];
  onChangeCluster?: (clusterId: string) => void;
  onOpenClusterOnboarding?: (tab?: 'list' | 'add') => void;
  agents: AgentResponse[];
  sessions: Session[];
  telemetry: ClusterTelemetry;
  rangeSeries: TelemetryRangeSeries;
  timeWindow: TimeRangeMinutes;
  nodeFilter: string;
  refreshing: boolean;
  onRefresh: () => void;
  onChangeTimeWindow: (win: TimeRangeMinutes) => void;
  onChangeNodeFilter: (nodeName: string) => void;
  pendingSessionIds: Set<string>;
  getSessionTitle: (session: Session) => string;
  onOpenAgentChat: (agent: AgentResponse) => void;
  onQuickDiagnose: (agentName: string, prompt: string, title?: string) => void;
  onAskAiPrefill: (prompt: string, agentName?: string) => void;
  onOpenSession: (session: Session) => void;
  onGoToApprovals: () => void;
  onOpenHeadlamp: (path?: string) => void;
  onOpenFaultDrill: () => void;
  onOpenCommandCenter?: () => void;
}

function formatSyncAge(fetchedAt: number, nowMs: number): string {
  if (!fetchedAt) return '同步中...';
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec <= 3) return '刚刚同步';
  if (diffSec < 60) return `${diffSec}s 前同步`;
  return `${Math.floor(diffSec / 60)}m 前同步`;
}

function formatRateFromKB(kbPerSec: number): string {
  if (kbPerSec >= 1024) return `${(kbPerSec / 1024).toFixed(2)} MB/s`;
  if (kbPerSec >= 10) return `${kbPerSec.toFixed(1)} KB/s`;
  return `${kbPerSec.toFixed(2)} KB/s`;
}

function formatMillicores(cores: number): string {
  const m = cores * 1000;
  return m >= 100 ? `${Math.round(m)}m` : `${m.toFixed(1)}m`;
}

function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${Math.round(mib)} MiB`;
}

function formatGiBPair(usedBytes: number | null, totalBytes: number | null): string | undefined {
  if (usedBytes === null || totalBytes === null || totalBytes <= 0) return undefined;
  const gib = 1024 ** 3;
  const usedGiB = usedBytes / gib;
  const totalGiB = totalBytes / gib;
  const uStr = usedGiB >= 100 ? usedGiB.toFixed(0) : usedGiB.toFixed(1);
  const tStr = totalGiB >= 100 ? totalGiB.toFixed(0) : totalGiB.toFixed(1);
  return `${uStr} / ${tStr} GiB`;
}

function formatCpuPair(usedCores: number | null, totalCores: number | null): string | undefined {
  if (usedCores === null || totalCores === null || totalCores <= 0) return undefined;
  const uStr = usedCores >= 10 ? usedCores.toFixed(1) : usedCores.toFixed(2);
  const tStr = Number.isInteger(totalCores) ? String(totalCores) : totalCores.toFixed(1);
  return `${uStr} / ${tStr} 核`;
}

function buildCompactSmLayout(items: DashboardGridItem[]): DashboardGridItem[] {
  let yCursor = 0;
  return items.map((item) => {
    const w = item.w <= 3 ? 3 : 6;
    const next: DashboardGridItem = {
      ...item,
      x: 0,
      y: yCursor,
      w,
      minW: Math.min(item.minW ?? 2, 6),
    };
    yCursor += item.h;
    return next;
  });
}

export function OverviewPage({
  clusterId = DEFAULT_CLUSTER_ID,
  clusters = [],
  onChangeCluster,
  onOpenClusterOnboarding,
  agents,
  sessions,
  telemetry,
  rangeSeries,
  timeWindow,
  nodeFilter,
  refreshing,
  onRefresh,
  onChangeTimeWindow,
  onChangeNodeFilter,
  pendingSessionIds,
  getSessionTitle,
  onOpenAgentChat,
  onQuickDiagnose,
  onAskAiPrefill,
  onOpenSession,
  onGoToApprovals,
  onOpenHeadlamp,
  onOpenCommandCenter,
}: OverviewPageProps) {
  const [showSystemNoise, setShowSystemNoise] = useState(false);
  const [feedTab, setFeedTab] = useState<'alerts' | 'history'>('alerts');
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Custom Dashboard state (versioned localStorage persistence)
  const [dashConfig, setDashConfig] = useState<DashboardStorageV1>(() => loadDashboardConfig());
  const [editMode, setEditMode] = useState(false);
  const [nsFilterState, setNsFilterState] = useState<{ cluster: string; ns: string }>({
    cluster: clusterId,
    ns: 'ALL',
  });
  const namespaceFilter = nsFilterState.cluster === clusterId ? nsFilterState.ns : 'ALL';
  const setNamespaceFilter = useCallback(
    (next: string) => setNsFilterState({ cluster: clusterId, ns: next }),
    [clusterId],
  );
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const [nodeSearch, setNodeSearch] = useState('');
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [editingCustomWidget, setEditingCustomWidget] = useState<MetricWidgetDefinition | null>(
    null,
  );
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsMode, setSaveAsMode] = useState<'clone' | 'blank'>('clone');
  const [saveAsName, setSaveAsName] = useState('');
  const [statusNotice, setStatusNotice] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [probeMode, setProbeMode] = useState<AiProbeMode>('idle');
  const [probeHoveredId, setProbeHoveredId] = useState<string | null>(null);
  const probeTargetsRef = useRef<Map<string, ProbeTargetEntry>>(new Map());
  const importFileRef = useRef<HTMLInputElement>(null);

  const registerProbeTarget = useCallback((id: string, entry: ProbeTargetEntry | null) => {
    if (entry) {
      probeTargetsRef.current.set(id, entry);
    } else {
      probeTargetsRef.current.delete(id);
    }
  }, []);

  const enterEditMode = useCallback((next: boolean) => {
    setEditMode(next);
    if (next) {
      setProbeMode('idle');
      setProbeHoveredId(null);
    }
  }, []);

  const handleTriggerProbeTarget = useCallback(
    (targetId: string) => {
      setProbeMode('idle');
      setProbeHoveredId(null);
      const entry = probeTargetsRef.current.get(targetId);
      if (!entry) return;
      const { prompt, agentName } = entry.getPrompt();
      onAskAiPrefill(prompt, agentName);
    },
    [onAskAiPrefill],
  );

  const { width: gridWidth, containerRef: gridContainerRef, mounted: gridMounted } =
    useContainerWidth({ initialWidth: 1200 });

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 4000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!statusNotice) return;
    const t = window.setTimeout(() => setStatusNotice(null), 3800);
    return () => window.clearTimeout(t);
  }, [statusNotice]);

  useEffect(() => {
    if (!nodeMenuOpen && !moreMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (nodeMenuOpen && nodeMenuRef.current && !nodeMenuRef.current.contains(e.target as Node)) {
        setNodeMenuOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNodeMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreMenuOpen, nodeMenuOpen]);

  const updateDashConfig = useCallback(
    (updater: (prev: DashboardStorageV1) => DashboardStorageV1) => {
      setDashConfig((prev) => {
        const next = updater(prev);
        saveDashboardConfig(next);
        return next;
      });
    },
    [],
  );

  const activeView: DashboardViewConfig = useMemo(
    () =>
      dashConfig.views.find((v) => v.id === dashConfig.activeViewId) || dashConfig.views[0],
    [dashConfig.activeViewId, dashConfig.views],
  );

  const activeWidgetIds = useMemo(
    () => new Set(activeView.layout.map((item) => item.i)),
    [activeView.layout],
  );

  const availableNamespaces = useMemo(() => {
    const set = new Set<string>(['kagent', 'biz-test', 'monitoring', 'kube-system']);
    for (const ns of telemetry.namespacePods) {
      if (ns.namespace) set.add(ns.namespace);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [telemetry.namespacePods]);

  const handlePersistGridLayout = useCallback(
    (nextLayout: Layout) => {
      if (!editMode) return;
      updateDashConfig((prev) => ({
        ...prev,
        views: prev.views.map((v) => {
          if (v.id !== activeView.id) return v;
          const prevMap = new Map(v.layout.map((it) => [it.i, it]));
          const merged: DashboardGridItem[] = nextLayout
            .filter((it) => prevMap.has(it.i))
            .map((it) => {
              const old = prevMap.get(it.i)!;
              const defSize = getDefaultSizeForWidget(it.i, prev.customWidgets);
              return {
                i: it.i,
                x: Math.max(0, Math.min(11, Math.round(it.x))),
                y: Math.max(0, Math.round(it.y)),
                w: Math.max(defSize.minW, Math.min(12, Math.round(it.w))),
                h: Math.max(defSize.minH, Math.round(it.h)),
                minW: old.minW ?? defSize.minW,
                minH: old.minH ?? defSize.minH,
              };
            });
          return { ...v, layout: merged };
        }),
      }));
    },
    [activeView.id, editMode, updateDashConfig],
  );

  const handleSelectView = (viewId: string) => {
    updateDashConfig((prev) => ({ ...prev, activeViewId: viewId }));
  };

  const handleAddWidget = (widgetId: string) => {
    updateDashConfig((prev) => ({
      ...prev,
      views: prev.views.map((v) =>
        v.id === activeView.id
          ? { ...v, layout: appendWidgetToLayout(v.layout, widgetId, prev.customWidgets) }
          : v,
      ),
    }));
  };

  const handleRemoveWidget = (widgetId: string) => {
    updateDashConfig((prev) => ({
      ...prev,
      views: prev.views.map((v) =>
        v.id === activeView.id
          ? { ...v, layout: v.layout.filter((item) => item.i !== widgetId) }
          : v,
      ),
    }));
  };

  const handleResetActiveView = () => {
    updateDashConfig((prev) => ({
      ...prev,
      views: prev.views.map((v) => {
        if (v.id !== activeView.id) return v;
        if (v.presetKey === 'capacity') {
          return { ...v, layout: buildPresetCapacityLayout() };
        }
        return { ...v, layout: buildPresetOverviewLayout() };
      }),
    }));
    setStatusNotice({ tone: 'ok', text: `已恢复「${activeView.name}」默认布局` });
  };

  const handleCreateCustomView = () => {
    const clean = saveAsName.trim();
    if (!clean) return;
    const newId = `view-${Date.now().toString(36)}`;
    const newView: DashboardViewConfig = {
      id: newId,
      name: clean.slice(0, 32),
      builtin: false,
      layout:
        saveAsMode === 'clone'
          ? activeView.layout.map((item) => ({ ...item }))
          : [],
    };
    updateDashConfig((prev) => ({
      ...prev,
      activeViewId: newId,
      views: [...prev.views, newView],
    }));
    setSaveAsOpen(false);
    setSaveAsName('');
    enterEditMode(true);
    if (saveAsMode === 'blank') {
      setEditingCustomWidget(null);
      setLibraryOpen(true);
    }
    setStatusNotice({ tone: 'ok', text: `已创建自定义视图「${newView.name}」` });
  };

  const handleDeleteActiveView = () => {
    if (activeView.builtin) return;
    updateDashConfig((prev) => {
      const remaining = prev.views.filter((v) => v.id !== activeView.id);
      return {
        ...prev,
        activeViewId: remaining[0]?.id || 'view-overview',
        views: remaining,
      };
    });
    setStatusNotice({ tone: 'ok', text: `已删除自定义视图「${activeView.name}」` });
  };

  const handleSaveCustomWidget = (widget: MetricWidgetDefinition, addToCurrentView: boolean) => {
    updateDashConfig((prev) => {
      const exists = prev.customWidgets.some((w) => w.id === widget.id);
      const nextCustom = exists
        ? prev.customWidgets.map((w) => (w.id === widget.id ? widget : w))
        : [...prev.customWidgets, widget];
      const nextViews = addToCurrentView
        ? prev.views.map((v) =>
            v.id === activeView.id
              ? { ...v, layout: appendWidgetToLayout(v.layout, widget.id, nextCustom) }
              : v,
          )
        : prev.views;
      return {
        ...prev,
        customWidgets: nextCustom,
        views: nextViews,
      };
    });
    setEditingCustomWidget(null);
    setStatusNotice({
      tone: 'ok',
      text: addToCurrentView
        ? `已保存并添加「${widget.title}」`
        : `已更新自由指标卡「${widget.title}」`,
    });
  };

  const handleDeleteCustomWidget = (widgetId: string) => {
    updateDashConfig((prev) => ({
      ...prev,
      customWidgets: prev.customWidgets.filter((w) => w.id !== widgetId),
      views: prev.views.map((v) => ({
        ...v,
        layout: v.layout.filter((it) => it.i !== widgetId),
      })),
    }));
  };

  const handleExportJson = () => {
    const json = exportDashboardConfigJson(dashConfig);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kubesight-dashboard-v1-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusNotice({ tone: 'ok', text: '已导出仪表盘配置 JSON' });
  };

  const handleImportJsonFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const res = importDashboardConfigJson(text);
      if (!res.ok || !res.config) {
        setStatusNotice({ tone: 'err', text: res.error || '导入失败：配置格式无效' });
        return;
      }
      setDashConfig(res.config);
      saveDashboardConfig(res.config);
      setStatusNotice({
        tone: 'ok',
        text: `已导入 ${res.config.views.length} 套视图与 ${res.config.customWidgets.length} 张自由指标卡`,
      });
    };
    reader.readAsText(file);
  };

  const sortedNodes = useMemo(
    () => sortNodesByHealthAndPressure(telemetry.nodes),
    [telemetry.nodes],
  );

  const selectedNodeObj = useMemo(
    () =>
      nodeFilter !== 'ALL'
        ? telemetry.nodes.find((n) => n.nodeName === nodeFilter) ?? null
        : null,
    [telemetry.nodes, nodeFilter],
  );

  const cpuBottleneck = useMemo(
    () => computeBottleneckMetric(telemetry.nodes, nodeFilter, (n) => n.cpuPercent, '%'),
    [telemetry.nodes, nodeFilter],
  );
  const memBottleneck = useMemo(
    () => computeBottleneckMetric(telemetry.nodes, nodeFilter, (n) => n.memoryPercent, '%'),
    [telemetry.nodes, nodeFilter],
  );
  const diskBottleneck = useMemo(
    () => computeBottleneckMetric(telemetry.nodes, nodeFilter, (n) => n.diskPercent, '%'),
    [telemetry.nodes, nodeFilter],
  );

  // Filtered telemetry slices for native widgets when namespaceFilter / nodeFilter is active
  const activeAlerts = telemetry.promAlerts.filter(
    (a) => a.state === 'firing' || a.state === 'pending',
  );
  const scopedActiveAlerts = activeAlerts.filter((a) => {
    if (namespaceFilter !== 'ALL' && a.labels?.namespace && a.labels.namespace !== namespaceFilter) {
      return false;
    }
    if (nodeFilter !== 'ALL') {
      const labelNode = a.labels?.node;
      const labelInst = a.labels?.instance;
      if (labelNode && labelNode !== nodeFilter) return false;
      if (!labelNode && labelInst && selectedNodeObj?.internalIP) {
        const host = extractInstanceHost(labelInst);
        if (host && host !== selectedNodeObj.internalIP && host !== nodeFilter) return false;
      }
    }
    return true;
  });
  const businessAlerts = scopedActiveAlerts.filter(
    (a) => !SYSTEM_NOISE_ALERTS.has(a.labels?.alertname || ''),
  );
  const businessFiringCount = businessAlerts.filter((a) => a.state === 'firing').length;
  const hiddenNoiseCount = scopedActiveAlerts.length - businessAlerts.length;
  const visiblePromAlerts = showSystemNoise ? scopedActiveAlerts : businessAlerts;

  const scopedTopCpuPods = useMemo(
    () =>
      telemetry.topCpuPods
        .filter((p) => {
          if (namespaceFilter !== 'ALL' && p.namespace !== namespaceFilter) return false;
          if (nodeFilter !== 'ALL' && p.node && p.node !== nodeFilter) return false;
          return true;
        })
        .slice(0, 5),
    [telemetry.topCpuPods, namespaceFilter, nodeFilter],
  );
  const scopedTopMemPods = useMemo(
    () =>
      telemetry.topMemPods
        .filter((p) => {
          if (namespaceFilter !== 'ALL' && p.namespace !== namespaceFilter) return false;
          if (nodeFilter !== 'ALL' && p.node && p.node !== nodeFilter) return false;
          return true;
        })
        .slice(0, 5),
    [telemetry.topMemPods, namespaceFilter, nodeFilter],
  );

  const recentAlertSessions = sessions
    .filter(
      (s) =>
        s.source !== 'agent' &&
        (s.name.includes('Prometheus') ||
          s.name.includes('告警') ||
          getSessionTitle(s).startsWith('告警')),
    )
    .slice(0, 12);

  const mergedAlertHistory = (() => {
    const seenSessionIds = new Set<string>();
    const items: Array<{
      key: string;
      title: string;
      subtitle: string;
      timestampMs: number;
      linkedSession?: Session;
      isPending: boolean;
      backfilled?: boolean;
    }> = [];

    for (const rec of telemetry.dispatchedAlerts) {
      if (namespaceFilter !== 'ALL' && rec.namespace && rec.namespace !== namespaceFilter) continue;
      if (rec.session_id) seenSessionIds.add(rec.session_id);
      const linkedSession = rec.session_id
        ? sessions.find((s) => s.id === rec.session_id)
        : undefined;
      const isPending = rec.session_id ? pendingSessionIds.has(rec.session_id) : false;
      const tsMs = rec.timestamp > 1e12 ? rec.timestamp : rec.timestamp * 1000;
      items.push({
        key: rec.id,
        title: rec.alertname,
        subtitle: `${rec.namespace ? `${rec.namespace}/${rec.pod || '*'} · ` : ''}${formatRelativeTime(rec.timestamp)}`,
        timestampMs: tsMs,
        linkedSession,
        isPending,
      });
    }

    for (const sess of recentAlertSessions) {
      if (seenSessionIds.has(sess.id)) continue;
      seenSessionIds.add(sess.id);
      const isPending = pendingSessionIds.has(sess.id);
      items.push({
        key: `sess-${sess.id}`,
        title: getSessionTitle(sess),
        subtitle: `${formatRelativeTime(sess.updated_at)}${isPending ? ' · 待人工审批' : ' · 历史回填'}`,
        timestampMs: Date.parse(sess.updated_at) || 0,
        linkedSession: sess,
        isPending,
        backfilled: true,
      });
    }

    return items.sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 8);
  })();

  const handleDiagnosePromAlert = (alert: PromAlert) => {
    const labels = alert.labels || {};
    const ann = alert.annotations || {};
    const alertName = labels.alertname || '未知告警';
    const scope =
      labels.namespace && labels.pod
        ? `${labels.namespace}/${labels.pod}`
        : labels.namespace && labels.namespace !== 'cluster'
          ? labels.namespace
          : '';
    const title = scope ? `告警 · ${alertName} (${scope})` : `告警 · ${alertName}`;
    const prompt = [
      '请分析以下 Prometheus 实时告警，结合集群当前状态做只读取证与根因定位；如需变更请发起人工审批：',
      `- 告警名称: ${alertName}`,
      `- 状态: ${alert.state || 'firing'}`,
      `- 级别: ${labels.severity || 'unknown'}`,
      `- 命名空间: ${labels.namespace || 'cluster'}`,
      labels.pod ? `- Pod: ${labels.pod}` : null,
      labels.job ? `- Job: ${labels.job}` : null,
      ann.summary ? `- 摘要: ${ann.summary}` : null,
      ann.description ? `- 详情: ${ann.description}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    onQuickDiagnose('auto-ops-agent', prompt, title);
  };

  const handleInspectPod = (namespace: string, pod: string) => {
    const prompt = `请排查命名空间 ${namespace} 下 Pod ${pod} 的资源使用情况、容器状态、近期事件与日志摘要，评估是否存在性能瓶颈或异常风险。`;
    onQuickDiagnose('my-first-k8s-agent', prompt, `排查 · ${namespace}/${pod}`);
  };

  const isLoadingTelemetry = telemetry.fetchedAt === 0;
  const nodesKnown = telemetry.nodesReady !== null && telemetry.nodesTotal !== null;
  const nodesHealthy =
    nodesKnown && telemetry.nodesTotal! > 0 && telemetry.nodesReady === telemetry.nodesTotal;
  const pendingCount = pendingSessionIds.size;

  const maxNsCount =
    telemetry.namespacePods.length > 0
      ? Math.max(...telemetry.namespacePods.map((n) => n.count), 1)
      : 1;

  const timeOptions: Array<{ value: TimeRangeMinutes; label: string }> = [
    { value: 15, label: '15m' },
    { value: 60, label: '1h' },
    { value: 360, label: '6h' },
  ];

  const effectiveLgLayout = useMemo(() => {
    if (editMode) return activeView.layout;
    const nodeItem = activeView.layout.find((it) => it.i === 'builtin:node_comparison');
    if (!nodeItem) return activeView.layout;
    // Dynamically size node comparison height by node count (single node stays compact h=4)
    const nodeCount = Math.max(1, telemetry.nodes.length);
    const desiredH = Math.min(10, Math.max(4, 2 + nodeCount * 2));
    const delta = desiredH - nodeItem.h;
    if (delta === 0) return activeView.layout;
    return activeView.layout.map((it) => {
      if (it.i === nodeItem.i) return { ...it, h: desiredH };
      if (it.y >= nodeItem.y + nodeItem.h) return { ...it, y: Math.max(0, it.y + delta) };
      return it;
    });
  }, [activeView.layout, editMode, telemetry.nodes.length]);

  const compactSmLayout = useMemo(
    () => buildCompactSmLayout(effectiveLgLayout),
    [effectiveLgLayout],
  );

  // Register all 8 diagnosable built-in cards for AI Probe drop/pick (builtin:agents explicitly excluded)
  useEffect(() => {
    const builtinMap: Array<[BuiltinWidgetId, ProbeTargetEntry]> = [
      [
        'builtin:gauges',
        {
          title: '集群资源水位',
          getPrompt: () => {
            const cpuVal = cpuBottleneck.primaryValue ?? telemetry.cpuPercent;
            const memVal = memBottleneck.primaryValue ?? telemetry.memoryPercent;
            const diskVal = diskBottleneck.primaryValue ?? telemetry.diskPercent;
            const summary = [
              cpuVal !== null ? `CPU ${cpuVal.toFixed(1)}%` : null,
              memVal !== null ? `内存 ${memVal.toFixed(1)}%` : null,
              diskVal !== null ? `根分区 ${diskVal.toFixed(1)}%` : null,
            ]
              .filter(Boolean)
              .join(' / ');
            const bottleneckHint = [
              cpuBottleneck.subtitle ? `CPU(${cpuBottleneck.subtitle})` : null,
              memBottleneck.subtitle ? `内存(${memBottleneck.subtitle})` : null,
              diskBottleneck.subtitle ? `磁盘(${diskBottleneck.subtitle})` : null,
            ]
              .filter(Boolean)
              .join('；');
            return {
              prompt: buildWidgetAiPrompt({
                title: '集群资源水位',
                currentValueText: summary || '--',
                bottleneckHint: bottleneckHint || null,
                timeWindow,
                namespace: namespaceFilter,
                scope: 'cluster',
                nodes: telemetry.nodes,
                selectedNodeName: nodeFilter,
                promql: 'CPU / Memory / RootFS 多节点水位聚合（木桶原则）',
              }),
            };
          },
        },
      ],
      [
        'builtin:node_comparison',
        {
          title: '节点水位对比',
          getPrompt: () => {
            const abnormalNodes = sortedNodes.filter((n) => !n.ready || n.pressures.length > 0);
            const top = sortedNodes[0];
            const summary =
              sortedNodes.length > 0
                ? `共 ${sortedNodes.length} 台节点（异常 ${abnormalNodes.length} 台）；压力最高：${top.nodeName} (CPU ${top.cpuPercent?.toFixed(1) ?? '--'}% / 内存 ${top.memoryPercent?.toFixed(1) ?? '--'}% / 磁盘 ${top.diskPercent?.toFixed(1) ?? '--'}%)`
                : '暂无节点数据';
            return {
              prompt: buildWidgetAiPrompt({
                title: '节点水位对比',
                currentValueText: summary,
                severity: abnormalNodes.length > 0 ? 'crit' : 'ok',
                timeWindow,
                namespace: namespaceFilter,
                scope: 'cluster',
                nodes: telemetry.nodes,
                selectedNodeName: nodeFilter,
                promql: 'kube_node_info + node_exporter + kube_node_status_condition',
              }),
            };
          },
        },
      ],
      [
        'builtin:workloads',
        {
          title: '工作负载健康分布',
          getPrompt: () => ({
            prompt: buildWidgetAiPrompt({
              title: '工作负载健康分布',
              currentValueText: `Running ${telemetry.podPhases.Running} / Succeeded ${telemetry.podPhases.Succeeded} / 异常 ${telemetry.podsAbnormal ?? 0}`,
              severity: (telemetry.podsAbnormal ?? 0) > 0 ? 'warn' : 'ok',
              timeWindow,
              namespace: namespaceFilter,
              nodes: telemetry.nodes,
              selectedNodeName: nodeFilter,
              promql: 'sum by (phase) (kube_pod_status_phase)',
            }),
          }),
        },
      ],
      [
        'builtin:namespaces',
        {
          title: '命名空间负载分布',
          getPrompt: () => ({
            prompt: buildWidgetAiPrompt({
              title: '命名空间负载分布',
              currentValueText: `${telemetry.namespacePods.length} 个活跃命名空间 · 业务告警 ${businessFiringCount} · 待审批 ${pendingCount}`,
              timeWindow,
              namespace: namespaceFilter,
              nodes: telemetry.nodes,
              selectedNodeName: nodeFilter,
              promql: 'count by (namespace) (kube_pod_info)',
            }),
          }),
        },
      ],
      [
        'builtin:cpu_mem_trend',
        {
          title: `CPU 与内存趋势 (${formatWindowLabel(timeWindow)})`,
          getPrompt: () => ({
            prompt: buildWidgetAiPrompt({
              title: `CPU 与内存趋势 (${formatWindowLabel(timeWindow)})`,
              currentValueText: `CPU ${(cpuBottleneck.primaryValue ?? telemetry.cpuPercent)?.toFixed(1) ?? '--'}% · 内存 ${(memBottleneck.primaryValue ?? telemetry.memoryPercent)?.toFixed(1) ?? '--'}%`,
              timeWindow,
              namespace: namespaceFilter,
              scope: 'cluster',
              nodes: telemetry.nodes,
              selectedNodeName: nodeFilter,
              promql: '100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)',
            }),
          }),
        },
      ],
      [
        'builtin:network_trend',
        {
          title: `节点网络吞吐速率 (${formatWindowLabel(timeWindow)})`,
          getPrompt: () => {
            const latestRx = rangeSeries.netRxSeries[rangeSeries.netRxSeries.length - 1]?.value;
            const latestTx = rangeSeries.netTxSeries[rangeSeries.netTxSeries.length - 1]?.value;
            return {
              prompt: buildWidgetAiPrompt({
                title: `节点网络吞吐速率 (${formatWindowLabel(timeWindow)})`,
                currentValueText: `入站 ${latestRx !== undefined ? formatRateFromKB(latestRx) : '--'} · 出站 ${latestTx !== undefined ? formatRateFromKB(latestTx) : '--'}`,
                timeWindow,
                namespace: namespaceFilter,
                scope: 'cluster',
                nodes: telemetry.nodes,
                selectedNodeName: nodeFilter,
                promql:
                  'sum(rate(node_network_receive_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[2m]))',
              }),
            };
          },
        },
      ],
      [
        'builtin:pod_hotspots',
        {
          title: 'Pod 资源消耗热点排行',
          getPrompt: () => {
            const topSummary = [
              ...scopedTopCpuPods
                .slice(0, 2)
                .map((p) => `CPU ${p.namespace}/${p.pod}: ${formatMillicores(p.value)}`),
              ...scopedTopMemPods
                .slice(0, 2)
                .map((p) => `MEM ${p.namespace}/${p.pod}: ${formatMiB(p.value)}`),
            ];
            return {
              prompt: buildWidgetAiPrompt({
                title: 'Pod 资源消耗热点排行',
                currentValueText: topSummary[0] || 'Top 5 资源消耗 Pod',
                topSummary,
                timeWindow,
                namespace: namespaceFilter,
                nodes: telemetry.nodes,
                selectedNodeName: nodeFilter,
                promql:
                  'topk(5, sum by (namespace,pod,node) (rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m])))',
              }),
            };
          },
        },
      ],
      [
        'builtin:alerts',
        {
          title: '实时告警与排障记录',
          getPrompt: () => ({
            prompt: buildWidgetAiPrompt({
              title: '实时告警与排障记录',
              currentValueText: `${businessFiringCount} 条业务告警触发`,
              severity: businessFiringCount > 0 ? 'crit' : 'ok',
              timeWindow,
              namespace: namespaceFilter,
              nodes: telemetry.nodes,
              selectedNodeName: nodeFilter,
              promql: 'ALERTS{alertstate="firing"}',
            }),
            agentName: 'auto-ops-agent',
          }),
        },
      ],
    ];

    for (const [wid, entry] of builtinMap) {
      registerProbeTarget(wid, entry);
    }
    return () => {
      for (const [wid] of builtinMap) {
        registerProbeTarget(wid, null);
      }
    };
  }, [
    businessFiringCount,
    cpuBottleneck,
    diskBottleneck,
    memBottleneck,
    namespaceFilter,
    nodeFilter,
    pendingCount,
    rangeSeries.netRxSeries,
    rangeSeries.netTxSeries,
    registerProbeTarget,
    scopedTopCpuPods,
    scopedTopMemPods,
    sortedNodes,
    telemetry.cpuPercent,
    telemetry.diskPercent,
    telemetry.memoryPercent,
    telemetry.namespacePods.length,
    telemetry.nodes,
    telemetry.podPhases.Running,
    telemetry.podPhases.Succeeded,
    telemetry.podsAbnormal,
    timeWindow,
  ]);

  const hoveredProbeTitle = useMemo(() => {
    if (!probeHoveredId) return null;
    const builtin = BUILTIN_WIDGET_CATALOG.find((w) => w.id === probeHoveredId);
    if (builtin) return builtin.title;
    const metric = findMetricWidgetDef(probeHoveredId, dashConfig.customWidgets);
    return metric?.title ?? null;
  }, [dashConfig.customWidgets, probeHoveredId]);

  const renderBuiltinWidget = (id: BuiltinWidgetId) => {
    const meta = BUILTIN_WIDGET_CATALOG.find((w) => w.id === id);
    const title = meta?.title || id;
    const probeProps =
      id === 'builtin:agents'
        ? {}
        : {
            probeTargetId: id,
            probeMode,
            probeHovered: probeHoveredId === id,
            onProbePick: handleTriggerProbeTarget,
          };

    if (id === 'builtin:node_comparison') {
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <NodeComparisonCard
              nodes={telemetry.nodes}
              selectedNodeName={nodeFilter}
              loading={isLoadingTelemetry}
              onSelectNode={onChangeNodeFilter}
            />
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:gauges') {
      const activeNode = selectedNodeObj;
      const isMultiNodeAll = nodeFilter === 'ALL' && telemetry.nodes.length >= 2;
      const cpuPct = activeNode
        ? activeNode.cpuPercent
        : isMultiNodeAll
          ? cpuBottleneck.primaryValue
          : telemetry.cpuPercent;
      const memPct = activeNode
        ? activeNode.memoryPercent
        : isMultiNodeAll
          ? memBottleneck.primaryValue
          : telemetry.memoryPercent;
      const diskPct = activeNode
        ? activeNode.diskPercent
        : isMultiNodeAll
          ? diskBottleneck.primaryValue
          : telemetry.diskPercent;

      const cpuUsage = activeNode
        ? formatCpuPair(activeNode.cpuCoresUsed, activeNode.cpuCoresTotal)
        : isMultiNodeAll && cpuBottleneck.bottleneckNodeName
          ? `峰值 ${cpuBottleneck.bottleneckNodeName}`
          : formatCpuPair(telemetry.cpuCoresUsed, telemetry.cpuCoresTotal);
      const memUsage = activeNode
        ? formatGiBPair(activeNode.memoryUsedBytes, activeNode.memoryTotalBytes)
        : isMultiNodeAll && memBottleneck.bottleneckNodeName
          ? `峰值 ${memBottleneck.bottleneckNodeName}`
          : formatGiBPair(telemetry.memoryUsedBytes, telemetry.memoryTotalBytes);
      const diskUsage = activeNode
        ? formatGiBPair(activeNode.diskUsedBytes, activeNode.diskTotalBytes)
        : isMultiNodeAll && diskBottleneck.bottleneckNodeName
          ? `峰值 ${diskBottleneck.bottleneckNodeName}`
          : formatGiBPair(telemetry.diskUsedBytes, telemetry.diskTotalBytes);

      const nodePromptSuffix = activeNode
        ? `（仅聚焦节点 ${activeNode.nodeName} / ${activeNode.internalIP || '-'}）`
        : '';

      const activeLoad1 =
        activeNode?.load1 !== null && activeNode?.load1 !== undefined
          ? activeNode.load1
          : telemetry.nodeLoad1;
      const totalPodCount =
        telemetry.podPhases.Running +
        telemetry.podPhases.Succeeded +
        telemetry.podPhases.Pending +
        telemetry.podPhases.Failed +
        telemetry.podPhases.Unknown;

      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <div className="flex h-full flex-col justify-between px-4 py-3.5">
              <div className="mb-1 flex shrink-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-[14px] font-semibold text-ink">
                  <Gauge className="h-4 w-4 shrink-0 text-muted" />
                  <span className="truncate">
                    {activeNode ? `节点水位 · ${activeNode.nodeName}` : '集群资源水位'}
                  </span>
                  {isMultiNodeAll && (
                    <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 text-[12px] font-normal text-muted">
                      最高节点
                    </span>
                  )}
                </div>
                {telemetry.promAvailable ? (
                  <button
                    type="button"
                    onClick={() => onOpenHeadlamp('/c/main/nodes')}
                    title="查看全部集群节点明细"
                    className="ks-tap shrink-0 rounded-md bg-chip px-2 py-0.5 text-[12px] tabular-nums text-muted hover:bg-chip-hover hover:text-ink"
                  >
                    {nodesKnown
                      ? `${telemetry.nodesReady}/${telemetry.nodesTotal} 节点 →`
                      : '节点列表 →'}
                  </button>
                ) : (
                  <span className="text-[12px] text-muted">
                    {isLoadingTelemetry ? '同步中...' : 'Prometheus 暂不可达'}
                  </span>
                )}
              </div>

              <div className="grid min-h-0 flex-1 grid-cols-3 items-center gap-2">
                <RadialGauge
                  label="CPU 使用率"
                  percent={cpuPct}
                  usageText={cpuUsage}
                  sublabel={
                    cpuBottleneck.subtitle ||
                    (activeLoad1 !== null ? `Load1 ${activeLoad1.toFixed(2)}` : undefined)
                  }
                  accentVar="var(--ks-chart-1)"
                  onAction={() =>
                    onQuickDiagnose(
                      'my-first-k8s-agent',
                      `请检查当前集群节点的 CPU 负载水位与消耗最高的 Pod，判断是否存在计算瓶颈${nodePromptSuffix}。`,
                      activeNode ? `排查 · ${activeNode.nodeName} CPU 水位` : '排查 · 节点 CPU 水位',
                    )
                  }
                />
                <RadialGauge
                  label="内存占用"
                  percent={memPct}
                  usageText={memUsage}
                  sublabel={memBottleneck.subtitle || undefined}
                  accentVar="var(--ks-chart-2)"
                  onAction={() =>
                    onQuickDiagnose(
                      'my-first-k8s-agent',
                      `请检查当前集群节点内存水位以及各命名空间 Pod 内存占用与 OOMKilled 风险${nodePromptSuffix}。`,
                      activeNode ? `排查 · ${activeNode.nodeName} 内存水位` : '排查 · 节点内存水位',
                    )
                  }
                />
                <RadialGauge
                  label="根分区磁盘"
                  percent={diskPct}
                  usageText={diskUsage}
                  sublabel={diskBottleneck.subtitle || 'mount /'}
                  accentVar="var(--ks-chart-3)"
                  onAction={() =>
                    onQuickDiagnose(
                      'my-first-k8s-agent',
                      `请检查集群节点磁盘空间状态、镜像存储与是否存在 DiskPressure 风险事件${nodePromptSuffix}。`,
                      activeNode ? `排查 · ${activeNode.nodeName} 磁盘健康` : '排查 · 节点磁盘健康',
                    )
                  }
                />
              </div>

              <div className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-line-subtle pt-2 text-[12px] tabular-nums text-muted">
                <span className="truncate">
                  Load1{' '}
                  <strong className="font-semibold text-ink">
                    {activeLoad1 !== null ? activeLoad1.toFixed(2) : '--'}
                  </strong>
                  {activeNode?.internalIP && (
                    <span className="ml-2 text-muted">{activeNode.internalIP}</span>
                  )}
                </span>
                <span className="shrink-0">
                  活跃 Pods{' '}
                  <strong className="font-semibold text-ink">
                    {telemetry.promAvailable ? totalPodCount : '--'}
                  </strong>
                </span>
              </div>
            </div>
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:workloads') {
      const deployAvail =
        telemetry.deploymentsTotal !== null
          ? Math.max(0, telemetry.deploymentsTotal - (telemetry.deploymentsUnavailable ?? 0))
          : null;
      const allPodsTotal =
        telemetry.podPhases.Running +
        telemetry.podPhases.Succeeded +
        telemetry.podPhases.Pending +
        telemetry.podPhases.Failed +
        telemetry.podPhases.Unknown;
      const abnormalPods = telemetry.podsAbnormal ?? 0;
      const healthRate =
        allPodsTotal > 0
          ? Math.max(0, Math.round(((allPodsTotal - abnormalPods) / allPodsTotal) * 100))
          : null;

      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <div className="flex h-full flex-col justify-between px-4 py-3.5">
              <div className="mb-1 flex shrink-0 items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                  <Activity className="h-4 w-4 text-muted" />
                  <span>工作负载健康分布</span>
                </div>
                {telemetry.namespacesCount !== null && (
                  <button
                    type="button"
                    onClick={() => onOpenHeadlamp('/c/main/namespaces')}
                    className="ks-tap rounded-md bg-chip px-2 py-0.5 text-[12px] tabular-nums text-muted hover:bg-chip-hover hover:text-ink"
                  >
                    {telemetry.namespacesCount} 命名空间 →
                  </button>
                )}
              </div>

              <div className="my-auto py-1">
                <PodDonutChart
                  phases={telemetry.podPhases}
                  abnormalCount={telemetry.podsAbnormal}
                  available={telemetry.promAvailable && telemetry.podsRunning !== null}
                  onOpenPodsView={(filter) => {
                    if (filter === 'running') onOpenHeadlamp('/c/main/pods?status=running');
                    else if (filter === 'succeeded') onOpenHeadlamp('/c/main/pods?status=succeeded');
                    else if (filter === 'abnormal') onOpenHeadlamp('/c/main/pods?status=abnormal');
                    else onOpenHeadlamp('/c/main/pods');
                  }}
                />
              </div>

              <div className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-line-subtle pt-2 text-[12px] tabular-nums">
                <button
                  type="button"
                  onClick={() => onOpenHeadlamp('/c/main/deployments')}
                  className="ks-tap text-muted transition-colors hover:text-ink"
                >
                  Deployments{' '}
                  <strong className="font-semibold text-ink">
                    {deployAvail !== null && telemetry.deploymentsTotal !== null
                      ? `${deployAvail}/${telemetry.deploymentsTotal}`
                      : '--'}
                  </strong>{' '}
                  可用
                </button>
                <span
                  className={
                    abnormalPods > 0
                      ? 'font-medium text-err-ink'
                      : 'font-medium text-ok-ink'
                  }
                >
                  {healthRate !== null ? `健康率 ${healthRate}%` : '--'}
                </span>
              </div>
            </div>
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:namespaces') {
      const totalNsPods = telemetry.namespacePods.reduce((acc, item) => acc + item.count, 0);
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <div className="flex h-full flex-col justify-between px-4 py-3.5">
              <div className="min-h-0 flex-1 overflow-hidden">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                    <Layers className="h-4 w-4 text-muted" />
                    <span>命名空间负载分布</span>
                  </div>
                  <span className="text-[12px] tabular-nums text-muted">Top 5</span>
                </div>

                {telemetry.namespacePods.length === 0 ? (
                  <div className="py-6 text-center text-[12px] text-muted">
                    {isLoadingTelemetry ? '加载分布中...' : '暂无命名空间数据'}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {telemetry.namespacePods.slice(0, 5).map((ns) => {
                      const w = Math.max(6, (ns.count / maxNsCount) * 100);
                      const share =
                        totalNsPods > 0 ? Math.round((ns.count / totalNsPods) * 100) : 0;
                      return (
                        <button
                          key={ns.namespace}
                          type="button"
                          onClick={() =>
                            onOpenHeadlamp(
                              `/c/main/pods?namespaces=${encodeURIComponent(ns.namespace)}`,
                            )
                          }
                          title={`查看 ${ns.namespace} 命名空间 Pod（${ns.count} 个，占 ${share}%）`}
                          className="ks-tap group block w-full rounded-lg px-2 py-1 text-left transition-colors hover:bg-chip"
                        >
                          <div className="flex items-center justify-between gap-2 text-[12.5px]">
                            <span className="truncate font-medium text-ink-2 transition-colors group-hover:text-ink">
                              {ns.namespace}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                              <span className="font-semibold text-ink">{ns.count}</span>
                              <span className="w-8 text-right text-[12px] text-muted">
                                {share}%
                              </span>
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)]">
                            <div
                              className="h-full rounded-full bg-chart-1/85 group-hover:bg-chart-1"
                              style={{
                                width: `${w}%`,
                                transition: 'width 460ms cubic-bezier(0.22, 1, 0.36, 1)',
                              }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-line-subtle pt-2 text-[12px] tabular-nums">
                <span className="text-muted">
                  共{' '}
                  <strong className="font-semibold text-ink">
                    {telemetry.namespacesCount ?? telemetry.namespacePods.length}
                  </strong>{' '}
                  个命名空间
                </span>
                <button
                  type="button"
                  onClick={() => onOpenHeadlamp('/c/main/namespaces')}
                  className="ks-tap text-muted transition-colors hover:text-ink"
                >
                  查看全部 →
                </button>
              </div>
            </div>
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:cpu_mem_trend') {
      const trendSub =
        nodeFilter !== 'ALL'
          ? `节点 ${nodeFilter} · 悬停看数值`
          : telemetry.nodes.length >= 2
            ? '集群聚合（虚线为最高节点峰值）· 点图例开关'
            : '悬停看数值 · 点图例开关';
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <InteractiveTrendChart
              embedded
              title={`CPU 与内存趋势 (${formatWindowLabel(timeWindow)})`}
              subtitle={trendSub}
              refreshing={refreshing}
              formatValue={(v) => `${v.toFixed(1)}%`}
              peakOverlayA={nodeFilter === 'ALL' ? rangeSeries.cpuPeakSeries : undefined}
              peakOverlayB={nodeFilter === 'ALL' ? rangeSeries.memPeakSeries : undefined}
              seriesA={{
                label: 'CPU',
                colorVar: 'var(--ks-chart-1)',
                points: rangeSeries.cpuSeries,
                unit: '%',
              }}
              seriesB={{
                label: '内存',
                colorVar: 'var(--ks-chart-2)',
                points: rangeSeries.memSeries,
                unit: '%',
              }}
            />
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:network_trend') {
      const netSub =
        nodeFilter !== 'ALL'
          ? `节点 ${nodeFilter} 网卡流量 · 点图例开关`
          : telemetry.nodes.length >= 2
            ? `集群 ${telemetry.nodes.length} 节点汇总流量 · 点图例开关`
            : '网卡实时流量 · 点图例开关';
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <InteractiveTrendChart
              embedded
              title={`节点网络吞吐速率 (${formatWindowLabel(timeWindow)})`}
              subtitle={netSub}
              refreshing={refreshing}
              formatValue={formatRateFromKB}
              seriesA={{
                label: '入站',
                colorVar: 'var(--ks-ok)',
                points: rangeSeries.netRxSeries,
                unit: 'KB/s',
              }}
              seriesB={{
                label: '出站',
                colorVar: 'var(--ks-chart-3)',
                points: rangeSeries.netTxSeries,
                unit: 'KB/s',
              }}
            />
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:pod_hotspots') {
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <div className="flex h-full flex-col overflow-hidden p-4">
              <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Flame className="h-3.5 w-3.5 text-warn" />
                  <h2 className="text-[13px] font-semibold text-ink">Pod 资源消耗热点排行</h2>
                </div>
                <span className="text-[10.5px] text-muted">点击查详情 · 悬停可 AI 诊断</span>
              </div>

              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto pr-0.5 md:grid-cols-2">
                <PodHotspotBars
                  title="CPU 使用排行 (毫核)"
                  items={scopedTopCpuPods}
                  barColorVar="var(--ks-chart-1)"
                  formatValue={formatMillicores}
                  onInspectPod={handleInspectPod}
                  onLocateInHeadlamp={(ns, pod) =>
                    onOpenHeadlamp(`/c/main/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}`)
                  }
                />
                <PodHotspotBars
                  title="内存工作集排行"
                  items={scopedTopMemPods}
                  barColorVar="var(--ks-chart-2)"
                  formatValue={formatMiB}
                  onInspectPod={handleInspectPod}
                  onLocateInHeadlamp={(ns, pod) =>
                    onOpenHeadlamp(`/c/main/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}`)
                  }
                />
              </div>
            </div>
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    if (id === 'builtin:alerts') {
      return (
        <WidgetErrorBoundary title={title}>
          <DashboardCardFrame
            title={title}
            editMode={editMode}
            onRemove={() => handleRemoveWidget(id)}
            {...probeProps}
          >
            <div className="flex h-full flex-col overflow-hidden px-4 py-3.5">
              <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[12.5px]">
                  <button
                    type="button"
                    onClick={() => setFeedTab('alerts')}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                      feedTab === 'alerts'
                        ? 'bg-surface text-ink shadow-2xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Bell className="h-3.5 w-3.5" />
                    <span>实时告警</span>
                    {businessFiringCount > 0 && (
                      <span className="rounded-full bg-err-soft px-1.5 text-[12px] font-semibold tabular-nums text-err-ink">
                        {businessFiringCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeedTab('history')}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                      feedTab === 'history'
                        ? 'bg-surface text-ink shadow-2xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" />
                    <span>排障记录</span>
                  </button>
                </div>

                {feedTab === 'alerts' &&
                telemetry.promAvailable &&
                (hiddenNoiseCount > 0 || showSystemNoise) ? (
                  <button
                    type="button"
                    onClick={() => setShowSystemNoise((v) => !v)}
                    className="ks-tap rounded-md border border-line-subtle bg-well px-2.5 py-1 text-[12px] font-medium tabular-nums text-muted hover:border-line-strong hover:text-ink"
                  >
                    {showSystemNoise ? '隐藏噪音' : `系统噪音 (${hiddenNoiseCount})`}
                  </button>
                ) : null}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
                {feedTab === 'alerts' ? (
                  !telemetry.promAvailable ? (
                    <div className="flex items-center gap-2.5 rounded-lg border border-line-subtle bg-well px-3.5 py-4 text-[13px] text-muted">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
                      <span>
                        {isLoadingTelemetry
                          ? '正在连接 Prometheus 拉取告警...'
                          : 'Prometheus 告警接口暂不可达。'}
                      </span>
                    </div>
                  ) : visiblePromAlerts.length === 0 ? (
                    <div className="flex items-center gap-2.5 rounded-lg border border-line-subtle bg-well px-3.5 py-4 text-[13px] text-ink-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                      <span>
                        当前无异常业务告警触发
                        {hiddenNoiseCount > 0 && (
                          <span className="ml-1 text-muted">
                            （已折叠 {hiddenNoiseCount} 条探针项）
                          </span>
                        )}
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {visiblePromAlerts.slice(0, 8).map((alert, idx) => {
                        const name = alert.labels?.alertname || 'Alert';
                        const severity = alert.labels?.severity || 'warning';
                        const isNoise = SYSTEM_NOISE_ALERTS.has(name);
                        const isCrit = severity === 'critical' && !isNoise;
                        return (
                          <div
                            key={`${name}-${alert.labels?.pod || idx}`}
                            className="flex items-center justify-between gap-3 rounded-lg border border-line-subtle bg-well/60 px-3 py-2.5 transition-colors hover:border-line"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[12px] font-medium uppercase leading-none ${
                                    isNoise
                                      ? 'bg-chip text-muted'
                                      : isCrit
                                        ? 'bg-err-soft text-err-ink'
                                        : 'bg-warn-soft text-warn-ink'
                                  }`}
                                >
                                  {isNoise ? '探针' : severity}
                                </span>
                                <span className="truncate text-[13px] font-semibold text-ink">
                                  {name}
                                </span>
                              </div>
                              <p className="mt-1 line-clamp-1 text-[12px] text-muted">
                                {alert.annotations?.summary ||
                                  alert.annotations?.description ||
                                  '触发告警规则'}
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleDiagnosePromAlert(alert)}
                              className="ks-tap shrink-0 rounded-md border border-line bg-surface px-2.5 py-1 text-[12px] font-medium text-ink hover:border-line-strong"
                            >
                              AI 诊断
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : mergedAlertHistory.length > 0 ? (
                  <div className="space-y-2">
                    {mergedAlertHistory.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2.5 rounded-lg border border-line-subtle bg-well/60 px-3 py-2.5 transition-colors hover:border-line"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-ink">
                              {item.title}
                            </span>
                            {item.isPending && (
                              <span className="rounded bg-warn-soft px-1.5 py-px text-[12px] text-warn-ink">
                                待审批
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-muted">{item.subtitle}</p>
                        </div>
                        {item.linkedSession && (
                          <button
                            type="button"
                            onClick={() => onOpenSession(item.linkedSession!)}
                            className="ks-tap shrink-0 rounded-md border border-line bg-surface px-2.5 py-1 text-[12px] font-medium text-ink hover:border-line-strong"
                          >
                            {item.isPending ? '去审批' : '查看'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-line-subtle bg-well px-3.5 py-4 text-[13px] text-muted">
                    暂无自动派发记录。
                  </div>
                )}
              </div>
            </div>
          </DashboardCardFrame>
        </WidgetErrorBoundary>
      );
    }

    // builtin:agents (excluded from AI probe drop targets)
    return (
      <WidgetErrorBoundary title={title}>
        <DashboardCardFrame
          title={title}
          editMode={editMode}
          onRemove={() => handleRemoveWidget(id)}
        >
          <div className="flex h-full flex-col justify-between overflow-y-auto px-4 py-3.5">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-muted" />
                  <h2 className="text-[14px] font-semibold text-ink">智能体与一键巡检</h2>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-md bg-ok-soft px-2 py-0.5 text-[12px] font-medium tabular-nums text-ok-ink">
                  <span className="h-1.5 w-1.5 rounded-full bg-ok" />
                  {agents.length} 在线
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {agents.map((ag) => {
                  const { name } = extractAgentRef(ag);
                  const prof = getAgentProfile(name);
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => onOpenAgentChat(ag)}
                      title={prof.shortDesc}
                      className="ks-card-interactive flex flex-col justify-between rounded-lg p-3 text-left"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="rounded bg-chip px-1.5 py-0.5 text-[12px] font-medium text-ink-2">
                          {prof.roleTag}
                        </span>
                        <span
                          className={`h-2 w-2 rounded-full ${
                            ag.deploymentReady ? 'bg-ok' : 'bg-warn'
                          }`}
                        />
                      </div>
                      <div className="mt-2 truncate text-[13.5px] font-semibold text-ink">
                        {prof.displayName}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-muted">
                        {prof.shortDesc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-3 border-t border-line-subtle pt-3">
              <div className="mb-2 flex items-center justify-between text-[12px] text-muted">
                <span>快捷巡检指令</span>
                <span>点击直达排障</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {QUICK_DIAGNOSTICS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.subtitle}
                    onClick={() =>
                      onQuickDiagnose(preset.agentName, preset.prompt, preset.title)
                    }
                    className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-well px-2.5 py-1 text-[12.5px] font-medium text-ink-2 hover:border-line-strong hover:bg-surface hover:text-ink"
                  >
                    <Zap className="h-3.5 w-3.5 shrink-0 text-warn" />
                    <span>{preset.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </DashboardCardFrame>
      </WidgetErrorBoundary>
    );
  };

  return (
    <div className="flex-1">
      <div className="w-full space-y-3.5 px-4 py-4 sm:px-5 xl:px-6">
        {/* Unified Single-Row Top Control Bar (Full-Width) */}
        <div className="relative flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-line-subtle bg-surface px-3.5 py-2 shadow-2xs">
          {refreshing && (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden rounded-t-xl bg-transparent">
              <div className="ks-refresh-bar h-full w-1/3 bg-gradient-to-r from-transparent via-chart-1 to-transparent" />
            </div>
          )}

          {/* Left: View Switcher + Prominent "+ 新建" + Inline Cluster Status */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="仪表盘视图切换"
              className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-line-subtle bg-well p-0.5 text-[13px]"
            >
              {dashConfig.views.map((view) => {
                const active = view.id === activeView.id;
                return (
                  <button
                    key={view.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleSelectView(view.id)}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                      active
                        ? 'bg-surface text-ink shadow-2xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <LayoutGrid className={`h-3.5 w-3.5 ${active ? 'text-chart-1' : 'text-muted'}`} />
                    <span>{view.name}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setSaveAsMode('clone');
                setSaveAsName(`${activeView.name} (副本)`);
                setSaveAsOpen(true);
              }}
              title="基于当前视图另存为或新建自定义仪表盘"
              className="ks-tap inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-well px-2.5 text-[12.5px] font-medium text-ink hover:border-line-strong hover:bg-surface"
            >
              <Plus className="h-3.5 w-3.5 text-chart-1" />
              <span>新建</span>
            </button>

            <span className="hidden h-4 w-px bg-line-subtle lg:inline-block" />

            {/* Inline Cluster Health Telemetry */}
            <div className="hidden items-center gap-2 text-[12px] lg:flex">
              <span className="relative flex h-2 w-2 shrink-0" title={nodesHealthy ? '集群节点就绪' : '节点状态待关注'}>
                {telemetry.promAvailable && nodesHealthy && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    !telemetry.promAvailable
                      ? 'bg-warn'
                      : nodesHealthy
                        ? 'bg-ok'
                        : 'bg-err'
                  }`}
                />
              </span>

              <button
                type="button"
                onClick={() => onOpenHeadlamp('/c/main/nodes')}
                title="查看集群节点详情"
                className="ks-tap rounded-md px-1.5 py-0.5 tabular-nums text-ink-2 transition-colors hover:bg-chip hover:text-ink"
              >
                <strong className="font-semibold text-ink">
                  {nodesKnown ? `${telemetry.nodesReady}/${telemetry.nodesTotal}` : '--'}
                </strong>{' '}
                Ready
              </button>

              {telemetry.nodeLoad1 !== null && (
                <span className="hidden rounded bg-chip px-1.5 py-0.5 tabular-nums text-ink-2 xl:inline">
                  Load {telemetry.nodeLoad1.toFixed(2)}
                </span>
              )}

              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                title="点击立即刷新 Prometheus 实时遥测与所有指标卡"
                className="ks-tap inline-flex items-center gap-1.5 rounded-md border border-line-subtle bg-well/80 px-2 py-0.5 tabular-nums text-muted transition-colors hover:border-line-strong hover:bg-surface hover:text-ink disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshing ? 'animate-spin text-chart-1' : ''}`}
                />
                <span>
                  {refreshing ? '同步中...' : formatSyncAge(telemetry.fetchedAt, nowTick)}
                </span>
              </button>
            </div>
          </div>

          {/* Right: Node Filter + Namespace Filter + Time Window + Edit Controls + Overflow Menu */}
          <div className="flex flex-wrap items-center gap-2">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={onGoToApprovals}
                className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-warn-line bg-warn-soft px-2.5 text-[12px] font-medium text-warn-ink"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span className="tabular-nums">{pendingCount} 待审批</span>
              </button>
            )}

            {/* Global Cluster Switcher + Onboard Trigger */}
            {clusters.length > 1 && onChangeCluster && (
              <select
                aria-label="切换监控集群"
                value={clusterId}
                onChange={(e) => onChangeCluster(e.target.value)}
                className="h-8 rounded-lg border border-chart-1/50 bg-info-soft px-2.5 font-mono text-[12px] font-medium text-info-ink transition-colors hover:border-chart-1 focus:border-chart-1 focus:outline-none"
              >
                {clusters.map((c) => (
                  <option key={c.id} value={c.id} className="bg-surface text-ink">
                    集群: {c.label}
                  </option>
                ))}
              </select>
            )}
            {onOpenClusterOnboarding && (
              <button
                type="button"
                onClick={() => onOpenClusterOnboarding('add')}
                title="接入新的 Kubernetes 集群或管理已有集群"
                className="ks-tap inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-well px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:bg-surface hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5 text-chart-1" />
                <span className="hidden xl:inline">接入集群</span>
              </button>
            )}

            {onOpenCommandCenter && (
              <button
                type="button"
                onClick={onOpenCommandCenter}
                title="打开全屏监控指挥中心大屏"
                className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-info-line bg-info-soft px-2.5 text-[12px] font-medium text-info-ink transition-opacity hover:opacity-90"
              >
                <Radio className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden xl:inline">指挥大屏</span>
              </button>
            )}

            {/* Global Searchable Node Filter */}
            <div ref={nodeMenuRef} className="relative">
              <button
                type="button"
                aria-label="仪表盘节点筛选"
                aria-expanded={nodeMenuOpen}
                onClick={() => {
                  setNodeMenuOpen((v) => !v);
                  setNodeSearch('');
                }}
                className={`ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition-colors ${
                  nodeFilter !== 'ALL'
                    ? 'border-chart-1/60 bg-info-soft text-info-ink'
                    : 'border-line bg-well text-ink hover:border-line-strong hover:bg-surface'
                }`}
              >
                <Server className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="max-w-[140px] truncate tabular-nums">
                  {nodeFilter === 'ALL'
                    ? `全部节点 (${telemetry.nodesTotal ?? telemetry.nodes.length})`
                    : nodeFilter}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </button>

              {nodeMenuOpen && (
                <div className="ks-modal-panel absolute right-0 top-9 z-40 w-[260px] overflow-hidden rounded-xl border border-line bg-elevated shadow-lg">
                  {sortedNodes.length > 5 && (
                    <div className="border-b border-line-subtle p-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                        <input
                          type="text"
                          value={nodeSearch}
                          onChange={(e) => setNodeSearch(e.target.value)}
                          placeholder="搜索节点名或 IP…"
                          className="h-7 w-full rounded-md border border-line bg-well pl-7 pr-2 text-[12px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  <div className="max-h-[240px] overflow-y-auto p-1">
                    <button
                      type="button"
                      onClick={() => {
                        onChangeNodeFilter('ALL');
                        setNodeMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                        nodeFilter === 'ALL'
                          ? 'bg-chip-active font-semibold text-ink'
                          : 'text-ink-2 hover:bg-chip'
                      }`}
                    >
                      <span>全部节点（集群视角）</span>
                      <span className="tabular-nums text-muted">
                        {telemetry.nodesTotal ?? sortedNodes.length}
                      </span>
                    </button>

                    {sortedNodes
                      .filter((n) => {
                        const q = nodeSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          n.nodeName.toLowerCase().includes(q) ||
                          n.internalIP.toLowerCase().includes(q)
                        );
                      })
                      .map((n) => {
                        const active = nodeFilter === n.nodeName;
                        return (
                          <button
                            key={n.nodeName}
                            type="button"
                            onClick={() => {
                              onChangeNodeFilter(n.nodeName);
                              setNodeMenuOpen(false);
                            }}
                            className={`mt-0.5 flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                              active
                                ? 'bg-info-soft font-semibold text-info-ink'
                                : 'text-ink-2 hover:bg-chip'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  !n.ready || n.pressures.length > 0 ? 'bg-err' : 'bg-ok'
                                }`}
                              />
                              <span className="truncate text-[12px]">{n.nodeName}</span>
                            </div>
                            <span className="shrink-0 text-[12px] tabular-nums text-muted">
                              {n.internalIP || '-'}
                            </span>
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>

            <select
              aria-label="仪表盘命名空间筛选"
              value={namespaceFilter}
              onChange={(e) => setNamespaceFilter(e.target.value)}
              className="h-8 rounded-lg border border-line bg-well px-2.5 text-[12px] text-ink focus:border-line-strong focus:bg-surface focus:outline-none"
            >
              <option value="ALL">全部命名空间</option>
              {availableNamespaces.map((ns) => (
                <option key={ns} value={ns}>
                  {ns}
                </option>
              ))}
            </select>

            {/* Time Window Selector */}
            <div
              role="group"
              aria-label="趋势时间范围"
              className="inline-flex h-8 items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[12px] tabular-nums"
            >
              {timeOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeTimeWindow(opt.value)}
                  className={`ks-tap rounded-md px-2.5 py-1 font-medium ${
                    timeWindow === opt.value
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <input
              ref={importFileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleImportJsonFile}
            />

            {editMode && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditingCustomWidget(null);
                    setLibraryOpen(true);
                  }}
                  className="ks-tap inline-flex h-8 items-center gap-1 rounded-lg border border-info-line bg-info-soft px-2.5 text-[12px] font-medium text-info-ink hover:opacity-90"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>添加卡片</span>
                </button>

                <button
                  type="button"
                  onClick={() => enterEditMode(false)}
                  className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-ok-line bg-ok-soft px-2.5 text-[12px] font-medium text-ok-ink hover:opacity-90"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>完成编辑</span>
                </button>
              </>
            )}

            {/* Overflow "⋯" Menu for Low-Frequency Dashboard Actions */}
            <div ref={moreMenuRef} className="relative">
              <button
                type="button"
                aria-label="仪表盘更多操作"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
                title="自定义布局、导出/导入与恢复默认"
                className={`ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                  moreMenuOpen
                    ? 'border-line-strong bg-surface text-ink'
                    : 'border-line-subtle bg-well text-muted hover:border-line-strong hover:bg-surface hover:text-ink'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {moreMenuOpen && (
                <div
                  role="menu"
                  aria-label="仪表盘更多操作菜单"
                  className="ks-modal-panel absolute right-0 top-9 z-40 w-[196px] overflow-hidden rounded-xl border border-line bg-elevated p-1 text-[12.5px] shadow-lg"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      enterEditMode(!editMode);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-chip hover:text-ink"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-muted" />
                    <span>{editMode ? '退出编辑模式' : '自定义布局'}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleResetActiveView();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-chip hover:text-ink"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-muted" />
                    <span>恢复默认布局</span>
                  </button>

                  <div className="my-1 border-t border-line-subtle" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleExportJson();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-chip hover:text-ink"
                  >
                    <Download className="h-3.5 w-3.5 text-muted" />
                    <span>导出配置 (JSON)</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      importFileRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-ink-2 transition-colors hover:bg-chip hover:text-ink"
                  >
                    <Upload className="h-3.5 w-3.5 text-muted" />
                    <span>导入配置 (JSON)</span>
                  </button>

                  {!activeView.builtin && (
                    <>
                      <div className="my-1 border-t border-line-subtle" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          handleDeleteActiveView();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-err-ink transition-colors hover:bg-err-soft"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>删除当前视图</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Inline Save-As / New View Bar */}
        {saveAsOpen && (
          <div className="animate-fade-in flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-info-line bg-info-soft/50 px-3.5 py-2.5 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-ink">新建视图：</span>
              <div className="inline-flex rounded-lg border border-line-subtle bg-surface p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setSaveAsMode('clone');
                    setSaveAsName(`${activeView.name} (副本)`);
                  }}
                  className={`rounded-md px-2 py-0.5 ${
                    saveAsMode === 'clone' ? 'bg-chip-active font-medium text-ink' : 'text-muted'
                  }`}
                >
                  基于当前另存为
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSaveAsMode('blank');
                    setSaveAsName('我的专属排障视图');
                  }}
                  className={`rounded-md px-2 py-0.5 ${
                    saveAsMode === 'blank' ? 'bg-chip-active font-medium text-ink' : 'text-muted'
                  }`}
                >
                  新建空白视图
                </button>
              </div>
              <input
                type="text"
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateCustomView();
                  if (e.key === 'Escape') setSaveAsOpen(false);
                }}
                placeholder="输入视图名称"
                className="h-7 w-[190px] rounded-lg border border-line bg-surface px-2.5 text-[12px] text-ink focus:border-line-strong focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCreateCustomView}
                disabled={!saveAsName.trim()}
                className="ks-tap rounded-lg bg-cta px-3 py-1 text-[11.5px] font-semibold text-cta-fg hover:bg-cta-hover disabled:opacity-45"
              >
                创建
              </button>
              <button
                type="button"
                onClick={() => setSaveAsOpen(false)}
                className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-chip hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Edit Mode Hint Banner / Status Notice */}
        {(editMode || statusNotice) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            {editMode ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-line-subtle bg-well px-3 py-1 text-muted">
                <Lock className="h-3 w-3 text-chart-1" />
                <span>
                  编辑模式已开启：按住卡片顶部把手拖拽排序，拖动右下角缩放尺寸，改动自动保存至本地浏览器。
                </span>
              </div>
            ) : (
              <div />
            )}

            {statusNotice && (
              <div
                className={`animate-fade-in inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 font-medium ${
                  statusNotice.tone === 'err'
                    ? 'border-err-line bg-err-soft text-err-ink'
                    : 'border-ok-line bg-ok-soft text-ok-ink'
                }`}
              >
                {statusNotice.tone === 'err' ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>{statusNotice.text}</span>
              </div>
            )}
          </div>
        )}

        {/* React Grid Layout Canvas */}
        <div
          ref={gridContainerRef}
          className={`ks-rgl-grid w-full ${editMode ? 'ks-rgl-editing' : ''}`}
        >
          {activeView.layout.length === 0 ? (
            <div className="ks-card flex flex-col items-center justify-center gap-3 rounded-xl py-20 text-center">
              <LayoutGrid className="h-7 w-7 text-muted opacity-60" />
              <div className="text-[13px] font-medium text-ink">
                当前视图「{activeView.name}」暂无卡片
              </div>
              <p className="text-[12px] text-muted">
                点击下方按钮从内置卡、生产预设指标或自由 PromQL 中拼装你的专属监控视图
              </p>
              <button
                type="button"
                onClick={() => {
                  enterEditMode(true);
                  setEditingCustomWidget(null);
                  setLibraryOpen(true);
                }}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-1.5 text-[12px] font-semibold text-cta-fg hover:bg-cta-hover"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加卡片</span>
              </button>
            </div>
          ) : (
            gridMounted && (
              <ResponsiveGridLayout
                key={activeView.id}
                width={gridWidth}
                breakpoints={{ lg: 1024, md: 768, sm: 0 }}
                cols={{ lg: 12, md: 12, sm: 6 }}
                rowHeight={DASHBOARD_GRID_ROW_HEIGHT}
                margin={[14, DASHBOARD_GRID_MARGIN_Y]}
                containerPadding={[0, 0]}
                layouts={{
                  lg: effectiveLgLayout,
                  md: effectiveLgLayout,
                  sm: compactSmLayout,
                }}
                dragConfig={{
                  enabled: editMode,
                  handle: '.ks-grid-drag-handle',
                  threshold: 4,
                }}
                resizeConfig={{
                  enabled: editMode,
                  handles: ['se'],
                }}
                onDragStop={(nextLayout) => handlePersistGridLayout(nextLayout)}
                onResizeStop={(nextLayout) => handlePersistGridLayout(nextLayout)}
              >
                {activeView.layout.map((item) => {
                  const id = item.i;
                  if (id.startsWith('builtin:')) {
                    return (
                      <div key={id} className="h-full w-full">
                        {renderBuiltinWidget(id as BuiltinWidgetId)}
                      </div>
                    );
                  }
                  const metricDef = findMetricWidgetDef(id, dashConfig.customWidgets);
                  if (!metricDef) {
                    return (
                      <div key={id} className="h-full w-full">
                        <DashboardCardFrame
                          title={id}
                          editMode={editMode}
                          onRemove={() => handleRemoveWidget(id)}
                        >
                          <div className="flex h-full items-center justify-center text-[12px] text-muted">
                            未找到卡片定义 ({id})
                          </div>
                        </DashboardCardFrame>
                      </div>
                    );
                  }
                  return (
                    <div key={id} className="h-full w-full">
                      <MetricWidgetCard
                        widget={metricDef}
                        clusterId={clusterId}
                        namespace={namespaceFilter}
                        selectedNodeName={nodeFilter}
                        nodes={telemetry.nodes}
                        timeWindow={timeWindow}
                        refreshToken={telemetry.fetchedAt}
                        editMode={editMode}
                        onRemove={() => handleRemoveWidget(id)}
                        onEdit={
                          metricDef.category === 'custom'
                            ? () => {
                                setEditingCustomWidget(metricDef);
                                setLibraryOpen(true);
                              }
                            : undefined
                        }
                        probeMode={probeMode}
                        probeHovered={probeHoveredId === id}
                        onProbePick={handleTriggerProbeTarget}
                        onRegisterProbeTarget={registerProbeTarget}
                        onLocatePod={(ns, pod) =>
                          onOpenHeadlamp(
                            `/c/main/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}`,
                          )
                        }
                      />
                    </div>
                  );
                })}
              </ResponsiveGridLayout>
            )
          )}
        </div>
      </div>

      {/* Global Floating AI Diagnostic Star Probe (hidden in Edit Mode) */}
      <AiProbeFab
        visible={!editMode}
        mode={probeMode}
        hoveredTargetTitle={hoveredProbeTitle}
        onModeChange={setProbeMode}
        onHoverTargetChange={setProbeHoveredId}
        onTriggerTarget={handleTriggerProbeTarget}
      />

      {/* Slide-Over Widget Library & Custom PromQL Builder Drawer */}
      <WidgetLibraryDrawer
        key={editingCustomWidget?.id ?? (libraryOpen ? 'library-open' : 'library-closed')}
        open={libraryOpen}
        onClose={() => {
          setLibraryOpen(false);
          setEditingCustomWidget(null);
        }}
        activeWidgetIds={activeWidgetIds}
        customWidgets={dashConfig.customWidgets}
        editingWidget={editingCustomWidget}
        namespace={namespaceFilter}
        selectedNode={selectedNodeObj}
        timeWindow={timeWindow}
        onAddWidget={handleAddWidget}
        onRemoveWidget={handleRemoveWidget}
        onSaveCustomWidget={handleSaveCustomWidget}
        onDeleteCustomWidget={handleDeleteCustomWidget}
      />
    </div>
  );
}
