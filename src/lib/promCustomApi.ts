import type { NodeTelemetryItem, TimeRangeMinutes, TimeSeriesPoint } from '../types/kagent.ts';
import { DEFAULT_CLUSTER_ID, scopePromqlToCluster } from './clusterRegistry.ts';
import { buildNodeScopeAiLines } from './nodeTelemetry.ts';

export type MetricVizType = 'stat' | 'timeseries' | 'top' | 'kagent_pods';

export type MetricScope = 'namespace' | 'cluster';

export type MetricUnit =
  | ''
  | '%'
  | '个'
  | '次'
  | 'm'
  | 'MiB'
  | 'GiB'
  | 'KB/s'
  | 'bytes'
  | string;

export interface MetricThreshold {
  warn?: number;
  crit?: number;
}

export type ThresholdSeverity = 'ok' | 'warn' | 'crit';

export interface TopMetricItem {
  label: string;
  namespace?: string;
  pod?: string;
  value: number;
  secondaryValue?: number;
}

export interface PromWidgetResult {
  viz: MetricVizType;
  resolvedQuery: string;
  scalar: number | null;
  series: TimeSeriesPoint[];
  topItems: TopMetricItem[];
  fetchedAt: number;
  error?: string;
}

interface PromVectorEntry {
  metric?: Record<string, string>;
  value?: [number, string];
}

