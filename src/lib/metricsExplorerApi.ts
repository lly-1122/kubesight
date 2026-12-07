// KubeSight PromQL 指标查询台、查询历史与服务自动发现 API

import type { TimeSeriesPoint } from '../types/kagent.ts';
import { DEFAULT_CLUSTER_ID, scopePromqlToCluster } from './clusterRegistry.ts';

export type ExplorerChartType = 'line' | 'area' | 'bar';
export type ExplorerQueryMode = 'range' | 'instant';

export interface ExplorerSeries {
  id: string;
  label: string;
  labels: Record<string, string>;
  points: TimeSeriesPoint[];
  latest: number | null;
}

export interface ExplorerQueryResult {
  mode: ExplorerQueryMode;
  rawQuery: string;
  resolvedQuery: string;
  stepSec: number;
  windowMinutes: number;
  series: ExplorerSeries[];
  totalSamples: number;
  latencyMs: number;
  fetchedAt: number;
  error?: string;
}

export interface QueryHistoryEntry {
  id: string;
  timestamp: number;
  clusterId: string;
  mode: ExplorerQueryMode;
  query: string;
  windowMinutes: number;
  stepSec: number;
  seriesCount: number;
  sampleCount: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

export interface DiscoveredServiceJob {
  job: string;
  cluster: string;
  instancesTotal: number;
  instancesUp: number;
  successRate: number;
  avgScrapeMs: number | null;
  totalSamples: number;
  instances: Array<{
    instance: string;
    up: boolean;
    scrapeMs: number | null;
    samples: number | null;
    namespace?: string;
    pod?: string;
  }>;
  category: 'k8s' | 'host' | 'exporter' | 'app';
}

export interface PromPresetItem {
  id: string;
  title: string;
  category: 'Pod' | '节点' | '集群' | '网络';
  query: string;
  desc: string;
}

export const PROMQL_PRESETS: PromPresetItem[] = [
  {
    id: 'pod-cpu-top',
    title: 'Top 10 Pod CPU (核)',
    category: 'Pod',
    query: 'topk(10, sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{container!="",image!=""}[5m])))',
    desc: '按命名空间与 Pod 聚合最近 5 分钟 CPU 使用核数',
  },
  {
    id: 'pod-mem-top',
    title: 'Top 10 Pod 内存 (MiB)',
    category: 'Pod',
    query: 'topk(10, sum by (namespace, pod) (container_memory_working_set_bytes{container!="",image!=""}) / 1024 / 1024)',
    desc: '实时工作集内存占用最高的 10 个业务 Pod',
  },
  {
    id: 'pod-restarts',
    title: '近 1h 容器重启次数',
    category: 'Pod',
    query: 'sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total[1h])) > 0',
    desc: '快速定位存在持续崩溃或重启抖动的容器',
  },
  {
    id: 'cpu-throttle',
    title: 'Pod CPU 限流率 (%)',
    category: 'Pod',
    query: 'topk(10, 100 * sum by (namespace, pod) (rate(container_cpu_cfs_throttled_periods_total{container!=""}[5m])) / clamp_min(sum by (namespace, pod) (rate(container_cpu_cfs_periods_total{container!=""}[5m])), 1))',
    desc: '识别因 CPU Limit 偏小导致限流的业务服务',
  },
  {
    id: 'node-cpu',
    title: '节点 CPU 使用率 (%)',
    category: '节点',
    query: '100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)',
    desc: '各节点主机实时 CPU 占用百分比',
  },
  {
    id: 'node-mem',
    title: '节点内存使用率 (%)',
    category: '节点',
    query: '(1 - (node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)) * 100',
    desc: '基于 MemAvailable 计算的节点真实内存压力',
  },
  {
    id: 'node-net-rx',
    title: '节点网络入流量 (KB/s)',
    category: '网络',
    query: 'sum by (instance) (rate(node_network_receive_bytes_total{device!~"lo|veth.*|cali.*|flannel.*|cbr.*|cni.*"}[5m])) / 1024',
    desc: '过滤容器虚拟网卡后的节点物理网卡接收速率',
  },
  {
    id: 'targets-up',
    title: '采集目标存活状态 (up)',
    category: '集群',
    query: 'up',
    desc: '所有 Prometheus / Remote-Write 监控目标在线状态',
  },
];

const HISTORY_STORAGE_KEY = 'ks-prom-explorer-history-v1';

export function formatSeriesLabel(metric: Record<string, string> | undefined, fallbackIdx: number): string {
  if (!metric) return `序列 ${fallbackIdx + 1}`;
  const preferred = ['pod', 'namespace', 'instance', 'node', 'job', 'deployment', 'service', 'phase', 'alertname'];
  const parts: string[] = [];
  for (const key of preferred) {
    if (metric[key]) {
      parts.push(`${key}=${metric[key]}`);
    }
  }
  if (parts.length === 0) {
    for (const [k, v] of Object.entries(metric)) {
      if (k !== '__name__' && v) parts.push(`${k}=${v}`);
    }
  }
  if (parts.length === 0 && metric.__name__) {
    return metric.__name__;
  }
  return parts.slice(0, 3).join(' · ') || `序列 ${fallbackIdx + 1}`;
}

export function computeRecommendedStep(windowMinutes: number): number {
  if (windowMinutes <= 15) return 15;
  if (windowMinutes <= 60) return 30;
  if (windowMinutes <= 180) return 60;
  if (windowMinutes <= 360) return 120;
  if (windowMinutes <= 720) return 300;
  return 600;
}

export async function executePromExplorerQuery(params: {
  query: string;
  clusterId?: string;
  scopeToCluster?: boolean;
  mode?: ExplorerQueryMode;
  windowMinutes?: number;
  stepSec?: number;
  signal?: AbortSignal;
}): Promise<ExplorerQueryResult> {
  const rawQuery = params.query.trim();
  const mode = params.mode ?? 'range';
  const windowMinutes = params.windowMinutes ?? 60;
  const stepSec = params.stepSec && params.stepSec > 0 ? params.stepSec : computeRecommendedStep(windowMinutes);
  const clusterId = params.clusterId ?? DEFAULT_CLUSTER_ID;
  const resolvedQuery =
    params.scopeToCluster !== false ? scopePromqlToCluster(rawQuery, clusterId) : rawQuery;

  const t0 = performance.now();
  if (!rawQuery) {
    return {
      mode,
      rawQuery,
      resolvedQuery: '',
      stepSec,
      windowMinutes,
      series: [],
      totalSamples: 0,
      latencyMs: 0,
      fetchedAt: Date.now(),
      error: '请输入 PromQL 表达式',
    };
  }

  try {
    let url = '';
    if (mode === 'instant') {
      url = `/prom/api/v1/query?query=${encodeURIComponent(resolvedQuery)}`;
    } else {
      const end = Math.floor(Date.now() / 1000);
      const start = end - windowMinutes * 60;
      url = `/prom/api/v1/query_range?query=${encodeURIComponent(resolvedQuery)}&start=${start}&end=${end}&step=${stepSec}`;
    }
    const res = await fetch(url, { signal: params.signal ?? AbortSignal.timeout(12000) });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    const text = await res.text();
    let json: {
      status?: string;
      error?: string;
      data?: {
        resultType?: string;
        result?: Array<{
          metric?: Record<string, string>;
          value?: [number, string];
          values?: Array<[number, string]>;
        }>;
      };
    } | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json
    }
    if (!res.ok || json?.status !== 'success') {
      return {
        mode,
        rawQuery,
        resolvedQuery,
        stepSec,
        windowMinutes,
        series: [],
        totalSamples: 0,
        latencyMs,
        fetchedAt: Date.now(),
        error: json?.error || `查询失败 (HTTP ${res.status})`,
      };
    }

    const resultList = Array.isArray(json.data?.result) ? json.data.result : [];
    let totalSamples = 0;
    const series: ExplorerSeries[] = resultList.slice(0, 40).map((entry, idx) => {
      const labels = entry.metric || {};
      const label = formatSeriesLabel(labels, idx);
      let points: TimeSeriesPoint[] = [];
      if (Array.isArray(entry.values)) {
        points = entry.values
          .map(([ts, rawVal]) => ({ ts: ts * 1000, value: Number(rawVal) }))
          .filter((p) => Number.isFinite(p.value));
      } else if (Array.isArray(entry.value)) {
        const val = Number(entry.value[1]);
        if (Number.isFinite(val)) {
          points = [{ ts: entry.value[0] * 1000, value: val }];
        }
      }
      totalSamples += points.length;
      const latest = points.length > 0 ? points[points.length - 1].value : null;
      return {
        id: `${idx}-${label}`,
        label,
        labels,
        points,
        latest,
      };
    });

    // Sort by peak / latest value descending so highest-impact series are never dropped by chart series caps
    series.sort((a, b) => {
      const aMax = a.points.reduce((m, p) => (p.value > m ? p.value : m), a.latest ?? -Infinity);
      const bMax = b.points.reduce((m, p) => (p.value > m ? p.value : m), b.latest ?? -Infinity);
      return bMax - aMax;
    });

    return {
      mode,
      rawQuery,
      resolvedQuery,
      stepSec,
      windowMinutes,
      series,
      totalSamples,
      latencyMs,
      fetchedAt: Date.now(),
    };
  } catch (err) {
    return {
      mode,
      rawQuery,
      resolvedQuery,
      stepSec,
      windowMinutes,
      series: [],
      totalSamples: 0,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      fetchedAt: Date.now(),
      error: err instanceof Error ? err.message : '网络请求失败',
    };
  }
}

