import {
  AlertTriangle,
  Bell,
  Box,
  Boxes,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  FolderKanban,
  Globe,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '@/lib/clipboard';
import {
  fetchClusterResources,
  fetchPodLogs,
  formatK8sAge,
  parseClusterDeepLink,
  stripManagedFields,
  type ClusterResourceTab,
  type ClusterResourcesSnapshot,
  type K8sDeploymentRow,
  type K8sEventRow,
  type K8sNodeRow,
  type K8sPodRow,
  type K8sRawResource,
  type K8sServiceRow,
} from '@/lib/k8sProxyApi';

interface InspectedResource {
  kind: 'Pod' | 'Deployment' | 'Node' | 'Service' | 'Ingress';
  name: string;
  namespace?: string;
  raw: K8sRawResource;
  podRow?: K8sPodRow;
}

interface ClusterResourcesPageProps {
  deepLinkPath?: string;
  deepLinkNonce?: number;
  onDiagnoseResource: (prompt: string, title: string) => void;
}

const EMPTY_SNAPSHOT: ClusterResourcesSnapshot = {
  pods: [],
  deployments: [],
  nodes: [],
  services: [],
  events: [],
  namespaces: [],
  available: true,
  fetchedAt: 0,
};

function shortImage(img: string): string {
  const parts = img.split('/');
  return parts[parts.length - 1] || img;
}

export function ClusterResourcesPage({
  deepLinkPath,
  deepLinkNonce = 0,
  onDiagnoseResource,
}: ClusterResourcesPageProps) {
  const [snapshot, setSnapshot] = useState<ClusterResourcesSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [subTab, setSubTab] = useState<ClusterResourceTab>('pods');
  const [namespaceFilter, setNamespaceFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);

  const [inspected, setInspected] = useState<InspectedResource | null>(null);
  const [drawerTab, setDrawerTab] = useState<'overview' | 'logs' | 'spec'>('overview');
  const [selectedContainer, setSelectedContainer] = useState('');
  const [tailLines, setTailLines] = useState(200);
  const [logsText, setLogsText] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);

  const appliedTabNonceRef = useRef(0);
  const appliedInspectNonceRef = useRef(0);

  const applyDeepLink = useCallback(
    (path: string | undefined, nonce: number, snap: ClusterResourcesSnapshot) => {
      if (!path || nonce === 0) return;
      const target = parseClusterDeepLink(path);

      // Apply tab & namespace filter strictly ONCE per deep-link nonce so 15s polling never resets user navigation
      if (appliedTabNonceRef.current !== nonce) {
        appliedTabNonceRef.current = nonce;
        setSubTab(target.tab);
        if (target.namespace) {
          setNamespaceFilter(target.namespace);
        } else if (target.tab === 'nodes' || target.tab === 'namespaces') {
          setNamespaceFilter('ALL');
        }
      }

      if (target.inspect && snap.fetchedAt > 0 && appliedInspectNonceRef.current !== nonce) {
        appliedInspectNonceRef.current = nonce;
        const ins = target.inspect;
        if (ins.kind === 'Pod') {
          const found = snap.pods.find(
            (p) => p.name === ins.name && (!ins.namespace || p.namespace === ins.namespace),
          );
          if (found) {
            setInspected({
              kind: 'Pod',
              name: found.name,
              namespace: found.namespace,
              raw: found.raw,
              podRow: found,
            });
            setSelectedContainer(found.containers[0] || '');
            setDrawerTab('overview');
          }
        } else if (ins.kind === 'Deployment') {
          const found = snap.deployments.find(
            (d) => d.name === ins.name && (!ins.namespace || d.namespace === ins.namespace),
          );
          if (found) {
            setInspected({
              kind: 'Deployment',
              name: found.name,
              namespace: found.namespace,
              raw: found.raw,
            });
            setDrawerTab('overview');
          }
        } else if (ins.kind === 'Node') {
          const found = snap.nodes.find((n) => n.name === ins.name);
          if (found) {
            setInspected({ kind: 'Node', name: found.name, raw: found.raw });
            setDrawerTab('overview');
          }
        }
      }
    },
    [],
  );

  // Initial load + 15s silent background polling (zero white flash)
  useEffect(() => {
    let active = true;
    const pull = async () => {
      const next = await fetchClusterResources();
      if (!active) return;
      setSnapshot(next);
      setLoading(false);
      setRefreshing(false);
    };
    void pull();
    const timer = window.setInterval(() => {
      void pull();
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // React to deep-links coming from OverviewPage / ChatWorkspace (once per nonce)
  useEffect(() => {
    if (!deepLinkPath || deepLinkNonce === 0) return;
    if (
      appliedTabNonceRef.current === deepLinkNonce &&
      appliedInspectNonceRef.current === deepLinkNonce
    ) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      applyDeepLink(deepLinkPath, deepLinkNonce, snapshot);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [deepLinkPath, deepLinkNonce, snapshot, applyDeepLink]);

  // Escape closes detail drawer
  useEffect(() => {
    if (!inspected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspected]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    void fetchClusterResources().then((next) => {
      setSnapshot(next);
      setLoading(false);
      setRefreshing(false);
    });
  };

  const loadLogsForPod = useCallback(
    async (ns: string, name: string, container?: string, lines = 200) => {
      setLogsLoading(true);
      setLogsError(null);
      try {
        const text = await fetchPodLogs(ns, name, container, lines);
        setLogsText(text);
      } catch (err) {
        setLogsError(err instanceof Error ? err.message : '日志获取失败');
        setLogsText('');
      } finally {
        setLogsLoading(false);
      }
    },
    [],
  );

  const openInspector = (
    item: InspectedResource,
    initialTab: 'overview' | 'logs' | 'spec' = 'overview',
  ) => {
    setInspected(item);
    setDrawerTab(initialTab);
    const defaultContainer = item.podRow?.containers[0] || '';
    setSelectedContainer(defaultContainer);
    if (initialTab === 'logs' && item.kind === 'Pod' && item.namespace) {
      void loadLogsForPod(item.namespace, item.name, defaultContainer, tailLines);
    }
  };

  const abnormalPodsCount = useMemo(
    () => snapshot.pods.filter((p) => p.isAbnormal).length,
    [snapshot.pods],
  );
  const warningEventsCount = useMemo(
    () => snapshot.events.filter((e) => e.type === 'Warning').length,
    [snapshot.events],
  );

  const q = search.trim().toLowerCase();

  const filteredPods = useMemo(
    () =>
      snapshot.pods.filter((p) => {
        if (namespaceFilter !== 'ALL' && p.namespace !== namespaceFilter) return false;
        if (onlyAbnormal && !p.isAbnormal) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.namespace.toLowerCase().includes(q) ||
          p.displayStatus.toLowerCase().includes(q) ||
          p.images.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [snapshot.pods, namespaceFilter, onlyAbnormal, q],
  );

  const filteredDeployments = useMemo(
    () =>
      snapshot.deployments.filter((d) => {
        if (namespaceFilter !== 'ALL' && d.namespace !== namespaceFilter) return false;
        if (onlyAbnormal && d.isHealthy) return false;
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.namespace.toLowerCase().includes(q) ||
          d.images.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [snapshot.deployments, namespaceFilter, onlyAbnormal, q],
  );

  const filteredServices = useMemo(
    () =>
      snapshot.services.filter((s) => {
        if (namespaceFilter !== 'ALL' && s.namespace !== namespaceFilter) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.namespace.toLowerCase().includes(q) ||
          s.endpointsInfo.toLowerCase().includes(q) ||
          s.clusterIP.includes(q)
        );
      }),
    [snapshot.services, namespaceFilter, q],
  );

  const filteredEvents = useMemo(
    () =>
      snapshot.events.filter((e) => {
        if (namespaceFilter !== 'ALL' && e.namespace !== namespaceFilter) return false;
        if (onlyAbnormal && e.type !== 'Warning') return false;
        if (!q) return true;
        return (
          e.reason.toLowerCase().includes(q) ||
          e.objectRef.toLowerCase().includes(q) ||
          e.message.toLowerCase().includes(q)
        );
      }),
    [snapshot.events, namespaceFilter, onlyAbnormal, q],
  );

  const relatedEvents = useMemo(() => {
    if (!inspected) return [] as K8sEventRow[];
    return snapshot.events.filter(
      (ev) =>
        (!inspected.namespace || ev.namespace === inspected.namespace) &&
        ev.objectRef.toLowerCase().includes(inspected.name.toLowerCase()),
    );
  }, [inspected, snapshot.events]);

  const nsSummaryCounts = useMemo(() => {
    const map: Record<string, { pods: number; abnormal: number; deploys: number }> = {};
    for (const ns of snapshot.namespaces) {
      map[ns.name] = { pods: 0, abnormal: 0, deploys: 0 };
    }
    for (const p of snapshot.pods) {
      if (!map[p.namespace]) map[p.namespace] = { pods: 0, abnormal: 0, deploys: 0 };
      map[p.namespace].pods++;
      if (p.isAbnormal) map[p.namespace].abnormal++;
    }
    for (const d of snapshot.deployments) {
      if (!map[d.namespace]) map[d.namespace] = { pods: 0, abnormal: 0, deploys: 0 };
      map[d.namespace].deploys++;
    }
    return map;
  }, [snapshot.deployments, snapshot.namespaces, snapshot.pods]);

  const triggerAiForResource = (
    kind: string,
    name: string,
    namespace?: string,
    extraHint?: string,
  ) => {
    const scope = namespace ? `${namespace}/${name}` : name;
    const prompt = `请排查集群资源 ${kind} ${scope}：核查当前运行状态、关联 Events 事件${
      kind === 'Pod' ? '与容器日志' : ''
    }，输出精简结论；如确认业务异常请给出修复建议${extraHint ? `（上下文：${extraHint}）` : ''}。`;
    onDiagnoseResource(prompt, `排查 · ${scope}`);
  };

  const tabSpecs: Array<{
    id: ClusterResourceTab;
    label: string;
    icon: typeof Box;
    count: number;
    warnCount?: number;
  }> = [
    { id: 'pods', label: 'Pods', icon: Box, count: snapshot.pods.length, warnCount: abnormalPodsCount },
    { id: 'deployments', label: 'Deployments', icon: Layers, count: snapshot.deployments.length },
    { id: 'nodes', label: '节点 Nodes', icon: Server, count: snapshot.nodes.length },
    { id: 'network', label: '服务与网关', icon: Globe, count: snapshot.services.length },
    { id: 'events', label: '集群事件', icon: Bell, count: snapshot.events.length, warnCount: warningEventsCount },
    { id: 'namespaces', label: '命名空间', icon: FolderKanban, count: snapshot.namespaces.length },
  ];

  const inspectedSpecJson = useMemo(() => {
    if (!inspected) return '';
    return JSON.stringify(stripManagedFields(inspected.raw), null, 2);
  }, [inspected]);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-canvas">
      {/* Top Native Toolbar */}
      <div className="relative shrink-0 border-b border-line-subtle bg-surface px-4 py-2.5 sm:px-5">
        {refreshing && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden">
            <div className="ks-refresh-bar h-full w-1/3 bg-gradient-to-r from-transparent via-chart-1 to-transparent" />
          </div>
        )}

        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-2.5">
          {/* Resource Category Tabs */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line-subtle bg-well p-0.5">
            {tabSpecs.map((t) => {
              const Icon = t.icon;
              const active = subTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-chart-1' : 'text-muted'}`} />
                  <span>{t.label}</span>
                  <span className="rounded bg-chip px-1 py-px font-mono text-[10px] tabular-nums text-muted">
                    {t.count}
                  </span>
                  {t.warnCount !== undefined && t.warnCount > 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-err" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Filters & Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {subTab !== 'nodes' && subTab !== 'namespaces' && (
              <select
                aria-label="筛选命名空间"
                value={namespaceFilter}
                onChange={(e) => setNamespaceFilter(e.target.value)}
                className="h-8 rounded-lg border border-line bg-surface px-2.5 font-mono text-[11.5px] text-ink focus:border-line-strong focus:outline-none"
              >
                <option value="ALL">全部命名空间 ({snapshot.namespaces.length})</option>
                {snapshot.namespaces.map((ns) => (
                  <option key={ns.name} value={ns.name}>
                    {ns.name}
                  </option>
                ))}
              </select>
            )}

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选名称、镜像或原因…"
                className="h-8 w-[180px] rounded-lg border border-line bg-surface pl-8 pr-2.5 text-[12px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none sm:w-[210px]"
              />
            </div>

            {(subTab === 'pods' || subTab === 'deployments' || subTab === 'events') && (
              <button
                type="button"
                onClick={() => setOnlyAbnormal((v) => !v)}
                className={`ks-tap h-8 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors ${
                  onlyAbnormal
                    ? 'border-warn-line bg-warn-soft text-warn-ink'
                    : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
                }`}
              >
                {subTab === 'events' ? '仅 Warning' : '仅异常项'}
              </button>
            )}

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              title="立即刷新集群资源列表"
              className="ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-chart-1' : ''}`} />
            </button>

            <a
              href="/headlamp/c/main"
              target="_blank"
              rel="noopener noreferrer"
              title="在新标签页打开完整 Headlamp 原生控制台"
              className="ks-tap hidden h-8 items-center gap-1 rounded-lg border border-line-subtle bg-well px-2.5 text-[11.5px] text-muted hover:border-line-strong hover:text-ink xl:inline-flex"
            >
              <Boxes className="h-3 w-3" />
              <span>Headlamp 原版</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>

      {/* Main Table Viewport */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="mx-auto max-w-[1480px]">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-24 text-[13px] text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-chart-1" />
              <span>正在通过集群网关同步 Kubernetes 资源...</span>
            </div>
          ) : !snapshot.available ? (
            <div className="ks-card mx-auto my-12 max-w-lg rounded-xl p-6 text-center">
              <AlertTriangle className="mx-auto h-7 w-7 text-warn" />
              <h3 className="mt-2.5 text-[14px] font-semibold text-ink">集群资源接口暂不可达</h3>
              <p className="mt-1 text-[12px] text-muted">{snapshot.error}</p>
              <button
                type="button"
                onClick={handleManualRefresh}
                className="ks-tap mt-4 rounded-lg bg-cta px-4 py-1.5 text-[12px] font-medium text-cta-fg"
              >
                重试连接
              </button>
            </div>
          ) : subTab === 'pods' ? (
            <PodsTable
              pods={filteredPods}
              onInspect={(p, tab) =>
                openInspector(
                  { kind: 'Pod', name: p.name, namespace: p.namespace, raw: p.raw, podRow: p },
                  tab,
                )
              }
              onDiagnose={(p) =>
                triggerAiForResource('Pod', p.name, p.namespace, `状态=${p.displayStatus}, 重启=${p.restarts}`)
              }
            />
          ) : subTab === 'deployments' ? (
            <DeploymentsTable
              deployments={filteredDeployments}
              onInspect={(d, tab) =>
                openInspector(
                  { kind: 'Deployment', name: d.name, namespace: d.namespace, raw: d.raw },
                  tab,
                )
              }
              onFilterPods={(d) => {
                setNamespaceFilter(d.namespace);
                setSearch(d.name);
                setSubTab('pods');
              }}
              onDiagnose={(d) =>
                triggerAiForResource(
                  'Deployment',
                  d.name,
                  d.namespace,
                  `就绪=${d.ready}/${d.desired}, 镜像=${d.images.join(',')}`,
                )
              }
            />
          ) : subTab === 'nodes' ? (
            <NodesGrid
              nodes={snapshot.nodes}
              onInspect={(n) => openInspector({ kind: 'Node', name: n.name, raw: n.raw }, 'overview')}
              onDiagnose={(n) => triggerAiForResource('Node', n.name)}
            />
          ) : subTab === 'network' ? (
            <ServicesTable
              services={filteredServices}
              onInspect={(s) =>
                openInspector(
                  { kind: s.kind, name: s.name, namespace: s.namespace, raw: s.raw },
                  'spec',
                )
              }
            />
          ) : subTab === 'events' ? (
            <EventsList
              events={filteredEvents}
              onDiagnose={(ev) =>
                triggerAiForResource(
                  ev.objectRef,
                  '',
                  ev.namespace,
                  `${ev.reason}: ${ev.message.slice(0, 120)}`,
                )
              }
            />
          ) : (
            <NamespacesGrid
              namespaces={snapshot.namespaces}
              counts={nsSummaryCounts}
              onSelectNamespace={(ns) => {
                setNamespaceFilter(ns);
                setSubTab('pods');
              }}
            />
          )}
        </div>
      </div>

      {/* Native Slide-Over Resource Inspector Drawer (Overview / Live Logs / Spec JSON) */}
      {inspected && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspected(null);
          }}
        >
          <div className="flex h-full w-full max-w-[680px] flex-col border-l border-line bg-elevated shadow-2xl animate-fade-in">
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 border-b border-line-subtle px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-2">
                    {inspected.kind}
                  </span>
                  {inspected.namespace && (
                    <span className="font-mono text-[11.5px] text-muted">
                      {inspected.namespace}
                    </span>
                  )}
                </div>
                <h3 className="mt-1 truncate font-mono text-[14.5px] font-semibold text-ink">
                  {inspected.name}
                </h3>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = inspected;
                    setInspected(null);
                    triggerAiForResource(target.kind, target.name, target.namespace);
                  }}
                  className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3 py-1.5 text-[12px] font-semibold text-cta-fg hover:bg-cta-hover"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>AI 诊断此资源</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInspected(null)}
                  aria-label="关闭详情抽屉"
                  className="ks-tap rounded-md p-1.5 text-muted hover:bg-chip-hover hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Drawer Sub-Tabs */}
            <div className="flex items-center gap-1 border-b border-line-subtle bg-well/50 px-5 py-2">
              <button
                type="button"
                onClick={() => setDrawerTab('overview')}
                className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium ${
                  drawerTab === 'overview'
                    ? 'bg-surface text-ink shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>概览与事件 ({relatedEvents.length})</span>
              </button>

              {inspected.kind === 'Pod' && inspected.namespace && (
                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab('logs');
                    void loadLogsForPod(
                      inspected.namespace!,
                      inspected.name,
                      selectedContainer || inspected.podRow?.containers[0],
                      tailLines,
                    );
                  }}
                  className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium ${
                    drawerTab === 'logs'
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>实时容器日志</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDrawerTab('spec')}
                className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium ${
                  drawerTab === 'spec'
                    ? 'bg-surface text-ink shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>资源定义 (JSON)</span>
              </button>
            </div>

            {/* Drawer Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {drawerTab === 'overview' ? (
                <div className="space-y-4">
                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-line-subtle bg-surface p-3.5 text-[12px]">
                    <div>
                      <div className="text-[11px] text-muted">创建时间</div>
                      <div className="mt-0.5 font-mono text-ink">
                        {formatK8sAge(inspected.raw.metadata.creationTimestamp)} 前
                      </div>
                    </div>
                    {inspected.podRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">当前状态</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {inspected.podRow.displayStatus} ({inspected.podRow.readyCount}/
                            {inspected.podRow.totalContainers})
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">Pod IP / 节点</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {inspected.podRow.podIP} · {inspected.podRow.nodeName}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">容器镜像</div>
                          <div className="mt-0.5 truncate font-mono text-ink" title={inspected.podRow.images.join(', ')}>
                            {inspected.podRow.images.join(', ') || '-'}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Labels */}
                  {inspected.raw.metadata.labels &&
                    Object.keys(inspected.raw.metadata.labels).length > 0 && (
                      <div>
                        <div className="mb-1.5 text-[11.5px] font-semibold text-ink-2">
                          标签 Labels
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(inspected.raw.metadata.labels).map(([k, v]) => (
                            <span
                              key={k}
                              className="rounded-md border border-line-subtle bg-well px-2 py-0.5 font-mono text-[11px] text-ink-2"
                            >
                              {k}={v}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Related K8s Events */}
                  <div>
                    <div className="mb-2 text-[11.5px] font-semibold text-ink-2">
                      关联集群事件
                    </div>
                    {relatedEvents.length === 0 ? (
                      <div className="rounded-xl border border-line-subtle bg-well/60 px-3.5 py-4 text-[12px] text-muted">
                        近期无关联异常事件。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {relatedEvents.map((ev) => (
                          <div
                            key={ev.uid}
                            className={`rounded-xl border p-3 text-[12px] ${
                              ev.type === 'Warning'
                                ? 'border-warn-line bg-warn-soft/50'
                                : 'border-line-subtle bg-surface'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-ink">
                                {ev.reason}
                              </span>
                              <span className="font-mono text-[10.5px] text-muted">
                                ×{ev.count} · {formatK8sAge(ev.lastTimestamp)} 前
                              </span>
                            </div>
                            <p className="mt-1 leading-relaxed text-ink-2">{ev.message}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : drawerTab === 'logs' && inspected.kind === 'Pod' && inspected.namespace ? (
                <div className="flex h-full flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {(inspected.podRow?.containers.length ?? 0) > 1 && (
                        <select
                          value={selectedContainer}
                          onChange={(e) => {
                            const c = e.target.value;
                            setSelectedContainer(c);
                            void loadLogsForPod(inspected.namespace!, inspected.name, c, tailLines);
                          }}
                          className="h-7 rounded-md border border-line bg-surface px-2 font-mono text-[11.5px] text-ink"
                        >
                          {inspected.podRow?.containers.map((c) => (
                            <option key={c} value={c}>
                              容器: {c}
                            </option>
                          ))}
                        </select>
                      )}
                      <select
                        value={tailLines}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setTailLines(n);
                          void loadLogsForPod(
                            inspected.namespace!,
                            inspected.name,
                            selectedContainer || inspected.podRow?.containers[0],
                            n,
                          );
                        }}
                        className="h-7 rounded-md border border-line bg-surface px-2 font-mono text-[11.5px] text-ink"
                      >
                        <option value={100}>最近 100 行</option>
                        <option value={200}>最近 200 行</option>
                        <option value={500}>最近 500 行</option>
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          void loadLogsForPod(
                            inspected.namespace!,
                            inspected.name,
                            selectedContainer || inspected.podRow?.containers[0],
                            tailLines,
                          )
                        }
                        className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                      >
                        <RefreshCw className={`h-3 w-3 ${logsLoading ? 'animate-spin' : ''}`} />
                        <span>刷新日志</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void copyToClipboard(logsText).then((ok) => {
                            if (ok) {
                              setCopiedLogs(true);
                              window.setTimeout(() => setCopiedLogs(false), 1600);
                            }
                          });
                        }}
                        className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                      >
                        {copiedLogs ? (
                          <Check className="h-3 w-3 text-ok" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedLogs ? '已复制' : '复制'}</span>
                      </button>
                    </div>
                  </div>

                  {logsError ? (
                    <div className="rounded-lg border border-err-line bg-err-soft p-3 text-[12px] text-err-ink">
                      {logsError}
                    </div>
                  ) : (
                    <pre className="min-h-[320px] flex-1 overflow-auto rounded-xl border border-line-subtle bg-code p-3.5 font-mono text-[11.5px] leading-relaxed text-ink-2 whitespace-pre-wrap break-all">
                      {logsLoading ? '正在拉取容器日志...' : logsText}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] text-muted">
                      已自动隐藏冗余 managedFields 字段
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyToClipboard(inspectedSpecJson).then((ok) => {
                          if (ok) {
                            setCopiedSpec(true);
                            window.setTimeout(() => setCopiedSpec(false), 1600);
                          }
                        });
                      }}
                      className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                    >
                      {copiedSpec ? (
                        <Check className="h-3 w-3 text-ok" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedSpec ? '已复制' : '复制 JSON'}</span>
                    </button>
                  </div>
                  <pre className="overflow-auto rounded-xl border border-line-subtle bg-code p-3.5 font-mono text-[11.5px] leading-relaxed text-ink-2">
                    {inspectedSpecJson}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * Native Sub-Tables & Cards
 * ========================================================================== */
function PodsTable({
  pods,
  onInspect,
  onDiagnose,
}: {
  pods: K8sPodRow[];
  onInspect: (pod: K8sPodRow, tab: 'overview' | 'logs' | 'spec') => void;
  onDiagnose: (pod: K8sPodRow) => void;
}) {
  if (pods.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前筛选条件下暂无匹配的 Pod
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium whitespace-nowrap text-muted">
              <th className="px-3.5 py-2.5">命名空间 / Pod 名称</th>
              <th className="px-2.5 py-2.5">状态</th>
              <th className="px-2.5 py-2.5">就绪</th>
              <th className="px-2.5 py-2.5">重启</th>
              <th className="hidden px-2.5 py-2.5 xl:table-cell">镜像</th>
              <th className="hidden px-2.5 py-2.5 2xl:table-cell">Pod IP</th>
              <th className="px-2.5 py-2.5">存活</th>
              <th className="px-3.5 py-2.5 text-right">快捷操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {pods.map((p) => (
              <tr
                key={p.uid}
                onClick={() => onInspect(p, 'overview')}
                className="group cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="max-w-[270px] px-3.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {p.namespace}
                    </span>
                    <span className="truncate font-mono font-medium text-ink" title={p.name}>
                      {p.name}
                    </span>
                  </div>
                </td>
                <td className="px-2.5 py-2.5 whitespace-nowrap">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                      p.phase === 'Succeeded'
                        ? 'border-info-line bg-info-soft text-info-ink'
                        : p.isHealthy
                          ? 'border-ok-line bg-ok-soft text-ok-ink'
                          : 'border-err-line bg-err-soft text-err-ink'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        p.phase === 'Succeeded'
                          ? 'bg-info'
                          : p.isHealthy
                            ? 'bg-ok'
                            : 'bg-err'
                      }`}
                    />
                    {p.displayStatus}
                  </span>
                </td>
                <td className="px-2.5 py-2.5 font-mono whitespace-nowrap tabular-nums text-ink-2">
                  {p.readyCount}/{p.totalContainers}
                </td>
                <td
                  className={`px-2.5 py-2.5 font-mono whitespace-nowrap tabular-nums ${
                    p.restarts > 0 ? 'font-semibold text-warn-ink' : 'text-muted'
                  }`}
                >
                  {p.restarts}
                </td>
                <td
                  className="hidden max-w-[170px] truncate px-2.5 py-2.5 font-mono text-[11.5px] text-muted xl:table-cell"
                  title={p.images.join(', ')}
                >
                  {p.images[0] ? shortImage(p.images[0]) : '-'}
                </td>
                <td className="hidden px-2.5 py-2.5 font-mono text-[11.5px] whitespace-nowrap tabular-nums text-muted 2xl:table-cell">
                  {p.podIP}
                </td>
                <td className="px-2.5 py-2.5 font-mono text-[11.5px] whitespace-nowrap tabular-nums text-muted">
                  {formatK8sAge(p.createdAt)}
                </td>
                <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onInspect(p, 'logs')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      日志
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(p, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      配置
                    </button>
                    <button
                      type="button"
                      onClick={() => onDiagnose(p)}
                      className="ks-tap inline-flex items-center gap-1 rounded-md border border-info-line bg-info-soft/75 px-2 py-1 text-[11px] font-medium text-info-ink hover:bg-info-soft"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>AI 诊断</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DeploymentsTable({
  deployments,
  onInspect,
  onFilterPods,
  onDiagnose,
}: {
  deployments: K8sDeploymentRow[];
  onInspect: (d: K8sDeploymentRow, tab: 'overview' | 'spec') => void;
  onFilterPods: (d: K8sDeploymentRow) => void;
  onDiagnose: (d: K8sDeploymentRow) => void;
}) {
  if (deployments.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        暂无匹配的 Deployment
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">命名空间 / Deployment</th>
              <th className="px-3 py-2.5">副本健康度</th>
              <th className="hidden px-3 py-2.5 md:table-cell">容器镜像</th>
              <th className="px-3 py-2.5">运行时间</th>
              <th className="px-4 py-2.5 text-right">快捷操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {deployments.map((d) => (
              <tr
                key={d.uid}
                onClick={() => onInspect(d, 'overview')}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {d.namespace}
                    </span>
                    <span className="font-mono font-medium text-ink">{d.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                      d.isHealthy
                        ? 'border-ok-line bg-ok-soft text-ok-ink'
                        : 'border-warn-line bg-warn-soft text-warn-ink'
                    }`}
                  >
                    {d.ready}/{d.desired} Ready
                  </span>
                </td>
                <td
                  className="hidden max-w-[260px] truncate px-3 py-2.5 font-mono text-[11.5px] text-muted md:table-cell"
                  title={d.images.join(', ')}
                >
                  {d.images.map(shortImage).join(', ') || '-'}
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {formatK8sAge(d.createdAt)}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onFilterPods(d)}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      关联 Pod
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(d, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      配置
                    </button>
                    <button
                      type="button"
                      onClick={() => onDiagnose(d)}
                      className="ks-tap inline-flex items-center gap-1 rounded-md border border-info-line bg-info-soft/75 px-2 py-1 text-[11px] font-medium text-info-ink hover:bg-info-soft"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>AI 诊断</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NodesGrid({
  nodes,
  onInspect,
  onDiagnose,
}: {
  nodes: K8sNodeRow[];
  onInspect: (n: K8sNodeRow) => void;
  onDiagnose: (n: K8sNodeRow) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {nodes.map((n) => (
        <div key={n.uid} className="ks-dash-card rounded-xl p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                    n.ready
                      ? 'border-ok-line bg-ok-soft text-ok-ink'
                      : 'border-err-line bg-err-soft text-err-ink'
                  }`}
                >
                  <CheckCircle2 className="h-3 w-3" />
                  {n.ready ? 'Ready' : 'NotReady'}
                </span>
                <span className="font-mono text-[14px] font-semibold text-ink">{n.name}</span>
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-muted">
                {n.roles} · {n.version} · {n.internalIP}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onInspect(n)}
                className="ks-tap rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] text-ink-2 hover:text-ink"
              >
                详情
              </button>
              <button
                type="button"
                onClick={() => onDiagnose(n)}
                className="ks-tap inline-flex items-center gap-1 rounded-md border border-info-line bg-info-soft/75 px-2.5 py-1 text-[11.5px] font-medium text-info-ink"
              >
                <Sparkles className="h-3 w-3" />
                <span>AI 巡检</span>
              </button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line-subtle pt-3 text-[11.5px]">
            <div className="rounded-lg bg-well px-2.5 py-1.5">
              <div className="text-[10.5px] text-muted">计算容量</div>
              <div className="mt-0.5 font-mono font-semibold text-ink">{n.cpuCapacity}</div>
            </div>
            <div className="rounded-lg bg-well px-2.5 py-1.5">
              <div className="text-[10.5px] text-muted">内存容量</div>
              <div className="mt-0.5 font-mono font-semibold text-ink">{n.memoryCapacity}</div>
            </div>
            <div className="rounded-lg bg-well px-2.5 py-1.5">
              <div className="text-[10.5px] text-muted">运行时间</div>
              <div className="mt-0.5 font-mono font-semibold text-ink">
                {formatK8sAge(n.createdAt)}
              </div>
            </div>
          </div>
          <div className="mt-2 truncate text-[11px] text-muted">系统镜像：{n.osImage}</div>
        </div>
      ))}
    </div>
  );
}

function ServicesTable({
  services,
  onInspect,
}: {
  services: K8sServiceRow[];
  onInspect: (s: K8sServiceRow) => void;
}) {
  if (services.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        暂无匹配的 Service / Ingress
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">类型 / 命名空间 / 名称</th>
              <th className="px-3 py-2.5">访问方式</th>
              <th className="px-3 py-2.5">ClusterIP</th>
              <th className="px-3 py-2.5">端口 / 路由规则</th>
              <th className="px-4 py-2.5 text-right">配置</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {services.map((s) => (
              <tr
                key={s.uid}
                onClick={() => onInspect(s)}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                        s.kind === 'Ingress'
                          ? 'bg-info-soft text-info-ink'
                          : 'bg-chip text-ink-2'
                      }`}
                    >
                      {s.kind}
                    </span>
                    <span className="font-mono text-[11px] text-muted">{s.namespace}</span>
                    <span className="font-mono font-medium text-ink">{s.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] text-ink-2">{s.type}</td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {s.clusterIP}
                </td>
                <td className="max-w-[320px] truncate px-3 py-2.5 font-mono text-[11.5px] text-ink-2">
                  {s.endpointsInfo}
                </td>
                <td className="px-4 py-2.5 text-right">
                  <button
                    type="button"
                    className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                  >
                    查看
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function EventsList({
  events,
  onDiagnose,
}: {
  events: K8sEventRow[];
  onDiagnose: (ev: K8sEventRow) => void;
}) {
  if (events.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前集群近期无异常或匹配事件
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {events.map((ev) => {
        const isWarn = ev.type === 'Warning';
        return (
          <div
            key={ev.uid}
            className={`ks-card flex flex-wrap items-start justify-between gap-3 rounded-xl p-3.5 ${
              isWarn ? 'border-l-[3px] border-l-warn' : ''
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] font-semibold ${
                    isWarn ? 'bg-warn-soft text-warn-ink' : 'bg-chip text-muted'
                  }`}
                >
                  {ev.type}
                </span>
                <span className="font-mono text-[12.5px] font-semibold text-ink">
                  {ev.reason}
                </span>
                <span className="rounded bg-well px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                  {ev.namespace} / {ev.objectRef}
                </span>
                <span className="font-mono text-[11px] text-muted">
                  ×{ev.count} · {formatK8sAge(ev.lastTimestamp)} 前
                </span>
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">{ev.message}</p>
            </div>

            <button
              type="button"
              onClick={() => onDiagnose(ev)}
              className="ks-tap inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <Sparkles className="h-3 w-3 text-info" />
              <span>AI 分析</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function NamespacesGrid({
  namespaces,
  counts,
  onSelectNamespace,
}: {
  namespaces: Array<{ uid: string; name: string; phase: string; createdAt: string }>;
  counts: Record<string, { pods: number; abnormal: number; deploys: number }>;
  onSelectNamespace: (ns: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {namespaces.map((ns) => {
        const stat = counts[ns.name] || { pods: 0, abnormal: 0, deploys: 0 };
        return (
          <button
            key={ns.uid}
            type="button"
            onClick={() => onSelectNamespace(ns.name)}
            className="ks-card-interactive flex flex-col justify-between rounded-xl p-4 text-left"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-[13.5px] font-semibold text-ink">
                {ns.name}
              </span>
              <span className="rounded-full bg-ok-soft px-2 py-0.5 text-[10px] font-medium text-ok-ink">
                {ns.phase}
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between text-[11.5px] tabular-nums text-muted">
              <span>
                Pods <strong className="font-mono text-ink">{stat.pods}</strong>
                {stat.abnormal > 0 && (
                  <span className="ml-1 text-err-ink">({stat.abnormal} 异常)</span>
                )}
              </span>
              <span>
                Deploys <strong className="font-mono text-ink">{stat.deploys}</strong>
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