function escapePromLabelRegex(raw: string): string {
  // 1) Escape RE2 metacharacters; 2) Double-escape backslashes & quotes for PromQL "..." string literals
  const re2 = raw.replace(/[\\.+*?^$()|[\]{}]/g, '\\$&');
  return re2.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapePromLabelExact(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function formatWindowLabel(win: TimeRangeMinutes): string {
  if (win >= 60 && win % 60 === 0) return `${win / 60}h`;
  return `${win}m`;
}

/**
 * Resolves `$namespace` / `{{namespace}}`, `$node` / `{{node}}`, `$instance` / `{{instance}}`,
 * and `$range` / `{{range}}` placeholders inside a PromQL query.
 *
 * IMPORTANT: If a user-authored PromQL contains NO placeholder (`$namespace`, `$node`, `$instance`),
 * it is returned untouched verbatim (never forcibly rewritten via regex).
 */
export function resolvePromQueryTemplate(
  rawQuery: string,
  namespace: string,
  timeWindow: TimeRangeMinutes,
  scope: MetricScope = 'namespace',
  selectedNode?: Pick<NodeTelemetryItem, 'nodeName' | 'internalIP' | 'instance'> | null,
): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) return '';

  const rangeStr = formatWindowLabel(timeWindow);
  let out = trimmed.replace(/\{\{\s*range\s*\}\}|\$range\b/g, rangeStr);

  // 1) Resolve $namespace / {{namespace}}
  if (/\{\{\s*namespace\s*\}\}|\$namespace\b/.test(out)) {
    const effectiveNs =
      scope === 'cluster' || !namespace || namespace === 'ALL' ? 'ALL' : namespace;

    if (effectiveNs === 'ALL') {
      out = out.replace(
        /(\bnamespace\s*)=\s*"(?:\{\{\s*namespace\s*\}\}|\$namespace)"/g,
        '$1=~".*"',
      );
      out = out.replace(/\{\{\s*namespace\s*\}\}|\$namespace\b/g, '.*');
    } else {
      out = out.replace(
        /(\bnamespace\s*=~\s*")(?:\{\{\s*namespace\s*\}\}|\$namespace)(")/g,
        `$1${escapePromLabelRegex(effectiveNs)}$2`,
      );
      out = out.replace(
        /\{\{\s*namespace\s*\}\}|\$namespace\b/g,
        escapePromLabelExact(effectiveNs),
      );
    }
  }

  // 2) Resolve $node / {{node}} (kube-state-metrics & cAdvisor `node` label)
  if (/\{\{\s*node\s*\}\}|\$node\b/.test(out)) {
    const nodeName = selectedNode?.nodeName;
    if (!nodeName || nodeName === 'ALL') {
      out = out.replace(
        /(\bnode\s*)=\s*"(?:\{\{\s*node\s*\}\}|\$node)"/g,
        '$1=~".*"',
      );
      out = out.replace(/\{\{\s*node\s*\}\}|\$node\b/g, '.*');
    } else {
      out = out.replace(
        /(\bnode\s*=~\s*")(?:\{\{\s*node\s*\}\}|\$node)(")/g,
        `$1${escapePromLabelRegex(nodeName)}$2`,
      );
      out = out.replace(
        /\{\{\s*node\s*\}\}|\$node\b/g,
        escapePromLabelExact(nodeName),
      );
    }
  }

  // 3) Resolve $instance / {{instance}} (node_exporter `instance="IP:9100"` label)
  if (/\{\{\s*instance\s*\}\}|\$instance\b/.test(out)) {
    if (!selectedNode) {
      out = out.replace(
        /(\binstance\s*)=\s*"(?:\{\{\s*instance\s*\}\}|\$instance)"/g,
        '$1=~".*"',
      );
      out = out.replace(/\{\{\s*instance\s*\}\}|\$instance\b/g, '.*');
    } else if (selectedNode.instance) {
      const exactInst = escapePromLabelExact(selectedNode.instance);
      out = out.replace(
        /(\binstance\s*)=~\s*"(?:\{\{\s*instance\s*\}\}|\$instance)"/g,
        (_m, prefix: string) => `${prefix}="${exactInst}"`,
      );
      out = out.replace(
        /\{\{\s*instance\s*\}\}|\$instance\b/g,
        () => exactInst,
      );
    } else if (selectedNode.internalIP) {
      const ipRegex = `^${escapePromLabelRegex(selectedNode.internalIP)}(:.*)?$`;
      out = out.replace(
        /(\binstance\s*)=\s*"(?:\{\{\s*instance\s*\}\}|\$instance)"/g,
        (_m, prefix: string) => `${prefix}=~"${ipRegex}"`,
      );
      out = out.replace(/\{\{\s*instance\s*\}\}|\$instance\b/g, () => ipRegex);
    } else {
      const nameRegex = `^${escapePromLabelRegex(selectedNode.nodeName)}(:.*)?$`;
      out = out.replace(
        /(\binstance\s*)=\s*"(?:\{\{\s*instance\s*\}\}|\$instance)"/g,
        (_m, prefix: string) => `${prefix}=~"${nameRegex}"`,
      );
      out = out.replace(/\{\{\s*instance\s*\}\}|\$instance\b/g, () => nameRegex);
    }
  }

  return out;
}

export function evaluateThreshold(
  value: number | null,
  threshold?: MetricThreshold,
): ThresholdSeverity {
  if (value === null || !Number.isFinite(value) || !threshold) return 'ok';
  if (threshold.crit !== undefined && Number.isFinite(threshold.crit) && value >= threshold.crit) {
    return 'crit';
  }
  if (threshold.warn !== undefined && Number.isFinite(threshold.warn) && value >= threshold.warn) {
    return 'warn';
  }
  return 'ok';
}