export async function fetchPromMetricNames(): Promise<string[]> {
  try {
    const res = await fetch('/prom/api/v1/label/__name__/values', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { status?: string; data?: string[] };
    return json.status === 'success' && Array.isArray(json.data) ? json.data : [];
  } catch {
    return [];
  }
}

function classifyJobCategory(job: string): DiscoveredServiceJob['category'] {
  const lower = job.toLowerCase();
  if (/node-exporter|node_exporter|host/.test(lower)) return 'host';
  if (/kube|apiserver|coredns|etcd|scheduler|controller|k8s/.test(lower)) return 'k8s';
  if (/redis|mysql|postgres|mongo|nginx|kafka|exporter|prometheus|alertmanager/.test(lower)) {
    return 'exporter';
  }
  return 'app';
}

export async function discoverExporterServices(
  clusterId = DEFAULT_CLUSTER_ID,
): Promise<DiscoveredServiceJob[]> {
  const [upRes, durRes, samplesRes] = await Promise.all([
    executePromExplorerQuery({ query: 'up', clusterId, scopeToCluster: true, mode: 'instant' }),
    executePromExplorerQuery({
      query: 'scrape_duration_seconds',
      clusterId,
      scopeToCluster: true,
      mode: 'instant',
    }),
    executePromExplorerQuery({
      query: 'scrape_samples_scraped',
      clusterId,
      scopeToCluster: true,
      mode: 'instant',
    }),
  ]);

  const durMap = new Map<string, number>();
  for (const s of durRes.series) {
    const key = `${s.labels.job || ''}|${s.labels.instance || ''}`;
    if (s.latest !== null) durMap.set(key, s.latest * 1000);
  }
  const sampMap = new Map<string, number>();
  for (const s of samplesRes.series) {
    const key = `${s.labels.job || ''}|${s.labels.instance || ''}`;
    if (s.latest !== null) sampMap.set(key, s.latest);
  }

  const byJob = new Map<string, DiscoveredServiceJob>();
  for (const s of upRes.series) {
    const job = s.labels.job || s.labels.service || 'unknown';
    const instance = s.labels.instance || s.labels.pod || s.label;
    const isUp = (s.latest ?? 0) >= 1;
    const key = `${job}|${instance}`;
    const scrapeMs = durMap.has(key) ? durMap.get(key)! : null;
    const samples = sampMap.has(key) ? sampMap.get(key)! : null;

    let entry = byJob.get(job);
    if (!entry) {
      entry = {
        job,
        cluster: clusterId,
        instancesTotal: 0,
        instancesUp: 0,
        successRate: 100,
        avgScrapeMs: null,
        totalSamples: 0,
        instances: [],
        category: classifyJobCategory(job),
      };
      byJob.set(job, entry);
    }
    entry.instancesTotal += 1;
    if (isUp) entry.instancesUp += 1;
    if (samples !== null) entry.totalSamples += Math.round(samples);
    entry.instances.push({
      instance,
      up: isUp,
      scrapeMs,
      samples,
      namespace: s.labels.namespace,
      pod: s.labels.pod,
    });
  }

  const list: DiscoveredServiceJob[] = [];
  for (const item of byJob.values()) {
    item.successRate =
      item.instancesTotal > 0 ? (item.instancesUp / item.instancesTotal) * 100 : 0;
    const validMs = item.instances
      .map((i) => i.scrapeMs)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    item.avgScrapeMs =
      validMs.length > 0 ? validMs.reduce((a, b) => a + b, 0) / validMs.length : null;
    list.push(item);
  }

  list.sort((a, b) => b.totalSamples - a.totalSamples || a.job.localeCompare(b.job));
  return list;
}

export function loadQueryHistory(): QueryHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueryHistoryEntry[]).slice(0, 60) : [];
  } catch {
    return [];
  }
}

export function appendQueryHistory(entry: QueryHistoryEntry): QueryHistoryEntry[] {
  const prev = loadQueryHistory();
  const next = [entry, ...prev].slice(0, 60);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function clearQueryHistory(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}
