import {
  AlertTriangle,
  Bell,
  Box,
  CalendarClock,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Database,
  FileCode2,
  FileText,
  FolderKanban,
  Globe,
  HardDrive,
  Layers,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CLUSTER_ID, type ClusterInfo } from '@/lib/clusterRegistry';
import { copyToClipboard } from '@/lib/clipboard';
import {
  fetchClusterResources,
  formatK8sAge,
  parseClusterDeepLink,
  resolveDeepLinkFilters,
  stripManagedFields,
  type ClusterResourceTab,
  type ClusterResourcesSnapshot,
  type InspectedResourceKind,
  type K8sConfigMapRow,
  type K8sCronJobRow,
  type K8sDeploymentRow,
  type K8sEventRow,
  type K8sNodeRow,
  type K8sPodRow,
  type K8sPvcRow,
  type K8sRawResource,
  type K8sServiceRow,
  type K8sStatefulSetRow,
  type PodStatusFilter,
} from '@/lib/k8sProxyApi';
import { fetchArchivedEvents } from '@/lib/eventsArchiveApi';
import {
  buildDeletePodPrompt,
  buildRestartWorkloadPrompt,
  buildScaleWorkloadPrompt,
} from '@/lib/safeActionPrompts';
import { toYaml } from '@/lib/yamlSerializer';
import { CodeHighlightView } from './CodeHighlightView';
import { PodLogsDrawerTab } from './PodLogsDrawerTab';
import { WorkloadMetricsCard } from './WorkloadMetricsCard';

interface InspectedResource {
  kind: InspectedResourceKind;
  name: string;
  namespace?: string;
  raw: K8sRawResource;
  podRow?: K8sPodRow;
  deploymentRow?: K8sDeploymentRow;
  statefulSetRow?: K8sStatefulSetRow;
  cronJobRow?: K8sCronJobRow;
  pvcRow?: K8sPvcRow;
  configMapRow?: K8sConfigMapRow;
}

interface ClusterResourcesPageProps {
  clusterId?: string;
  clusters?: ClusterInfo[];
  onChangeCluster?: (clusterId: string) => void;
  onOpenClusterOnboarding?: (tab?: 'list' | 'add') => void;
  deepLinkPath?: string;
  deepLinkNonce?: number;
  onDiagnoseResource: (prompt: string, title: string, agentName?: string) => void;
}