export function formatMetricValue(value: number | null, unit: MetricUnit = ''): string {
  if (value === null || !Number.isFinite(value)) return '--';

  if (unit === 'bytes') {
    const abs = Math.abs(value);
    if (abs >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GiB`;
    if (abs >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
    if (abs >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
    return `${Math.round(value)} B`;
  }
  if (unit === 'MiB') {
    if (Math.abs(value) >= 1024) return `${(value / 1024).toFixed(2)} GiB`;
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} MiB`;
  }
  if (unit === 'GiB') {
    return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} GiB`;
  }
  if (unit === 'm') {
    if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(2)} core`;
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)}m`;
  }
  if (unit === 'KB/s') {
    if (Math.abs(value) >= 1024) return `${(value / 1024).toFixed(2)} MB/s`;
    return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} KB/s`;
  }
  if (unit === '%') {
    return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)}%`;
  }
  if (unit === '个' || unit === '次') {
    const rounded = Math.abs(value - Math.round(value)) < 0.05 ? Math.round(value) : Number(value.toFixed(1));
    return `${rounded} ${unit}`;
  }
  const numStr =
    Math.abs(value) >= 100
      ? Math.round(value).toString()
      : Number.isInteger(value)
        ? value.toString()
        : value.toFixed(2).replace(/\.?0+$/, '');
  return unit ? `${numStr} ${unit}` : numStr;
}

function extractPromError(json: unknown, status: number): string {
  if (json && typeof json === 'object') {
    const obj = json as { error?: string; errorType?: string };
    if (obj.error) return obj.error;
  }
  if (status === 400) return 'PromQL 语法错误或参数无效 (HTTP 400)';
  if (status === 403) return 'Prometheus 查询路径受限 (HTTP 403)';
  if (status === 504 || status === 502) return 'Prometheus 网关超时或不可达';
  return `Prometheus 查询失败 (HTTP ${status})`;
}

async function fetchPromInstant(
  query: string,
  signal?: AbortSignal,
): Promise<{ entries: PromVectorEntry[]; error?: string }> {
  try {
    const res = await fetch(`/prom/api/v1/query?query=${encodeURIComponent(query)}`, {
      signal: signal ?? AbortSignal.timeout(8000),
    });
    const text = await res.text();
    let json: { status?: string; data?: { result?: PromVectorEntry[] }; error?: string } | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON response
    }
    if (!res.ok || json?.status !== 'success') {
      return { entries: [], error: extractPromError(json, res.status) };
    }
    const list = json?.data?.result;
    return { entries: Array.isArray(list) ? list : [] };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { entries: [], error: '查询已取消或超时' };
    }
    return { entries: [], error: err instanceof Error ? err.message : '网络请求失败' };
  }
}

async function fetchPromRange(
  query: string,
  windowMinutes: TimeRangeMinutes,
  signal?: AbortSignal,
): Promise<{ points: TimeSeriesPoint[]; error?: string }> {
  const endSec = Math.floor(Date.now() / 1000);
  const startSec = endSec - windowMinutes * 60;
  const stepSec = windowMinutes <= 15 ? 15 : windowMinutes <= 60 ? 60 : 300;
  try {
    const params = new URLSearchParams({
      query,
      start: String(startSec),
      end: String(endSec),
      step: String(stepSec),
    });
    const res = await fetch(`/prom/api/v1/query_range?${params.toString()}`, {
      signal: signal ?? AbortSignal.timeout(8500),
    });
    const text = await res.text();
    let json: {
      status?: string;
      data?: { result?: Array<{ values?: Array<[number, string]> }> };
      error?: string;
    } | null = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON
    }
    if (!res.ok || json?.status !== 'success') {
      return { points: [], error: extractPromError(json, res.status) };
    }
    const rawValues = json?.data?.result?.[0]?.values;
    if (!Array.isArray(rawValues)) return { points: [] };
    const points: TimeSeriesPoint[] = [];
    for (const pair of rawValues) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const ts = Number(pair[0]);
      const v = Number(pair[1]);
      if (Number.isFinite(ts) && Number.isFinite(v)) {
        points.push({ ts, value: Math.max(0, v) });
      }
    }
    return { points };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { points: [], error: '查询已取消或超时' };
    }
    return { points: [], error: err instanceof Error ? err.message : '网络请求失败' };
  }
}

function deriveEntryLabel(metric: Record<string, string> | undefined, idx: number): {
  label: string;
  namespace?: string;
  pod?: string;
} {
  if (!metric) return { label: `Series #${idx + 1}` };
  const ns = metric.namespace || metric.exported_namespace;
  const pod = metric.pod || metric.pod_name;
  if (pod) return { label: pod, namespace: ns, pod };
  const name =
    metric.deployment ||
    metric.statefulset ||
    metric.container ||
    metric.node ||
    metric.instance ||
    metric.job;
  if (name) return { label: name, namespace: ns };
  const pairs = Object.entries(metric)
    .filter(([k]) => k !== '__name__')
    .slice(0, 2)
    .map(([k, v]) => `${k}=${v}`);
  return { label: pairs.join(', ') || `Series #${idx + 1}`, namespace: ns };
}

