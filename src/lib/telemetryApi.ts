import type {
  ClusterTelemetry,
  DispatchedAlertRecord,
  NamespacePodStat,
  NodeTelemetryItem,
  PodPhaseCounts,
  PodResourceHotspot,
  PromAlert,
  TelemetryRangeSeries,
  TimeRangeMinutes,
  TimeSeriesPoint,
} from '../types/kagent';
import { DEFAULT_CLUSTER_ID, scopePromqlToCluster } from './clusterRegistry.ts';
import { assembleNodeTelemetry, buildNodeInstanceMatcher } from './nodeTelemetry.ts';

interface PromScalarResult {
  ok: boolean;
  value: number | null;
}

interface PromVectorItem {
  metric: Record<string, string>;
  value: [number, string];
}

async function promQuery(
  query: string,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<PromScalarResult> {
  const scoped = scopePromqlToCluster(query, clusterId);
  try {
    const res = await fetch(`/prom/api/v1/query?query=${encodeURIComponent(scoped)}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { ok: false, value: null };
    const json = await res.json();
    if (json?.status !== 'success') return { ok: false, value: null };
    const val = json?.data?.result?.[0]?.value?.[1];
    if (val === undefined || val === null) return { ok: true, value: null };
    const n = Number(val);
    return { ok: true, value: Number.isFinite(n) ? n : null };
  } catch {
    return { ok: false, value: null };
  }
}

async function promVectorQuery(
  query: string,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<{ ok: boolean; items: PromVectorItem[] }> {
  const scoped = scopePromqlToCluster(query, clusterId);
  try {
    const res = await fetch(`/prom/api/v1/query?query=${encodeURIComponent(scoped)}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { ok: false, items: [] };
    const json = await res.json();
    if (json?.status !== 'success') return { ok: false, items: [] };
    const list = json?.data?.result;
    return {
      ok: true,
      items: Array.isArray(list) ? (list as PromVectorItem[]) : [],
    };
  } catch {
    return { ok: false, items: [] };
  }
}

async function promRangeQuery(
  query: string,
  startSec: number,
  endSec: number,
  stepSec: number,
  scale = 1,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<TimeSeriesPoint[]> {
  const scoped = scopePromqlToCluster(query, clusterId);
  try {
    const params = new URLSearchParams({
      query: scoped,
      start: String(startSec),
      end: String(endSec),
      step: String(stepSec),
    });
    const res = await fetch(`/prom/api/v1/query_range?${params.toString()}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const values = json?.data?.result?.[0]?.values;
    if (!Array.isArray(values)) return [];
    const points: TimeSeriesPoint[] = [];
    for (const pair of values) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const ts = Number(pair[0]);
      const v = Number(pair[1]);
      if (Number.isFinite(ts) && Number.isFinite(v)) {
        points.push({ ts, value: Math.max(0, v * scale) });
      }
    }
    return points;
  } catch {
    return [];
  }
}

async function fetchPromAlerts(): Promise<{ ok: boolean; alerts: PromAlert[] }> {
  try {
    const res = await fetch('/prom/api/v1/alerts', {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { ok: false, alerts: [] };
    const json = await res.json();
    const list = json?.data?.alerts;
    return {
      ok: true,
      alerts: Array.isArray(list) ? list : [],
    };
  } catch {
    return { ok: false, alerts: [] };
  }
}

async function fetchDispatchedAlerts(): Promise<{ ok: boolean; alerts: DispatchedAlertRecord[] }> {
  try {
    const res = await fetch('/dispatcher/alerts', {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { ok: false, alerts: [] };
    const json = await res.json();
    const list = json?.alerts;
    return {
      ok: true,
      alerts: Array.isArray(list) ? list : [],
    };
  } catch {
    return { ok: false, alerts: [] };
  }
}

export async function fetchClusterTelemetry(
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<ClusterTelemetry> {
  const c = (clusterId || DEFAULT_CLUSTER_ID).trim() || DEFAULT_CLUSTER_ID;
  const [
    nodeInfoVec,
    nodeRolesVec,
    nodeCondsVec,
    nodeAllocVec,
    nodeCpuPctVec,
    nodeCpuCoresVec,
    nodeMemTotalVec,
    nodeMemAvailVec,
    nodeDiskSizeVec,
    nodeDiskAvailVec,
    nodeLoad1Vec,
    nodeNetRxVec,
    nodeNetTxVec,
    nodePodCountVec,
    nodeMemReqVec,
    podsPhaseVec,
    podsNotReadyRunningRes,
    restarts1hRes,
    nsVec,
    deployTotalRes,
    deployUnavailRes,
    topCpuVec,
    topMemVec,
    promAlertRes,
    dispatcherRes,
  ] = await Promise.all([
    promVectorQuery('kube_node_info', c),
    promVectorQuery('kube_node_role', c),
    promVectorQuery('kube_node_status_condition{status="true"}', c),
    promVectorQuery('kube_node_status_allocatable{resource=~"cpu|memory|pods"}', c),
    promVectorQuery('100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)', c),
    promVectorQuery('count by (instance) (node_cpu_seconds_total{mode="idle"})', c),
    promVectorQuery('node_memory_MemTotal_bytes', c),
    promVectorQuery('node_memory_MemAvailable_bytes', c),
    promVectorQuery('sum by (instance) (node_filesystem_size_bytes{mountpoint="/",fstype!="tmpfs"})', c),
    promVectorQuery('sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",fstype!="tmpfs"})', c),
    promVectorQuery('node_load1', c),
    promVectorQuery('sum by (instance) (rate(node_network_receive_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[2m]))', c),
    promVectorQuery('sum by (instance) (rate(node_network_transmit_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[2m]))', c),
    promVectorQuery('count by (node) (kube_pod_info)', c),
    promVectorQuery('sum by (node) (kube_pod_container_resource_requests{resource="memory"})', c),
    promVectorQuery('sum by (phase) (kube_pod_status_phase)', c),
    promQuery(
      'count(kube_pod_status_phase{phase="Running"} == 1 and on(namespace,pod) kube_pod_status_ready{condition="false"} == 1)',
      c,
    ),
    promQuery('round(sum(increase(kube_pod_container_status_restarts_total[1h])))', c),
    promVectorQuery('count by (namespace) (kube_pod_info)', c),
    promQuery('count(kube_deployment_status_replicas_available)', c),
    promQuery('sum(kube_deployment_status_replicas_unavailable)', c),
    promVectorQuery(
      'topk(15, sum by (namespace,pod,node) (rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m])))',
      c,
    ),
    promVectorQuery(
      'topk(15, sum by (namespace,pod,node) (container_memory_working_set_bytes{container!="",container!="POD"}))',
      c,
    ),
    fetchPromAlerts(),
    c === DEFAULT_CLUSTER_ID ? fetchDispatchedAlerts() : Promise.resolve({ ok: true, alerts: [] }),
  ]);

  const nodes = assembleNodeTelemetry({
    nodeInfo: nodeInfoVec.items,
    nodeRoles: nodeRolesVec.items,
    nodeConditions: nodeCondsVec.items,
    nodeAllocatable: nodeAllocVec.items,
    nodeCpuPercent: nodeCpuPctVec.items,
    nodeCpuCoresTotal: nodeCpuCoresVec.items,
    nodeMemTotal: nodeMemTotalVec.items,
    nodeMemAvailable: nodeMemAvailVec.items,
    nodeDiskSize: nodeDiskSizeVec.items,
    nodeDiskAvail: nodeDiskAvailVec.items,
    nodeLoad1: nodeLoad1Vec.items,
    nodeNetRx: nodeNetRxVec.items,
    nodeNetTx: nodeNetTxVec.items,
    nodePodCounts: nodePodCountVec.items,
    nodeMemRequests: nodeMemReqVec.items,
  });

  const podPhases: PodPhaseCounts = {
    Running: 0,
    Succeeded: 0,
    Pending: 0,
    Failed: 0,
    Unknown: 0,
  };
  for (const item of podsPhaseVec.items) {
    const ph = item.metric.phase as keyof PodPhaseCounts | undefined;
    const v = Number(item.value?.[1] ?? 0);
    if (ph && ph in podPhases && Number.isFinite(v)) {
      podPhases[ph] = v;
    }
  }

  const namespacePods: NamespacePodStat[] = nsVec.items
    .map((it) => ({
      namespace: it.metric.namespace || 'default',
      count: Number(it.value?.[1] ?? 0) || 0,
    }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);

  const parseHotspots = (items: PromVectorItem[]): PodResourceHotspot[] =>
    items
      .map((it) => ({
        namespace: it.metric.namespace || 'default',
        pod: it.metric.pod || 'unknown',
        node: it.metric.node || undefined,
        value: Number(it.value?.[1] ?? 0) || 0,
      }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);

  const promAvailable =
    promAlertRes.ok || nodeInfoVec.ok || podsPhaseVec.ok || nodeCpuPctVec.ok;

  const pendingFailed = podPhases.Pending + podPhases.Failed + podPhases.Unknown;
  const podsAbnormal =
    podsPhaseVec.ok || podsNotReadyRunningRes.ok
      ? pendingFailed + (podsNotReadyRunningRes.value ?? 0)
      : null;

  // Cluster-wide aggregates derived cleanly from per-node telemetry
  const nodesTotal = nodeInfoVec.ok ? nodes.length : null;
  const nodesReady = nodeInfoVec.ok ? nodes.filter((n) => n.ready).length : null;

  const validLoads = nodes.map((n) => n.load1).filter((v): v is number => v !== null);
  const nodeLoad1 =
    validLoads.length > 0 ? validLoads.reduce((a, b) => a + b, 0) / validLoads.length : null;

  const cpuNodes = nodes.filter((n) => n.cpuPercent !== null);
  const cpuCoresTotalRaw = nodes.reduce((s, n) => s + (n.cpuCoresTotal ?? 0), 0);
  const cpuCoresUsedRaw = nodes.reduce((s, n) => s + (n.cpuCoresUsed ?? 0), 0);
  const cpuCoresTotal = cpuCoresTotalRaw > 0 ? cpuCoresTotalRaw : null;
  const cpuCoresUsed = cpuCoresTotal !== null && cpuNodes.length > 0 ? cpuCoresUsedRaw : null;
  const cpuPercent =
    cpuCoresTotal !== null && cpuCoresUsed !== null
      ? Math.min(100, Math.max(0, (cpuCoresUsed / cpuCoresTotal) * 100))
      : cpuNodes.length > 0
        ? cpuNodes.reduce((s, n) => s + (n.cpuPercent ?? 0), 0) / cpuNodes.length
        : null;

  const memTotalRaw = nodes.reduce((s, n) => s + (n.memoryTotalBytes ?? 0), 0);
  const memUsedRaw = nodes.reduce((s, n) => s + (n.memoryUsedBytes ?? 0), 0);
  const memoryTotalBytes = memTotalRaw > 0 ? memTotalRaw : null;
  const memoryUsedBytes = memoryTotalBytes !== null ? memUsedRaw : null;
  const memoryPercent =
    memoryTotalBytes !== null && memoryUsedBytes !== null
      ? Math.min(100, Math.max(0, (memoryUsedBytes / memoryTotalBytes) * 100))
      : null;

  const diskTotalRaw = nodes.reduce((s, n) => s + (n.diskTotalBytes ?? 0), 0);
  const diskUsedRaw = nodes.reduce((s, n) => s + (n.diskUsedBytes ?? 0), 0);
  const diskTotalBytes = diskTotalRaw > 0 ? diskTotalRaw : null;
  const diskUsedBytes = diskTotalBytes !== null ? diskUsedRaw : null;
  const diskPercent =
    diskTotalBytes !== null && diskUsedBytes !== null
      ? Math.min(100, Math.max(0, (diskUsedBytes / diskTotalBytes) * 100))
      : null;

  const rxNodes = nodes.map((n) => n.netRxBytesPerSec).filter((v): v is number => v !== null);
  const txNodes = nodes.map((n) => n.netTxBytesPerSec).filter((v): v is number => v !== null);
  const netRxBytesPerSec = rxNodes.length > 0 ? rxNodes.reduce((a, b) => a + b, 0) : null;
  const netTxBytesPerSec = txNodes.length > 0 ? txNodes.reduce((a, b) => a + b, 0) : null;

  return {
    nodesReady,
    nodesTotal,
    nodeLoad1,
    nodes,
    podsRunning: podsPhaseVec.ok ? podPhases.Running : null,
    podsAbnormal,
    restarts1h: restarts1hRes.ok ? (restarts1hRes.value ?? 0) : null,
    namespacesCount: namespacePods.length > 0 ? namespacePods.length : null,
    deploymentsTotal: deployTotalRes.value,
    deploymentsUnavailable: deployUnavailRes.ok ? (deployUnavailRes.value ?? 0) : null,
    cpuPercent,
    cpuCoresUsed,
    cpuCoresTotal,
    memoryPercent,
    memoryUsedBytes,
    memoryTotalBytes,
    diskPercent,
    diskUsedBytes,
    diskTotalBytes,
    netRxBytesPerSec,
    netTxBytesPerSec,
    podPhases,
    namespacePods,
    topCpuPods: parseHotspots(topCpuVec.items),
    topMemPods: parseHotspots(topMemVec.items),
    promAlerts: promAlertRes.alerts.filter(
      (a) => (a.labels?.cluster || DEFAULT_CLUSTER_ID) === c,
    ),
    promAvailable,
    dispatchedAlerts: dispatcherRes.alerts,
    dispatcherAvailable: dispatcherRes.ok,
    fetchedAt: Date.now(),
  };
}

export async function fetchTelemetryRange(
  windowMinutes: TimeRangeMinutes,
  selectedNode?: Pick<NodeTelemetryItem, 'nodeName' | 'internalIP' | 'instance'> | null,
  includeMultiNodePeak = false,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<TelemetryRangeSeries> {
  const c = (clusterId || DEFAULT_CLUSTER_ID).trim() || DEFAULT_CLUSTER_ID;
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - windowMinutes * 60;
  const stepSec = windowMinutes === 15 ? 15 : windowMinutes === 60 ? 60 : 300;
  const rateWin = windowMinutes === 15 ? '1m' : '2m';

  const instFilter = selectedNode ? buildNodeInstanceMatcher(selectedNode) : '';
  const cpuFilter = instFilter ? `mode="idle",${instFilter}` : 'mode="idle"';
  const memFilter = instFilter ? `{${instFilter}}` : '';
  const netFilter = instFilter
    ? `device!~"lo|veth.*|cni.*|flannel.*",${instFilter}`
    : 'device!~"lo|veth.*|cni.*|flannel.*"';

  const [cpuSeries, memSeries, netRxSeries, netTxSeries, cpuPeakSeries, memPeakSeries] =
    await Promise.all([
      promRangeQuery(
        `100 - (avg(rate(node_cpu_seconds_total{${cpuFilter}}[${rateWin}])) * 100)`,
        startSec,
        endSec,
        stepSec,
        1,
        c,
      ),
      promRangeQuery(
        `(1 - (sum(node_memory_MemAvailable_bytes${memFilter}) / sum(node_memory_MemTotal_bytes${memFilter}))) * 100`,
        startSec,
        endSec,
        stepSec,
        1,
        c,
      ),
      promRangeQuery(
        `sum(rate(node_network_receive_bytes_total{${netFilter}}[${rateWin}]))`,
        startSec,
        endSec,
        stepSec,
        1 / 1024, // KB/s
        c,
      ),
      promRangeQuery(
        `sum(rate(node_network_transmit_bytes_total{${netFilter}}[${rateWin}]))`,
        startSec,
        endSec,
        stepSec,
        1 / 1024, // KB/s
        c,
      ),
      !selectedNode && includeMultiNodePeak
        ? promRangeQuery(
            `max(100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[${rateWin}])) * 100))`,
            startSec,
            endSec,
            stepSec,
            1,
            c,
          )
        : Promise.resolve(undefined),
      !selectedNode && includeMultiNodePeak
        ? promRangeQuery(
            'max((1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)) * 100)',
            startSec,
            endSec,
            stepSec,
            1,
            c,
          )
        : Promise.resolve(undefined),
    ]);

  return {
    windowMinutes,
    nodeFilter: selectedNode?.nodeName || 'ALL',
    cpuSeries,
    cpuPeakSeries,
    memSeries,
    memPeakSeries,
    netRxSeries,
    netTxSeries,
  };
}

export type WorkloadMetricKind = 'Pod' | 'Deployment' | 'StatefulSet';

export interface WorkloadHistorySeries {
  windowMinutes: TimeRangeMinutes;
  cpuMillicoresSeries: TimeSeriesPoint[];
  memMiBSeries: TimeSeriesPoint[];
  fetchedAt: number;
}

function escapePromLabelValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapePromRegex(val: string): string {
  const re2 = val.replace(/[\\.+*?^$()|[\]{}]/g, '\\$&');
  return re2.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildWorkloadPromQueries(
  kind: WorkloadMetricKind,
  namespace: string,
  name: string,
  rateWindow = '2m',
): { cpuQuery: string; memQuery: string } {
  const ns = escapePromLabelValue(namespace);
  let podSelector: string;
  if (kind === 'Pod') {
    podSelector = `pod="${escapePromLabelValue(name)}"`;
  } else if (kind === 'StatefulSet') {
    podSelector = `pod=~"^${escapePromRegex(name)}-[0-9]+$"`;
  } else {
    // Deployment pods follow <deploy>-<rs-hash(6..10)>-<pod-hash(5)>
    podSelector = `pod=~"^${escapePromRegex(name)}-[a-z0-9]{6,10}-[a-z0-9]{5}$"`;
  }

  const baseFilter = `namespace="${ns}",${podSelector},container!="",container!="POD"`;
  return {
    cpuQuery: `sum(rate(container_cpu_usage_seconds_total{${baseFilter}}[${rateWindow}]))`,
    memQuery: `sum(container_memory_working_set_bytes{${baseFilter}})`,
  };
}

export async function fetchWorkloadHistory(
  kind: WorkloadMetricKind,
  namespace: string,
  name: string,
  windowMinutes: TimeRangeMinutes = 60,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<WorkloadHistorySeries> {
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - windowMinutes * 60;
  const stepSec = windowMinutes === 15 ? 15 : windowMinutes === 60 ? 60 : 300;
  const rateWin = windowMinutes === 15 ? '1m' : '2m';

  const { cpuQuery, memQuery } = buildWorkloadPromQueries(kind, namespace, name, rateWin);
  const [cpuMillicoresSeries, memMiBSeries] = await Promise.all([
    promRangeQuery(cpuQuery, startSec, endSec, stepSec, 1000, clusterId), // cores -> millicores (m)
    promRangeQuery(memQuery, startSec, endSec, stepSec, 1 / (1024 * 1024), clusterId), // bytes -> MiB
  ]);

  return {
    windowMinutes,
    cpuMillicoresSeries,
    memMiBSeries,
    fetchedAt: Date.now(),
  };
}