const EMPTY_SNAPSHOT: ClusterResourcesSnapshot = {
  pods: [],
  deployments: [],
  statefulSets: [],
  cronJobs: [],
  pvcs: [],
  configMaps: [],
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

function formatBytesSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function ClusterResourcesPage({
  clusterId = DEFAULT_CLUSTER_ID,
  clusters = [],
  onChangeCluster,
  onOpenClusterOnboarding,
  deepLinkPath,
  deepLinkNonce = 0,
  onDiagnoseResource,
}: ClusterResourcesPageProps) {
  const [snapshot, setSnapshot] = useState<ClusterResourcesSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [subTab, setSubTab] = useState<ClusterResourceTab>('pods');
  const [eventsMode, setEventsMode] = useState<'live' | '24h' | '7d'>('live');
  const [archivedEvents, setArchivedEvents] = useState<K8sEventRow[]>([]);
  const [eventsArchiveError, setEventsArchiveError] = useState<string | null>(null);
  const [eventsArchiveLoading, setEventsArchiveLoading] = useState(false);
  const [namespaceFilter, setNamespaceFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [podStatusFilter, setPodStatusFilter] = useState<PodStatusFilter>('all');

  const [inspected, setInspected] = useState<InspectedResource | null>(null);
  const [drawerTab, setDrawerTab] = useState<'overview' | 'logs' | 'spec'>('overview');
  const [specFormat, setSpecFormat] = useState<'yaml' | 'json'>('yaml');
  const [copiedSpec, setCopiedSpec] = useState(false);
  const [copiedCmKey, setCopiedCmKey] = useState<string | null>(null);
  const [scaleDraft, setScaleDraft] = useState<number>(1);
  const [showScaleBox, setShowScaleBox] = useState(false);

  const appliedTabNonceRef = useRef(0);
  const appliedInspectNonceRef = useRef(0);

  const openInspector = useCallback(
    (item: InspectedResource, initialTab: 'overview' | 'logs' | 'spec' = 'overview') => {
      setInspected(item);
      setDrawerTab(initialTab);
      setShowScaleBox(false);
      if (item.deploymentRow) {
        setScaleDraft(item.deploymentRow.desired);
      } else if (item.statefulSetRow) {
        setScaleDraft(item.statefulSetRow.desired);
      }
    },
    [],
  );

  const applyDeepLink = useCallback(
    (path: string | undefined, nonce: number, snap: ClusterResourcesSnapshot) => {
      if (!path || nonce === 0) return;
      const target = parseClusterDeepLink(path);

      if (appliedTabNonceRef.current !== nonce) {
        appliedTabNonceRef.current = nonce;
        const resolved = resolveDeepLinkFilters(target);
        setSubTab(resolved.tab);
        setNamespaceFilter(resolved.namespaceFilter);
        setSearch(resolved.search);
        setOnlyAbnormal(resolved.onlyAbnormal);
        setPodStatusFilter(resolved.podStatusFilter);
        if (resolved.shouldCloseInspector) {
          setInspected(null);
          appliedInspectNonceRef.current = nonce;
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
            openInspector(
              { kind: 'Pod', name: found.name, namespace: found.namespace, raw: found.raw, podRow: found },
              'overview',
            );
          }
        } else if (ins.kind === 'Deployment') {
          const found = snap.deployments.find(
            (d) => d.name === ins.name && (!ins.namespace || d.namespace === ins.namespace),
          );
          if (found) {
            openInspector(
              {
                kind: 'Deployment',
                name: found.name,
                namespace: found.namespace,
                raw: found.raw,
                deploymentRow: found,
              },
              'overview',
            );
          }
        } else if (ins.kind === 'StatefulSet') {
          const found = snap.statefulSets.find(
            (s) => s.name === ins.name && (!ins.namespace || s.namespace === ins.namespace),
          );
          if (found) {
            openInspector(
              {
                kind: 'StatefulSet',
                name: found.name,
                namespace: found.namespace,
                raw: found.raw,
                statefulSetRow: found,
              },
              'overview',
            );
          }
        } else if (ins.kind === 'CronJob') {
          const found = snap.cronJobs.find(
            (c) => c.name === ins.name && (!ins.namespace || c.namespace === ins.namespace),
          );
          if (found) {
            openInspector(
              {
                kind: 'CronJob',
                name: found.name,
                namespace: found.namespace,
                raw: found.raw,
                cronJobRow: found,
              },
              'overview',
            );
          }
        } else if (ins.kind === 'PersistentVolumeClaim') {
          const found = snap.pvcs.find(
            (p) => p.name === ins.name && (!ins.namespace || p.namespace === ins.namespace),
          );
          if (found) {
            openInspector(
              {
                kind: 'PersistentVolumeClaim',
                name: found.name,
                namespace: found.namespace,
                raw: found.raw,
                pvcRow: found,
              },
              'overview',
            );
          }
        } else if (ins.kind === 'ConfigMap') {
          const found = snap.configMaps.find(
            (c) => c.name === ins.name && (!ins.namespace || c.namespace === ins.namespace),
          );
          if (found) {
            openInspector(
              {
                kind: 'ConfigMap',
                name: found.name,
                namespace: found.namespace,
                raw: found.raw,
                configMapRow: found,
              },
              'overview',
            );
          }
        } else if (ins.kind === 'Node') {
          const found = snap.nodes.find((n) => n.name === ins.name);
          if (found) {
            openInspector({ kind: 'Node', name: found.name, raw: found.raw }, 'overview');
          }
        }
      }
    },
    [openInspector],
  );

  // Initial load + 15s silent background polling (zero white flash)
  // 页面隐藏时暂停轮询；组件卸载/切页/切集群时 abort 在途请求；单次请求另带 10s 超时（见 fetchK8sList）。
  useEffect(() => {
    let active = true;
    const ctrl = new AbortController();
    const pull = async () => {
      try {
        const next = await fetchClusterResources(ctrl.signal, clusterId);
        if (!active) return;
        setSnapshot(next);
        setLoading(false);
        setRefreshing(false);
      } catch (err) {
        if (!active) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setLoading(false);
        setRefreshing(false);
      }
    };
    void pull();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void pull();
    }, 15_000);
    return () => {
      active = false;
      ctrl.abort();
      window.clearInterval(timer);
    };
  }, [clusterId]);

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
    void fetchClusterResources(undefined, clusterId)
      .then((next) => {
        setSnapshot(next);
        setLoading(false);
        setRefreshing(false);
      })
      .catch(() => {
        setLoading(false);
        setRefreshing(false);
      });
  };

  const abnormalPodsCount = useMemo(
    () => snapshot.pods.filter((p) => p.isAbnormal).length,
    [snapshot.pods],
  );
  const abnormalDeploysCount = useMemo(
    () => snapshot.deployments.filter((d) => !d.isHealthy).length,
    [snapshot.deployments],
  );
  const abnormalStsCount = useMemo(
    () => snapshot.statefulSets.filter((s) => !s.isHealthy).length,
    [snapshot.statefulSets],
  );
  const abnormalPvcCount = useMemo(
    () => snapshot.pvcs.filter((p) => !p.isBound).length,
    [snapshot.pvcs],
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
        if (!onlyAbnormal && podStatusFilter === 'running' && (p.phase !== 'Running' || p.isAbnormal)) {
          return false;
        }
        if (!onlyAbnormal && podStatusFilter === 'succeeded' && p.phase !== 'Succeeded') {
          return false;
        }
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.namespace.toLowerCase().includes(q) ||
          p.displayStatus.toLowerCase().includes(q) ||
          p.images.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [snapshot.pods, namespaceFilter, onlyAbnormal, podStatusFilter, q],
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

  const filteredStatefulSets = useMemo(
    () =>
      snapshot.statefulSets.filter((s) => {
        if (namespaceFilter !== 'ALL' && s.namespace !== namespaceFilter) return false;
        if (onlyAbnormal && s.isHealthy) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.namespace.toLowerCase().includes(q) ||
          s.serviceName.toLowerCase().includes(q) ||
          s.images.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [snapshot.statefulSets, namespaceFilter, onlyAbnormal, q],
  );

  const filteredCronJobs = useMemo(
    () =>
      snapshot.cronJobs.filter((c) => {
        if (namespaceFilter !== 'ALL' && c.namespace !== namespaceFilter) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.namespace.toLowerCase().includes(q) ||
          c.schedule.toLowerCase().includes(q) ||
          c.images.some((i) => i.toLowerCase().includes(q))
        );
      }),
    [snapshot.cronJobs, namespaceFilter, q],
  );

  const filteredPvcs = useMemo(
    () =>
      snapshot.pvcs.filter((p) => {
        if (namespaceFilter !== 'ALL' && p.namespace !== namespaceFilter) return false;
        if (onlyAbnormal && p.isBound) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.namespace.toLowerCase().includes(q) ||
          p.storageClass.toLowerCase().includes(q) ||
          p.phase.toLowerCase().includes(q)
        );
      }),
    [snapshot.pvcs, namespaceFilter, onlyAbnormal, q],
  );

  const filteredConfigMaps = useMemo(
    () =>
      snapshot.configMaps.filter((c) => {
        if (namespaceFilter !== 'ALL' && c.namespace !== namespaceFilter) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.namespace.toLowerCase().includes(q) ||
          c.keys.some((k) => k.toLowerCase().includes(q))
        );
      }),
    [snapshot.configMaps, namespaceFilter, q],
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

  // 历史事件归档（仅供页面展示，不进入 Agent 上下文）
  useEffect(() => {
    if (subTab !== 'events' || eventsMode === 'live') {
      setArchivedEvents([]);
      setEventsArchiveError(null);
      setEventsArchiveLoading(false);
      return;
    }
    let active = true;
    setEventsArchiveLoading(true);
    setEventsArchiveError(null);
    fetchArchivedEvents({
      range: eventsMode,
      ns: namespaceFilter !== 'ALL' ? namespaceFilter : undefined,
      type: onlyAbnormal ? 'Warning' : undefined,
      q: q || undefined,
      limit: 300,
    })
      .then((list) => {
        if (!active) return;
        setArchivedEvents(
          list.map((e) => ({
            uid: e.uid || e.name || `${e.namespace}-${e.lastTimestamp}`,
            namespace: e.namespace || '',
            type: e.type || 'Normal',
            reason: e.reason || 'Event',
            objectRef: e.object || '-',
            message: e.message || '',
            count: e.count || 1,
            lastTimestamp: e.lastTimestamp || '',
            raw: { metadata: { name: e.uid || '' } } as unknown as K8sEventRow['raw'],
          })),
        );
      })
      .catch((err) => {
        if (!active) return;
        setArchivedEvents([]);
        setEventsArchiveError(err instanceof Error ? err.message : '历史事件归档查询失败');
      })
      .finally(() => {
        if (active) setEventsArchiveLoading(false);
      });
    return () => {
      active = false;
    };
  }, [subTab, eventsMode, namespaceFilter, onlyAbnormal, q]);

  // Keep the open inspector drawer synced with the latest 15s background snapshot
  const liveInspected = useMemo<InspectedResource | null>(() => {
    if (!inspected) return null;
    if (inspected.kind === 'Pod') {
      const fresh = snapshot.pods.find(
        (p) => p.name === inspected.name && p.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, podRow: fresh } : inspected;
    }
    if (inspected.kind === 'Deployment') {
      const fresh = snapshot.deployments.find(
        (d) => d.name === inspected.name && d.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, deploymentRow: fresh } : inspected;
    }
    if (inspected.kind === 'StatefulSet') {
      const fresh = snapshot.statefulSets.find(
        (s) => s.name === inspected.name && s.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, statefulSetRow: fresh } : inspected;
    }
    if (inspected.kind === 'CronJob') {
      const fresh = snapshot.cronJobs.find(
        (c) => c.name === inspected.name && c.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, cronJobRow: fresh } : inspected;
    }
    if (inspected.kind === 'PersistentVolumeClaim') {
      const fresh = snapshot.pvcs.find(
        (p) => p.name === inspected.name && p.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, pvcRow: fresh } : inspected;
    }
    if (inspected.kind === 'ConfigMap') {
      const fresh = snapshot.configMaps.find(
        (c) => c.name === inspected.name && c.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw, configMapRow: fresh } : inspected;
    }
    if (inspected.kind === 'Node') {
      const fresh = snapshot.nodes.find((n) => n.name === inspected.name);
      return fresh ? { ...inspected, raw: fresh.raw } : inspected;
    }
    if (inspected.kind === 'Service' || inspected.kind === 'Ingress') {
      const fresh = snapshot.services.find(
        (s) =>
          s.kind === inspected.kind &&
          s.name === inspected.name &&
          s.namespace === inspected.namespace,
      );
      return fresh ? { ...inspected, raw: fresh.raw } : inspected;
    }
    return inspected;
  }, [inspected, snapshot]);

  const relatedEvents = useMemo(() => {
    if (!liveInspected) return [] as K8sEventRow[];
    return snapshot.events.filter(
      (ev) =>
        (!liveInspected.namespace || ev.namespace === liveInspected.namespace) &&
        ev.objectRef.toLowerCase().includes(liveInspected.name.toLowerCase()),
    );
  }, [liveInspected, snapshot.events]);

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

  const triggerSafeRestart = (kind: 'Deployment' | 'StatefulSet', namespace: string, name: string) => {
    const { prompt, title } = buildRestartWorkloadPrompt(kind, namespace, name);
    setInspected(null);
    onDiagnoseResource(prompt, title, 'auto-ops-agent');
  };

  const triggerSafeScale = (
    kind: 'Deployment' | 'StatefulSet',
    namespace: string,
    name: string,
    currentReplicas: number,
    targetReplicas: number,
  ) => {
    const { prompt, title } = buildScaleWorkloadPrompt(
      kind,
      namespace,
      name,
      currentReplicas,
      targetReplicas,
    );
    setInspected(null);
    onDiagnoseResource(prompt, title, 'auto-ops-agent');
  };

  const triggerSafeDeletePod = (namespace: string, name: string, statusHint?: string) => {
    const { prompt, title } = buildDeletePodPrompt(namespace, name, statusHint);
    setInspected(null);
    onDiagnoseResource(prompt, title, 'auto-ops-agent');
  };

  const tabSpecs: Array<{
    id: ClusterResourceTab;
    label: string;
    fullTitle: string;
    icon: typeof Box;
    count: number;
    warnCount?: number;
  }> = [
    {
      id: 'pods',
      label: 'Pods',
      fullTitle: 'Pods 容器组',
      icon: Box,
      count: snapshot.pods.length,
      warnCount: abnormalPodsCount,
    },
    {
      id: 'deployments',
      label: 'Deploy',
      fullTitle: 'Deployments 无状态工作负载',
      icon: Layers,
      count: snapshot.deployments.length,
      warnCount: abnormalDeploysCount,
    },
    {
      id: 'statefulsets',
      label: 'Stateful',
      fullTitle: 'StatefulSets 有状态工作负载',
      icon: Database,
      count: snapshot.statefulSets.length,
      warnCount: abnormalStsCount,
    },
    {
      id: 'cronjobs',
      label: 'CronJob',
      fullTitle: 'CronJobs 定时任务',
      icon: CalendarClock,
      count: snapshot.cronJobs.length,
    },
    {
      id: 'pvcs',
      label: 'PVC',
      fullTitle: 'PersistentVolumeClaims 存储卷声明',
      icon: HardDrive,
      count: snapshot.pvcs.length,
      warnCount: abnormalPvcCount,
    },
    {
      id: 'configmaps',
      label: 'Config',
      fullTitle: 'ConfigMaps 配置项',
      icon: FileCode2,
      count: snapshot.configMaps.length,
    },
    {
      id: 'network',
      label: 'Services',
      fullTitle: 'Services & Ingress 服务与网关',
      icon: Globe,
      count: snapshot.services.length,
    },
    {
      id: 'nodes',
      label: 'Nodes',
      fullTitle: 'Nodes 集群节点',
      icon: Server,
      count: snapshot.nodes.length,
    },
    {
      id: 'events',
      label: 'Events',
      fullTitle: 'Events 集群事件',
      icon: Bell,
      count: eventsMode === 'live' ? snapshot.events.length : archivedEvents.length,
      warnCount: warningEventsCount,
    },
    {
      id: 'namespaces',
      label: 'Namespaces',
      fullTitle: 'Namespaces 命名空间',
      icon: FolderKanban,
      count: snapshot.namespaces.length,
    },
  ];

  const groupedTabs = [
    tabSpecs.filter((t) => ['pods', 'deployments', 'statefulsets', 'cronjobs'].includes(t.id)),
    tabSpecs.filter((t) => ['pvcs', 'configmaps'].includes(t.id)),
    tabSpecs.filter((t) => ['network', 'nodes', 'events', 'namespaces'].includes(t.id)),
  ];

  const inspectedCleanedRaw = useMemo(() => {
    if (!liveInspected) return null;
    return stripManagedFields(liveInspected.raw);
  }, [liveInspected]);

  const inspectedSpecText = useMemo(() => {
    if (!inspectedCleanedRaw) return '';
    return specFormat === 'yaml'
      ? toYaml(inspectedCleanedRaw)
      : JSON.stringify(inspectedCleanedRaw, null, 2);
  }, [inspectedCleanedRaw, specFormat]);

  const inspectedConfigMapData = useMemo(() => {
    if (!liveInspected || liveInspected.kind !== 'ConfigMap') return [] as Array<[string, string]>;
    const rawData = liveInspected.raw.data;
    if (!rawData || typeof rawData !== 'object') return [];
    return Object.entries(rawData as Record<string, string>);
  }, [liveInspected]);

  const supportsAbnormalFilter =
    subTab === 'pods' ||
    subTab === 'deployments' ||
    subTab === 'statefulsets' ||
    subTab === 'pvcs' ||
    subTab === 'events';

  const hasActivePodFilters =
    namespaceFilter !== 'ALL' || search.trim() !== '' || onlyAbnormal || podStatusFilter !== 'all';

  const resetAllFilters = () => {
    setNamespaceFilter('ALL');
    setSearch('');
    setOnlyAbnormal(false);
    setPodStatusFilter('all');
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-canvas">
      {/* Top Native Toolbar */}
      <div className="relative shrink-0 border-b border-line-subtle bg-surface px-4 py-2.5 sm:px-5">
        {refreshing && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden">
            <div className="ks-refresh-bar h-full w-1/3 bg-gradient-to-r from-transparent via-chart-1 to-transparent" />
          </div>
        )}

        <div className="mx-auto flex max-w-[1480px] flex-col gap-2">
          <div className="flex flex-col gap-2">
            {/* Row 1: 资源切换栏（全宽，无横向滚动；极窄屏自然换行） */}
            <div className="flex w-full flex-wrap items-center gap-0 rounded-lg border border-line-subtle bg-well p-0.5">
              {groupedTabs.map((grp, gi) => (
                <Fragment key={gi}>
                {gi > 0 && <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line-subtle" />}
                {grp.map((t) => {
                const Icon = t.icon;
                const active = subTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    title={t.fullTitle}
                    onClick={() => {
                      setSubTab(t.id);
                      if (t.id !== 'pods') setPodStatusFilter('all');
                    }}
                    className={`ks-tap inline-flex h-10 shrink-0 items-center gap-0.5 rounded-lg border px-1.5 text-sm font-medium whitespace-nowrap transition-colors min-[1400px]:px-3 min-[1400px]:gap-1 ${
                      active
                        ? 'border-line-strong bg-elevated font-semibold text-ink shadow-2xs'
                        : 'border-transparent text-ink-2 hover:bg-chip hover:text-ink'
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-chart-1' : 'text-ink-2'}`} />
                    <span>{t.label}</span>
                    <span className={`rounded px-1 py-0.5 font-mono text-xs font-medium tabular-nums ${active ? 'bg-chip-active text-ink' : 'bg-chip text-ink-2'}`}>
                      {t.count}
                    </span>
                    {t.warnCount !== undefined && t.warnCount > 0 && (
                      <span className="h-1.5 w-1.5 rounded-full bg-err" />
                    )}
                  </button>
                );
                })}
                </Fragment>
              ))}
            </div>

            {/* Row 2: 筛选工具栏（全宽：左筛选 / 右操作，单行对齐） */}
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
              {clusters.length > 1 && onChangeCluster && (
                <select
                  aria-label="切换 Kubernetes 集群"
                  value={clusterId}
                  onChange={(e) => onChangeCluster(e.target.value)}
                  className="h-10 rounded-lg border border-chart-1/50 bg-info-soft px-3 font-mono text-sm font-medium text-info-ink focus:border-chart-1 focus:outline-none"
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
                  className="ks-tap inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition-colors hover:border-chart-1 hover:bg-chip"
                >
                  <Plus className="h-4 w-4 text-chart-1" />
                  <span>接入集群</span>
                </button>
              )}
              {subTab !== 'nodes' && subTab !== 'namespaces' && (
                <select
                  aria-label="筛选命名空间"
                  value={namespaceFilter}
                  onChange={(e) => setNamespaceFilter(e.target.value)}
                  className="h-10 rounded-lg border border-line-strong bg-surface px-3 font-mono text-sm text-ink focus:border-chart-1 focus:outline-none"
                >
                  <option value="ALL">全部命名空间 ({snapshot.namespaces.length})</option>
                  {snapshot.namespaces.map((ns) => (
                    <option key={ns.name} value={ns.name}>
                      {ns.name}
                    </option>
                  ))}
                </select>
              )}

              <div className="relative min-w-0 max-w-[420px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="筛选名称、镜像、键名或原因…"
                  className="h-10 w-full rounded-lg border border-line-strong bg-surface pl-9 pr-8 text-sm text-ink placeholder:text-ink-2 focus:border-chart-1 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="清空搜索词"
                    title="清空搜索词"
                    onClick={() => setSearch('')}
                    className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted transition-colors hover:bg-chip hover:text-ink"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
              {subTab === 'pods' && podStatusFilter !== 'all' && !onlyAbnormal && (
                <button
                  type="button"
                  onClick={() => setPodStatusFilter('all')}
                  title="点击清除状态筛选，查看全部 Pod"
                  className={`ks-tap inline-flex h-10 items-center gap-1 rounded-lg border px-3 text-sm font-medium transition-colors ${
                    podStatusFilter === 'running'
                      ? 'border-ok-line bg-ok-soft text-ok-ink'
                      : 'border-line-strong bg-chip text-ink'
                  }`}
                >
                  <span>{podStatusFilter === 'running' ? '仅运行中' : '仅已完成 Job'}</span>
                  <X className="h-3 w-3 opacity-80" />
                </button>
              )}

              {supportsAbnormalFilter && (
                <button
                  type="button"
                  onClick={() =>
                    setOnlyAbnormal((v) => {
                      const next = !v;
                      if (next) setPodStatusFilter('all');
                      return next;
                    })
                  }
                  className={`ks-tap h-10 rounded-lg border px-3 text-sm font-medium transition-colors ${
                    onlyAbnormal
                      ? 'border-warn-line bg-warn-soft text-warn-ink'
                      : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
                  }`}
                >
                  {subTab === 'events' ? '仅 Warning' : subTab === 'pvcs' ? '仅未绑定' : '仅异常项'}
                </button>
              )}

              {subTab === 'events' && (
                <div className="inline-flex h-10 items-center rounded-lg border border-line-strong bg-surface p-0.5 text-sm">
                  {(['live', '24h', '7d'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEventsMode(m)}
                      className={`ks-tap rounded-md px-3 py-1.5 font-medium transition-colors ${
                        eventsMode === m ? 'bg-cta text-cta-fg' : 'text-ink-2 hover:text-ink'
                      }`}
                    >
                      {m === 'live' ? '实时' : m === '24h' ? '24h' : '7天'}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={refreshing}
                title="立即刷新集群资源列表"
                className="ks-tap inline-flex h-10 w-10 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin text-chart-1' : ''}`} />
              </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Table Viewport */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="mx-auto max-w-[1480px]">
          {snapshot.available && snapshot.degraded && snapshot.degraded.length > 0 && (
            <div className="mb-3 flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft/60 px-3 py-2 text-[12px] text-warn-ink">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                部分资源拉取失败（{snapshot.degraded.join('、')}），下方为其余可用数据；缺失项不代表为空，可点“刷新”重试。
              </span>
            </div>
          )}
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
              hasActiveFilters={hasActivePodFilters}
              onResetFilters={resetAllFilters}
              onInspect={(p, tab) =>
                openInspector(
                  { kind: 'Pod', name: p.name, namespace: p.namespace, raw: p.raw, podRow: p },
                  tab,
                )
              }
              onDiagnose={(p) =>
                triggerAiForResource('Pod', p.name, p.namespace, `状态=${p.displayStatus}, 重启=${p.restarts}`)
              }
              onSafeDelete={(p) => triggerSafeDeletePod(p.namespace, p.name, p.displayStatus)}
            />
          ) : subTab === 'deployments' ? (
            <DeploymentsTable
              deployments={filteredDeployments}
              onInspect={(d, tab) =>
                openInspector(
                  {
                    kind: 'Deployment',
                    name: d.name,
                    namespace: d.namespace,
                    raw: d.raw,
                    deploymentRow: d,
                  },
                  tab,
                )
              }
              onFilterPods={(d) => {
                setNamespaceFilter(d.namespace);
                setSearch(d.name);
                setOnlyAbnormal(false);
                setPodStatusFilter('all');
                setSubTab('pods');
              }}
              onSafeRestart={(d) => triggerSafeRestart('Deployment', d.namespace, d.name)}
              onDiagnose={(d) =>
                triggerAiForResource(
                  'Deployment',
                  d.name,
                  d.namespace,
                  `就绪=${d.ready}/${d.desired}, 镜像=${d.images.join(',')}`,
                )
              }
            />
          ) : subTab === 'statefulsets' ? (
            <StatefulSetsTable
              items={filteredStatefulSets}
              onInspect={(s, tab) =>
                openInspector(
                  {
                    kind: 'StatefulSet',
                    name: s.name,
                    namespace: s.namespace,
                    raw: s.raw,
                    statefulSetRow: s,
                  },
                  tab,
                )
              }
              onFilterPods={(s) => {
                setNamespaceFilter(s.namespace);
                setSearch(s.name);
                setOnlyAbnormal(false);
                setPodStatusFilter('all');
                setSubTab('pods');
              }}
              onSafeRestart={(s) => triggerSafeRestart('StatefulSet', s.namespace, s.name)}
              onDiagnose={(s) =>
                triggerAiForResource(
                  'StatefulSet',
                  s.name,
                  s.namespace,
                  `就绪=${s.ready}/${s.desired}, Service=${s.serviceName}`,
                )
              }
            />
          ) : subTab === 'cronjobs' ? (
            <CronJobsTable
              items={filteredCronJobs}
              onInspect={(c, tab) =>
                openInspector(
                  {
                    kind: 'CronJob',
                    name: c.name,
                    namespace: c.namespace,
                    raw: c.raw,
                    cronJobRow: c,
                  },
                  tab,
                )
              }
              onDiagnose={(c) =>
                triggerAiForResource(
                  'CronJob',
                  c.name,
                  c.namespace,
                  `调度=${c.schedule}, 暂停=${c.suspend}`,
                )
              }
            />
          ) : subTab === 'pvcs' ? (
            <PvcsTable
              items={filteredPvcs}
              onInspect={(p, tab) =>
                openInspector(
                  {
                    kind: 'PersistentVolumeClaim',
                    name: p.name,
                    namespace: p.namespace,
                    raw: p.raw,
                    pvcRow: p,
                  },
                  tab,
                )
              }
              onDiagnose={(p) =>
                triggerAiForResource(
                  'PersistentVolumeClaim',
                  p.name,
                  p.namespace,
                  `状态=${p.phase}, 容量=${p.capacity}, StorageClass=${p.storageClass}`,
                )
              }
            />
          ) : subTab === 'configmaps' ? (
            <ConfigMapsTable
              items={filteredConfigMaps}
              onInspect={(c, tab) =>
                openInspector(
                  {
                    kind: 'ConfigMap',
                    name: c.name,
                    namespace: c.namespace,
                    raw: c.raw,
                    configMapRow: c,
                  },
                  tab,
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
            <div className="space-y-3">
              {eventsMode !== 'live' && eventsArchiveError && (
                <div className="flex items-start gap-2 rounded-lg border border-err-line bg-err-soft px-3 py-2 text-[12px] text-err-ink">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>历史事件归档查询失败：{eventsArchiveError}（已回退为空，可切回“实时”）</span>
                </div>
              )}
              {eventsMode !== 'live' && eventsArchiveLoading && (
                <div className="flex items-center gap-2 text-[12px] text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
                  <span>正在读取历史事件归档…</span>
                </div>
              )}
              <EventsList
                events={eventsMode === 'live' ? filteredEvents : archivedEvents}
                onDiagnose={(ev) =>
                  triggerAiForResource(
                    ev.objectRef,
                    '',
                    ev.namespace,
                    `${ev.reason}: ${ev.message.slice(0, 120)}`,
                  )
                }
              />
            </div>
          ) : (
            <NamespacesGrid
              namespaces={snapshot.namespaces}
              counts={nsSummaryCounts}
              onSelectNamespace={(ns) => {
                setNamespaceFilter(ns);
                setSearch('');
                setOnlyAbnormal(false);
                setPodStatusFilter('all');
                setSubTab('pods');
              }}
            />
          )}
        </div>
      </div>

      {/* Native Slide-Over Resource Inspector Drawer */}
      {liveInspected && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspected(null);
          }}
        >
          <div className="flex h-full w-full max-w-[720px] flex-col border-l border-line bg-elevated shadow-2xl animate-fade-in">
            {/* Drawer Header */}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line-subtle px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-2">
                    {liveInspected.kind}
                  </span>
                  {liveInspected.namespace && (
                    <span className="font-mono text-[11.5px] text-muted">
                      {liveInspected.namespace}
                    </span>
                  )}
                </div>
                <h3 className="mt-1 truncate font-mono text-[14.5px] font-semibold text-ink">
                  {liveInspected.name}
                </h3>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = liveInspected;
                    setInspected(null);
                    triggerAiForResource(target.kind, target.name, target.namespace);
                  }}
                  className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3 py-1.5 text-[12px] font-semibold text-cta-fg hover:bg-cta-hover"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>AI 诊断</span>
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
            <div className="sticky top-0 z-10 flex shrink-0 items-center gap-1 border-b border-line-subtle bg-well px-5 py-2">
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
                <span>
                  概览{relatedEvents.length > 0 ? ` (${relatedEvents.length})` : ''}
                </span>
              </button>

              {liveInspected.kind === 'Pod' && liveInspected.namespace && (
                <button
                  type="button"
                  onClick={() => setDrawerTab('logs')}
                  className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium ${
                    drawerTab === 'logs'
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>日志</span>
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
                <span>YAML / JSON</span>
              </button>
            </div>

            {/* Drawer Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {drawerTab === 'overview' ? (
                <div className="space-y-4">
                  {/* Safe Quick Actions (AI HITL Approval Gated) */}
                  {liveInspected.namespace &&
                    (liveInspected.kind === 'Deployment' ||
                      liveInspected.kind === 'StatefulSet' ||
                      liveInspected.kind === 'Pod') && (() => {
                      const currentDesired =
                        liveInspected.deploymentRow?.desired ??
                        liveInspected.statefulSetRow?.desired ??
                        1;
                      const scaleUnchanged = scaleDraft === currentDesired;
                      return (
                        <div className="rounded-xl border border-line-subtle bg-well/65 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink">
                              <ShieldCheck className="h-3.5 w-3.5 text-ok" />
                              <span>安全快捷运维</span>
                              <span className="rounded bg-chip px-1.5 py-px text-[10px] font-normal text-muted">
                                由 AI 走人工审批门控执行
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {(liveInspected.kind === 'Deployment' ||
                                liveInspected.kind === 'StatefulSet') && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      triggerSafeRestart(
                                        liveInspected.kind as 'Deployment' | 'StatefulSet',
                                        liveInspected.namespace!,
                                        liveInspected.name,
                                      )
                                    }
                                    className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-[11.5px] font-medium text-ink hover:border-line-strong"
                                  >
                                    <RotateCcw className="h-3 w-3 text-chart-1" />
                                    <span>滚动重启</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setShowScaleBox((v) => !v)}
                                    className={`ks-tap inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium ${
                                      showScaleBox
                                        ? 'border-info-line bg-info-soft text-info-ink'
                                        : 'border-line bg-surface text-ink hover:border-line-strong'
                                    }`}
                                  >
                                    <SlidersHorizontal className="h-3 w-3" />
                                    <span>调整副本数</span>
                                  </button>
                                </>
                              )}

                              {liveInspected.kind === 'Pod' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    triggerSafeDeletePod(
                                      liveInspected.namespace!,
                                      liveInspected.name,
                                      liveInspected.podRow?.displayStatus,
                                    )
                                  }
                                  className="ks-tap inline-flex items-center gap-1 rounded-lg border border-err-line bg-err-soft/75 px-2.5 py-1 text-[11.5px] font-medium text-err-ink hover:bg-err-soft"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>删除 / 重建卡死 Pod</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {showScaleBox &&
                            (liveInspected.kind === 'Deployment' ||
                              liveInspected.kind === 'StatefulSet') && (
                              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle pt-2.5">
                                <div className="flex items-center gap-2 text-[11.5px] text-ink-2">
                                  <span>目标副本数：</span>
                                  <div className="inline-flex items-center rounded-lg border border-line bg-surface">
                                    <button
                                      type="button"
                                      onClick={() => setScaleDraft((v) => Math.max(0, v - 1))}
                                      aria-label="减少副本"
                                      className="px-2 py-1 text-muted hover:text-ink"
                                    >
                                      <Minus className="h-3 w-3" />
                                    </button>
                                    <input
                                      type="number"
                                      min={0}
                                      max={100}
                                      value={scaleDraft}
                                      onChange={(e) =>
                                        setScaleDraft(
                                          Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                        )
                                      }
                                      className="w-12 bg-transparent text-center font-mono text-[12px] font-semibold text-ink focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setScaleDraft((v) => Math.min(100, v + 1))}
                                      aria-label="增加副本"
                                      className="px-2 py-1 text-muted hover:text-ink"
                                    >
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                  <span className="font-mono text-[11px] text-muted">
                                    (当前 {currentDesired})
                                  </span>
                                </div>

                                <button
                                  type="button"
                                  disabled={scaleUnchanged}
                                  title={
                                    scaleUnchanged
                                      ? '目标副本数与当前一致，请先增减数值'
                                      : `将副本数从 ${currentDesired} 调整为 ${scaleDraft}`
                                  }
                                  onClick={() =>
                                    triggerSafeScale(
                                      liveInspected.kind as 'Deployment' | 'StatefulSet',
                                      liveInspected.namespace!,
                                      liveInspected.name,
                                      currentDesired,
                                      scaleDraft,
                                    )
                                  }
                                  className="ks-tap rounded-lg bg-cta px-3 py-1 text-[11.5px] font-medium text-cta-fg hover:bg-cta-hover disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  {scaleUnchanged
                                    ? `当前已是 ${currentDesired} 副本`
                                    : `发起审批调整为 ${scaleDraft} 副本`}
                                </button>
                              </div>
                            )}
                        </div>
                      );
                    })()}

                  {/* Metadata Grid */}
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-line-subtle bg-surface p-3.5 text-[12px]">
                    <div>
                      <div className="text-[11px] text-muted">创建时间</div>
                      <div className="mt-0.5 font-mono text-ink">
                        {formatK8sAge(liveInspected.raw.metadata.creationTimestamp)} 前
                      </div>
                    </div>

                    {liveInspected.podRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">当前状态</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.podRow.displayStatus} ({liveInspected.podRow.readyCount}/
                            {liveInspected.podRow.totalContainers})
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">Pod IP / 节点</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {liveInspected.podRow.podIP} · {liveInspected.podRow.nodeName}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">容器镜像</div>
                          <div
                            className="mt-0.5 truncate font-mono text-ink"
                            title={liveInspected.podRow.images.join(', ')}
                          >
                            {liveInspected.podRow.images.join(', ') || '-'}
                          </div>
                        </div>
                      </>
                    )}

                    {liveInspected.deploymentRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">副本状态</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.deploymentRow.ready}/{liveInspected.deploymentRow.desired} Ready
                            （更新 {liveInspected.deploymentRow.updated}）
                          </div>
                        </div>
                        <div className="col-span-2">
                          <div className="text-[11px] text-muted">容器镜像</div>
                          <div className="mt-0.5 truncate font-mono text-ink">
                            {liveInspected.deploymentRow.images.join(', ') || '-'}
                          </div>
                        </div>
                      </>
                    )}

                    {liveInspected.statefulSetRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">副本状态</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.statefulSetRow.ready}/{liveInspected.statefulSetRow.desired} Ready
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">Headless Service</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {liveInspected.statefulSetRow.serviceName}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">容器镜像</div>
                          <div className="mt-0.5 truncate font-mono text-ink">
                            {liveInspected.statefulSetRow.images.join(', ') || '-'}
                          </div>
                        </div>
                      </>
                    )}

                    {liveInspected.cronJobRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">Cron 调度表达式</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.cronJobRow.schedule}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">状态 / 活跃任务</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {liveInspected.cronJobRow.suspend ? '已暂停' : '启用中'} · 活跃{' '}
                            {liveInspected.cronJobRow.activeCount}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">上次调度</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {liveInspected.cronJobRow.lastScheduleTime
                              ? `${formatK8sAge(liveInspected.cronJobRow.lastScheduleTime)} 前`
                              : '尚未调度'}
                          </div>
                        </div>
                      </>
                    )}

                    {liveInspected.pvcRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">绑定状态 / 容量</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.pvcRow.phase} · {liveInspected.pvcRow.capacity}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">StorageClass</div>
                          <div className="mt-0.5 font-mono text-ink">
                            {liveInspected.pvcRow.storageClass}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted">访问模式 / 卷名</div>
                          <div className="mt-0.5 truncate font-mono text-ink">
                            {liveInspected.pvcRow.accessModes.join(', ') || '-'} ·{' '}
                            {liveInspected.pvcRow.volumeName}
                          </div>
                        </div>
                      </>
                    )}

                    {liveInspected.configMapRow && (
                      <>
                        <div>
                          <div className="text-[11px] text-muted">配置条目数 / 体积</div>
                          <div className="mt-0.5 font-mono font-semibold text-ink">
                            {liveInspected.configMapRow.dataCount} 项 ·{' '}
                            {formatBytesSize(liveInspected.configMapRow.totalBytes)}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Embedded 1h CPU & Memory History Trend Charts for Pod / Deployment / StatefulSet */}
                  {liveInspected.namespace &&
                    (liveInspected.kind === 'Pod' ||
                      liveInspected.kind === 'Deployment' ||
                      liveInspected.kind === 'StatefulSet') && (
                      <WorkloadMetricsCard
                        key={`${clusterId}/${liveInspected.kind}/${liveInspected.namespace}/${liveInspected.name}`}
                        clusterId={clusterId}
                        kind={liveInspected.kind}
                        namespace={liveInspected.namespace}
                        name={liveInspected.name}
                      />
                    )}

                  {/* ConfigMap Data Preview */}
                  {liveInspected.kind === 'ConfigMap' && (
                    <div>
                      <div className="mb-2 text-[11.5px] font-semibold text-ink-2">
                        配置数据 Data ({inspectedConfigMapData.length} 项)
                      </div>
                      {inspectedConfigMapData.length === 0 ? (
                        <div className="rounded-xl border border-line-subtle bg-well/60 px-3.5 py-4 text-[12px] text-muted">
                          该 ConfigMap 不包含文本数据条目。
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {inspectedConfigMapData.map(([k, val]) => (
                            <div
                              key={k}
                              className="overflow-hidden rounded-xl border border-line-subtle bg-surface"
                            >
                              <div className="flex items-center justify-between border-b border-line-subtle bg-well/60 px-3 py-1.5">
                                <span className="font-mono text-[11.5px] font-semibold text-ink">
                                  {k}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void copyToClipboard(val).then((ok) => {
                                      if (ok) {
                                        setCopiedCmKey(k);
                                        window.setTimeout(() => setCopiedCmKey(null), 1500);
                                      }
                                    });
                                  }}
                                  className="ks-tap inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted hover:bg-chip hover:text-ink"
                                >
                                  {copiedCmKey === k ? (
                                    <Check className="h-3 w-3 text-ok" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  <span>{copiedCmKey === k ? '已复制' : '复制值'}</span>
                                </button>
                              </div>
                              <pre className="max-h-52 overflow-auto bg-code p-3 font-mono text-[11px] leading-relaxed text-ink-2 whitespace-pre-wrap break-all">
                                {val}
                              </pre>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Labels */}
                  {liveInspected.raw.metadata.labels &&
                    Object.keys(liveInspected.raw.metadata.labels).length > 0 && (
                      <div>
                        <div className="mb-1.5 text-[11.5px] font-semibold text-ink-2">
                          标签 Labels
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(liveInspected.raw.metadata.labels).map(([k, v]) => (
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
              ) : drawerTab === 'logs' && liveInspected.kind === 'Pod' && liveInspected.namespace ? (
                <PodLogsDrawerTab
                  key={`${clusterId}/${liveInspected.namespace}/${liveInspected.name}`}
                  clusterId={clusterId}
                  namespace={liveInspected.namespace}
                  podName={liveInspected.name}
                  containers={liveInspected.podRow?.containers || []}
                  restarts={liveInspected.podRow?.restarts || 0}
                />
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="inline-flex rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]">
                        <button
                          type="button"
                          onClick={() => setSpecFormat('yaml')}
                          className={`ks-tap rounded-md px-2.5 py-0.5 font-mono font-medium transition-colors ${
                            specFormat === 'yaml'
                              ? 'bg-surface text-ink shadow-2xs'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          YAML
                        </button>
                        <button
                          type="button"
                          onClick={() => setSpecFormat('json')}
                          className={`ks-tap rounded-md px-2.5 py-0.5 font-mono font-medium transition-colors ${
                            specFormat === 'json'
                              ? 'bg-surface text-ink shadow-2xs'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          JSON
                        </button>
                      </div>
                      <span className="text-[11px] text-muted">
                        已自动隐藏冗余 managedFields 字段
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void copyToClipboard(inspectedSpecText).then((ok) => {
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
                      <span>{copiedSpec ? '已复制' : `复制 ${specFormat.toUpperCase()}`}</span>
                    </button>
                  </div>

                  <CodeHighlightView code={inspectedSpecText} format={specFormat} />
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
  hasActiveFilters,
  onResetFilters,
  onInspect,
  onDiagnose,
  onSafeDelete,
}: {
  pods: K8sPodRow[];
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  onInspect: (pod: K8sPodRow, tab: 'overview' | 'logs' | 'spec') => void;
  onDiagnose: (pod: K8sPodRow) => void;
  onSafeDelete: (pod: K8sPodRow) => void;
}) {
  if (pods.length === 0) {
    return (
      <div className="ks-card flex flex-col items-center justify-center gap-3 rounded-xl py-16 text-center text-[13px] text-muted">
        <span>当前筛选条件下暂无匹配的 Pod</span>
        {hasActiveFilters && onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>重置筛选条件</span>
          </button>
        )}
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
                    {p.isAbnormal && (
                      <button
                        type="button"
                        onClick={() => onSafeDelete(p)}
                        title="通过 AI 审批门控安全删除卡死 Pod 以触发重建"
                        className="ks-tap rounded-md border border-err-line bg-err-soft/75 px-2 py-1 text-[11px] font-medium text-err-ink hover:bg-err-soft"
                      >
                        重建
                      </button>
                    )}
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
  onSafeRestart,
  onDiagnose,
}: {
  deployments: K8sDeploymentRow[];
  onInspect: (d: K8sDeploymentRow, tab: 'overview' | 'spec') => void;
  onFilterPods: (d: K8sDeploymentRow) => void;
  onSafeRestart: (d: K8sDeploymentRow) => void;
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
                      onClick={() => onSafeRestart(d)}
                      title="经 AI 审批门控触发滚动重启"
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      重启
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(d, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      YAML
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

function StatefulSetsTable({
  items,
  onInspect,
  onFilterPods,
  onSafeRestart,
  onDiagnose,
}: {
  items: K8sStatefulSetRow[];
  onInspect: (s: K8sStatefulSetRow, tab: 'overview' | 'spec') => void;
  onFilterPods: (s: K8sStatefulSetRow) => void;
  onSafeRestart: (s: K8sStatefulSetRow) => void;
  onDiagnose: (s: K8sStatefulSetRow) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前筛选条件下暂无 StatefulSet
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">命名空间 / StatefulSet</th>
              <th className="px-3 py-2.5">副本状态</th>
              <th className="hidden px-3 py-2.5 md:table-cell">Service / 镜像</th>
              <th className="px-3 py-2.5">存活</th>
              <th className="px-4 py-2.5 text-right">快捷操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {items.map((s) => (
              <tr
                key={s.uid}
                onClick={() => onInspect(s, 'overview')}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {s.namespace}
                    </span>
                    <span className="font-mono font-medium text-ink">{s.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                      s.isHealthy
                        ? 'border-ok-line bg-ok-soft text-ok-ink'
                        : 'border-warn-line bg-warn-soft text-warn-ink'
                    }`}
                  >
                    {s.ready}/{s.desired} Ready
                  </span>
                </td>
                <td className="hidden max-w-[280px] truncate px-3 py-2.5 font-mono text-[11.5px] text-muted md:table-cell">
                  {s.serviceName} · {s.images.map(shortImage).join(', ') || '-'}
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {formatK8sAge(s.createdAt)}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onFilterPods(s)}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      关联 Pod
                    </button>
                    <button
                      type="button"
                      onClick={() => onSafeRestart(s)}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      重启
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(s, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      YAML
                    </button>
                    <button
                      type="button"
                      onClick={() => onDiagnose(s)}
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

function CronJobsTable({
  items,
  onInspect,
  onDiagnose,
}: {
  items: K8sCronJobRow[];
  onInspect: (c: K8sCronJobRow, tab: 'overview' | 'spec') => void;
  onDiagnose: (c: K8sCronJobRow) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前筛选条件下暂无 CronJob
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">命名空间 / CronJob</th>
              <th className="px-3 py-2.5">调度表达式</th>
              <th className="px-3 py-2.5">状态 / 活跃</th>
              <th className="px-3 py-2.5">上次调度</th>
              <th className="px-4 py-2.5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {items.map((c) => (
              <tr
                key={c.uid}
                onClick={() => onInspect(c, 'overview')}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {c.namespace}
                    </span>
                    <span className="font-mono font-medium text-ink">{c.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-[12px] text-ink-2">{c.schedule}</td>
                <td className="px-3 py-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                      c.suspend
                        ? 'border-warn-line bg-warn-soft text-warn-ink'
                        : 'border-ok-line bg-ok-soft text-ok-ink'
                    }`}
                  >
                    {c.suspend ? 'Suspended' : 'Active'} ({c.activeCount})
                  </span>
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {c.lastScheduleTime ? `${formatK8sAge(c.lastScheduleTime)} 前` : '尚未触发'}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onInspect(c, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                    >
                      YAML
                    </button>
                    <button
                      type="button"
                      onClick={() => onDiagnose(c)}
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

function PvcsTable({
  items,
  onInspect,
  onDiagnose,
}: {
  items: K8sPvcRow[];
  onInspect: (p: K8sPvcRow, tab: 'overview' | 'spec') => void;
  onDiagnose: (p: K8sPvcRow) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前筛选条件下暂无持久卷声明 (PVC)
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">命名空间 / PVC</th>
              <th className="px-3 py-2.5">状态</th>
              <th className="px-3 py-2.5">容量</th>
              <th className="hidden px-3 py-2.5 md:table-cell">StorageClass / 访问模式</th>
              <th className="px-3 py-2.5">存活</th>
              <th className="px-4 py-2.5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {items.map((p) => (
              <tr
                key={p.uid}
                onClick={() => onInspect(p, 'overview')}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {p.namespace}
                    </span>
                    <span className="font-mono font-medium text-ink">{p.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                      p.isBound
                        ? 'border-ok-line bg-ok-soft text-ok-ink'
                        : 'border-warn-line bg-warn-soft text-warn-ink'
                    }`}
                  >
                    {p.phase}
                  </span>
                </td>
                <td className="px-3 py-2.5 font-mono text-[12px] font-medium tabular-nums text-ink">
                  {p.capacity}
                </td>
                <td className="hidden px-3 py-2.5 font-mono text-[11.5px] text-muted md:table-cell">
                  {p.storageClass} · {p.accessModes.join(', ') || '-'}
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {formatK8sAge(p.createdAt)}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onInspect(p, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                    >
                      YAML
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

function ConfigMapsTable({
  items,
  onInspect,
}: {
  items: K8sConfigMapRow[];
  onInspect: (c: K8sConfigMapRow, tab: 'overview' | 'spec') => void;
}) {
  if (items.length === 0) {
    return (
      <div className="ks-card rounded-xl py-16 text-center text-[13px] text-muted">
        当前筛选条件下暂无 ConfigMap
      </div>
    );
  }
  return (
    <div className="ks-card overflow-hidden rounded-xl">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-line-subtle bg-well/60 text-[11px] font-medium text-muted">
              <th className="px-4 py-2.5">命名空间 / ConfigMap</th>
              <th className="px-3 py-2.5">键数 / 大小</th>
              <th className="hidden px-3 py-2.5 md:table-cell">包含配置键</th>
              <th className="px-3 py-2.5">存活</th>
              <th className="px-4 py-2.5 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {items.map((c) => (
              <tr
                key={c.uid}
                onClick={() => onInspect(c, 'overview')}
                className="cursor-pointer transition-colors hover:bg-surface-hover"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted">
                      {c.namespace}
                    </span>
                    <span className="font-mono font-medium text-ink">{c.name}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-ink-2">
                  {c.dataCount} 项 · {formatBytesSize(c.totalBytes)}
                </td>
                <td
                  className="hidden max-w-[320px] truncate px-3 py-2.5 font-mono text-[11.5px] text-muted md:table-cell"
                  title={c.keys.join(', ')}
                >
                  {c.keys.slice(0, 4).join(', ') || '(空)'}
                  {c.keys.length > 4 ? ` +${c.keys.length - 4}` : ''}
                </td>
                <td className="px-3 py-2.5 font-mono text-[11.5px] tabular-nums text-muted">
                  {formatK8sAge(c.createdAt)}
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <div
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onInspect(c, 'overview')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                    >
                      查看数据
                    </button>
                    <button
                      type="button"
                      onClick={() => onInspect(c, 'spec')}
                      className="ks-tap rounded-md border border-line-subtle bg-surface px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                    >
                      YAML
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
                    YAML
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