export async function runPromWidgetQuery(params: {
  query: string;
  queryByNode?: string;
  viz: MetricVizType;
  namespace: string;
  timeWindow: TimeRangeMinutes;
  scope?: MetricScope;
  selectedNode?: Pick<NodeTelemetryItem, 'nodeName' | 'internalIP' | 'instance'> | null;
  secondaryQuery?: string;
  zeroWhenEmpty?: boolean;
  clusterId?: string;
  signal?: AbortSignal;
}): Promise<PromWidgetResult> {
  const {
    query,
    queryByNode,
    viz,
    namespace,
    timeWindow,
    scope = 'namespace',
    selectedNode = null,
    secondaryQuery,
    zeroWhenEmpty = false,
    clusterId = DEFAULT_CLUSTER_ID,
    signal,
  } = params;

  const activeTemplate = selectedNode && queryByNode ? queryByNode : query;
  const templateResolved = resolvePromQueryTemplate(
    activeTemplate,
    namespace,
    timeWindow,
    scope,
    selectedNode,
  );
  const resolvedQuery = templateResolved ? scopePromqlToCluster(templateResolved, clusterId) : '';
  if (!resolvedQuery) {
    return {
      viz,
      resolvedQuery: '',
      scalar: null,
      series: [],
      topItems: [],
      fetchedAt: Date.now(),
      error: '请填写有效的 PromQL 表达式',
    };
  }

  if (viz === 'timeseries') {
    const { points, error } = await fetchPromRange(resolvedQuery, timeWindow, signal);
    const latest = points.length > 0 ? points[points.length - 1].value : null;
    return {
      viz,
      resolvedQuery,
      scalar: latest,
      series: points,
      topItems: [],
      fetchedAt: Date.now(),
      error,
    };
  }

  if (viz === 'kagent_pods') {
    const resolvedCpuRaw = secondaryQuery
      ? resolvePromQueryTemplate(secondaryQuery, namespace, timeWindow, scope, selectedNode)
      : '';
    const resolvedCpu = resolvedCpuRaw ? scopePromqlToCluster(resolvedCpuRaw, clusterId) : '';
    const [memRes, cpuRes] = await Promise.all([
      fetchPromInstant(resolvedQuery, signal),
      resolvedCpu ? fetchPromInstant(resolvedCpu, signal) : Promise.resolve({ entries: [], error: undefined }),
    ]);
    if (memRes.error) {
      return {
        viz,
        resolvedQuery,
        scalar: null,
        series: [],
        topItems: [],
        fetchedAt: Date.now(),
        error: memRes.error,
      };
    }
    const cpuMap = new Map<string, number>();
    for (const item of cpuRes.entries) {
      const pod = item.metric?.pod || '';
      const v = Number(item.value?.[1]);
      if (pod && Number.isFinite(v)) cpuMap.set(pod, v);
    }
    const topItems: TopMetricItem[] = memRes.entries
      .map((item, idx) => {
        const info = deriveEntryLabel(item.metric, idx);
        const memVal = Number(item.value?.[1]);
        const cpuVal = info.pod ? cpuMap.get(info.pod) : undefined;
        return {
          ...info,
          value: Number.isFinite(memVal) ? memVal : 0,
          secondaryValue: cpuVal !== undefined && Number.isFinite(cpuVal) ? cpuVal : 0,
        };
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
    const totalMem = topItems.reduce((sum, x) => sum + x.value, 0);
    return {
      viz,
      resolvedQuery,
      scalar: topItems.length > 0 ? totalMem : null,
      series: [],
      topItems,
      fetchedAt: Date.now(),
    };
  }

  const { entries, error } = await fetchPromInstant(resolvedQuery, signal);
  if (error) {
    return {
      viz,
      resolvedQuery,
      scalar: null,
      series: [],
      topItems: [],
      fetchedAt: Date.now(),
      error,
    };
  }

  if (viz === 'top') {
    const topItems: TopMetricItem[] = entries
      .map((item, idx) => {
        const info = deriveEntryLabel(item.metric, idx);
        const v = Number(item.value?.[1]);
        return {
          ...info,
          value: Number.isFinite(v) ? v : 0,
        };
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
    const peak = topItems.length > 0 ? topItems[0].value : null;
    return {
      viz,
      resolvedQuery,
      scalar: peak,
      series: [],
      topItems,
      fetchedAt: Date.now(),
    };
  }

  // viz === 'stat'
  if (entries.length === 0) {
    return {
      viz,
      resolvedQuery,
      scalar: zeroWhenEmpty ? 0 : null,
      series: [],
      topItems: [],
      fetchedAt: Date.now(),
    };
  }
  const firstVal = Number(entries[0].value?.[1]);
  return {
    viz,
    resolvedQuery,
    scalar: Number.isFinite(firstVal) ? firstVal : null,
    series: [],
    topItems: [],
    fetchedAt: Date.now(),
  };
}

export function buildWidgetAiPrompt(params: {
  title: string;
  promql?: string;
  currentValueText: string;
  severity?: ThresholdSeverity;
  threshold?: MetricThreshold;
  unit?: MetricUnit;
  timeWindow: TimeRangeMinutes;
  namespace: string;
  scope?: MetricScope;
  topSummary?: string[];
  nodes?: NodeTelemetryItem[];
  selectedNodeName?: string;
  bottleneckHint?: string | null;
}): string {
  const {
    title,
    promql,
    currentValueText,
    severity = 'ok',
    threshold,
    unit = '',
    timeWindow,
    namespace,
    scope = 'namespace',
    topSummary,
    nodes = [],
    selectedNodeName = 'ALL',
    bottleneckHint,
  } = params;

  const statusLabel =
    severity === 'crit' ? '严重超标 (红线)' : severity === 'warn' ? '警戒偏高 (黄线)' : '当前正常';
  const thresholdDesc =
    threshold && (threshold.warn !== undefined || threshold.crit !== undefined)
      ? [
          threshold.warn !== undefined ? `黄线 >= ${formatMetricValue(threshold.warn, unit)}` : null,
          threshold.crit !== undefined ? `红线 >= ${formatMetricValue(threshold.crit, unit)}` : null,
        ]
          .filter(Boolean)
          .join(' / ')
      : '未配置固定阈值';

  const nsDesc =
    scope === 'cluster'
      ? '集群全局'
      : !namespace || namespace === 'ALL'
        ? '全部命名空间'
        : namespace;

  const nodeLines = buildNodeScopeAiLines(nodes, selectedNodeName);

  const lines = [
    `请针对监控仪表盘卡片【${title}】的实时指标做只读排障与根因分析，检查关联工作负载、Events 事件及必要日志并给出精简建议：`,
    `- 监控卡片：${title}`,
    `- 当前数值：${currentValueText}（状态：${statusLabel}；阈值：${thresholdDesc}）`,
    bottleneckHint ? `- 节点水位分布：${bottleneckHint}` : null,
    `- 筛选范围：时间窗口 ${formatWindowLabel(timeWindow)} · 命名空间 ${nsDesc}`,
    ...nodeLines,
    promql ? `- 对应 PromQL：\`${promql}\`` : null,
    topSummary && topSummary.length > 0 ? `- Top 观测对象：${topSummary.join('；')}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

export function isPointerDragGesture(dx: number, dy: number, thresholdPx = 6): boolean {
  return Math.hypot(dx, dy) >= thresholdPx;
}
