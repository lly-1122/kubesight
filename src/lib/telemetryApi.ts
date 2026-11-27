import type {
  ClusterTelemetry,
  DispatchedAlertRecord,
  NamespacePodStat,
  PodPhaseCounts,
  PodResourceHotspot,
  PromAlert,
  TelemetryRangeSeries,
  TimeRangeMinutes,
  TimeSeriesPoint,
} from '../types/kagent';

interface PromScalarResult {
  ok: boolean;
  value: number | null;
}

interface PromVectorItem {
  metric: Record<string, string>;
  value: [number, string];
}

async function promQuery(query: string): Promise<PromScalarResult> {
  try {
    const res = await fetch(`/prom/api/v1/query?query=${encodeURIComponent(query)}`, {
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

async function promVectorQuery(query: string): Promise<{ ok: boolean; items: PromVectorItem[] }> {
  try {
    const res = await fetch(`/prom/api/v1/query?query=${encodeURIComponent(query)}`, {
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
): Promise<TimeSeriesPoint[]> {
  try {
    const params = new URLSearchParams({
      query,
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

export async function fetchClusterTelemetry(): Promise<ClusterTelemetry> {
  const [
    nodesReadyRes,
    nodesTotalRes,
    nodeLoad1Res,
    podsPhaseVec,
    podsNotReadyRunningRes,
    restarts1hRes,
    nsVec,
    deployTotalRes,
    deployUnavailRes,
    cpuRes,
    memRes,
    diskRes,
    netRxRes,
    netTxRes,
    topCpuVec,
    topMemVec,
    promAlertRes,
    dispatcherRes,
  ] = await Promise.all([
    promQuery('sum(kube_node_status_condition{condition="Ready",status="true"})'),
    promQuery('count(kube_node_info)'),
    promQuery('avg(node_load1)'),
    promVectorQuery('sum by (phase) (kube_pod_status_phase)'),
    promQuery(
      'count(kube_pod_status_phase{phase="Running"} == 1 and on(namespace,pod) kube_pod_status_ready{condition="false"} == 1)',
    ),
    promQuery('round(sum(increase(kube_pod_container_status_restarts_total[1h])))'),
    promVectorQuery('count by (namespace) (kube_pod_info)'),
    promQuery('count(kube_deployment_status_replicas_available)'),
    promQuery('sum(kube_deployment_status_replicas_unavailable)'),
    promQuery('100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)'),
    promQuery('(1 - (sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes))) * 100'),
    promQuery(
      '(1 - sum(node_filesystem_avail_bytes{mountpoint="/",fstype!="tmpfs"}) / sum(node_filesystem_size_bytes{mountpoint="/",fstype!="tmpfs"})) * 100',
    ),
    promQuery('sum(rate(node_network_receive_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[2m]))'),
    promQuery('sum(rate(node_network_transmit_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[2m]))'),
    promVectorQuery(
      'topk(5, sum by (namespace,pod) (rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m])))',
    ),
    promVectorQuery(
      'topk(5, sum by (namespace,pod) (container_memory_working_set_bytes{container!="",container!="POD"}))',
    ),
    fetchPromAlerts(),
    fetchDispatchedAlerts(),
  ]);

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
        value: Number(it.value?.[1] ?? 0) || 0,
      }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

  const promAvailable =
    promAlertRes.ok || nodesTotalRes.ok || podsPhaseVec.ok || cpuRes.ok;

  const pendingFailed = podPhases.Pending + podPhases.Failed + podPhases.Unknown;
  const podsAbnormal =
    podsPhaseVec.ok || podsNotReadyRunningRes.ok
      ? pendingFailed + (podsNotReadyRunningRes.value ?? 0)
      : null;

  return {
    nodesReady: nodesReadyRes.value,
    nodesTotal: nodesTotalRes.value,
    nodeLoad1: nodeLoad1Res.value,
    podsRunning: podsPhaseVec.ok ? podPhases.Running : null,
    podsAbnormal,
    restarts1h: restarts1hRes.ok ? (restarts1hRes.value ?? 0) : null,
    namespacesCount: namespacePods.length > 0 ? namespacePods.length : null,
    deploymentsTotal: deployTotalRes.value,
    deploymentsUnavailable: deployUnavailRes.ok ? (deployUnavailRes.value ?? 0) : null,
    cpuPercent: cpuRes.value,
    memoryPercent: memRes.value,
    diskPercent: diskRes.value,
    netRxBytesPerSec: netRxRes.value,
    netTxBytesPerSec: netTxRes.value,
    podPhases,
    namespacePods,
    topCpuPods: parseHotspots(topCpuVec.items),
    topMemPods: parseHotspots(topMemVec.items),
    promAlerts: promAlertRes.alerts,
    promAvailable,
    dispatchedAlerts: dispatcherRes.alerts,
    dispatcherAvailable: dispatcherRes.ok,
    fetchedAt: Date.now(),
  };
}

export async function fetchTelemetryRange(
  windowMinutes: TimeRangeMinutes,
): Promise<TelemetryRangeSeries> {
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - windowMinutes * 60;
  const stepSec = windowMinutes === 15 ? 15 : windowMinutes === 60 ? 60 : 300;
  const rateWin = windowMinutes === 15 ? '1m' : '2m';

  const [cpuSeries, memSeries, netRxSeries, netTxSeries] = await Promise.all([
    promRangeQuery(
      `100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[${rateWin}])) * 100)`,
      startSec,
      endSec,
      stepSec,
    ),
    promRangeQuery(
      '(1 - (sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes))) * 100',
      startSec,
      endSec,
      stepSec,
    ),
    promRangeQuery(
      `sum(rate(node_network_receive_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[${rateWin}]))`,
      startSec,
      endSec,
      stepSec,
      1 / 1024, // KB/s
    ),
    promRangeQuery(
      `sum(rate(node_network_transmit_bytes_total{device!~"lo|veth.*|cni.*|flannel.*"}[${rateWin}]))`,
      startSec,
      endSec,
      stepSec,
      1 / 1024, // KB/s
    ),
  ]);

  return {
    windowMinutes,
    cpuSeries,
    memSeries,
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
  return val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
): Promise<WorkloadHistorySeries> {
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - windowMinutes * 60;
  const stepSec = windowMinutes === 15 ? 15 : windowMinutes === 60 ? 60 : 300;
  const rateWin = windowMinutes === 15 ? '1m' : '2m';

  const { cpuQuery, memQuery } = buildWorkloadPromQueries(kind, namespace, name, rateWin);
  const [cpuMillicoresSeries, memMiBSeries] = await Promise.all([
    promRangeQuery(cpuQuery, startSec, endSec, stepSec, 1000), // cores -> millicores (m)
    promRangeQuery(memQuery, startSec, endSec, stepSec, 1 / (1024 * 1024)), // bytes -> MiB
  ]);

  return {
    windowMinutes,
    cpuMillicoresSeries,
    memMiBSeries,
    fetchedAt: Date.now(),
  };
}
