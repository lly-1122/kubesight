import type { MetricScope, MetricThreshold, MetricUnit, MetricVizType } from './promCustomApi.ts';

export const DASHBOARD_SCHEMA_VERSION = 6;
export const DASHBOARD_STORAGE_KEY = 'ks-custom-dashboard-v1';

export const DASHBOARD_GRID_ROW_HEIGHT = 20;
export const DASHBOARD_GRID_MARGIN_Y = 14;

export function getDefaultSizeForViz(
  viz: MetricVizType,
): { w: number; h: number; minW: number; minH: number } {
  if (viz === 'stat') return { w: 3, h: 3, minW: 2, minH: 3 };
  if (viz === 'timeseries') return { w: 6, h: 8, minW: 4, minH: 6 };
  if (viz === 'kagent_pods') return { w: 5, h: 12, minW: 4, minH: 9 };
  return { w: 6, h: 10, minW: 4, minH: 8 };
}

export type BuiltinWidgetId =
  | 'builtin:gauges'
  | 'builtin:workloads'
  | 'builtin:namespaces'
  | 'builtin:node_comparison'
  | 'builtin:cpu_mem_trend'
  | 'builtin:network_trend'
  | 'builtin:pod_hotspots'
  | 'builtin:alerts'
  | 'builtin:agents';

export type PresetWidgetId =
  | 'preset:pod_restarts_1h'
  | 'preset:oom_killed'
  | 'preset:deploy_unavail'
  | 'preset:abnormal_pods'
  | 'preset:cpu_throttling_top5'
  | 'preset:mem_limit_ratio_top5'
  | 'preset:root_disk_usage'
  | 'preset:mem_request_ratio'
  | 'preset:kagent_resources';

export interface DashboardGridItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}

export interface BuiltinWidgetMeta {
  id: BuiltinWidgetId;
  category: 'builtin';
  title: string;
  description: string;
  defaultSize: { w: number; h: number; minW: number; minH: number };
}

export type BottleneckNodeField = 'diskPercent' | 'memRequestPercent';

export interface MetricWidgetDefinition {
  id: string;
  category: 'preset' | 'custom';
  title: string;
  description?: string;
  promql: string;
  promqlByNode?: string;
  secondaryPromql?: string;
  viz: MetricVizType;
  unit: MetricUnit;
  scope: MetricScope;
  bottleneckField?: BottleneckNodeField;
  threshold?: MetricThreshold;
  zeroWhenEmpty?: boolean;
  defaultSize: { w: number; h: number; minW: number; minH: number };
}

export interface DashboardViewConfig {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  presetKey?: 'overview' | 'capacity';
  layout: DashboardGridItem[];
}

export interface DashboardStorageV1 {
  schemaVersion: number;
  activeViewId: string;
  views: DashboardViewConfig[];
  customWidgets: MetricWidgetDefinition[];
}

export const BUILTIN_WIDGET_CATALOG: BuiltinWidgetMeta[] = [
  {
    id: 'builtin:gauges',
    category: 'builtin',
    title: '集群资源水位',
    description: 'CPU / 内存 / 根分区磁盘三合一刻度表盘（多节点自动防均值掩盖）',
    defaultSize: { w: 5, h: 9, minW: 4, minH: 8 },
  },
  {
    id: 'builtin:workloads',
    category: 'builtin',
    title: '工作负载健康分布',
    description: 'Pod 运行/完成/异常环形分布图与 Deployment 可用度',
    defaultSize: { w: 4, h: 9, minW: 3, minH: 8 },
  },
  {
    id: 'builtin:namespaces',
    category: 'builtin',
    title: '命名空间负载分布',
    description: '各命名空间 Pod 密度与占比分布 Top 5（点击直达资源明细）',
    defaultSize: { w: 3, h: 9, minW: 3, minH: 8 },
  },
  {
    id: 'builtin:node_comparison',
    category: 'builtin',
    title: '节点水位对比',
    description: '多节点 Ready/压力状态、CPU/内存/磁盘/Load/Pod 密度矩阵，点击单行聚焦节点',
    defaultSize: { w: 12, h: 4, minW: 6, minH: 4 },
  },
  {
    id: 'builtin:cpu_mem_trend',
    category: 'builtin',
    title: 'CPU 与内存趋势',
    description: '集群/单节点 CPU 与内存双曲线平滑时序图（多节点支持峰值参考）',
    defaultSize: { w: 6, h: 8, minW: 4, minH: 6 },
  },
  {
    id: 'builtin:network_trend',
    category: 'builtin',
    title: '节点网络吞吐速率',
    description: '网卡入站/出站实时吞吐双曲线时序图（联动顶部节点筛选）',
    defaultSize: { w: 6, h: 8, minW: 4, minH: 6 },
  },
  {
    id: 'builtin:pod_hotspots',
    category: 'builtin',
    title: 'Pod 资源消耗热点排行',
    description: 'CPU 毫核与内存工作集 Top 5 排行，联动节点与命名空间筛选',
    defaultSize: { w: 7, h: 12, minW: 5, minH: 9 },
  },
  {
    id: 'builtin:alerts',
    category: 'builtin',
    title: '实时告警与排障记录',
    description: 'Prometheus 实时告警与历史自动排障记录切换卡片',
    defaultSize: { w: 6, h: 10, minW: 4, minH: 8 },
  },
  {
    id: 'builtin:agents',
    category: 'builtin',
    title: '智能体与一键巡检',
    description: '在线 SRE 智能体入口与常用巡检快捷指令',
    defaultSize: { w: 6, h: 10, minW: 4, minH: 8 },
  },
];

export const PRESET_METRIC_CATALOG: MetricWidgetDefinition[] = [
  {
    id: 'preset:pod_restarts_1h',
    category: 'preset',
    title: '近 1h Pod 重启次数',
    description: '统计所选时间窗口内容器累计重启次数，捕获隐性崩溃循环',
    promql: 'round(sum(increase(kube_pod_container_status_restarts_total{namespace=~"$namespace"}[$range])))',
    promqlByNode:
      'round(sum(increase(kube_pod_container_status_restarts_total{namespace=~"$namespace"}[$range]) and on(namespace,pod) kube_pod_info{node="$node"}))',
    viz: 'stat',
    unit: '次',
    scope: 'namespace',
    threshold: { warn: 1, crit: 5 },
    zeroWhenEmpty: true,
    defaultSize: { w: 3, h: 3, minW: 2, minH: 3 },
  },
  {
    id: 'preset:oom_killed',
    category: 'preset',
    title: '近期 OOMKilled 容器',
    description: '检测上次或当前因内存超限被内核杀死的容器数',
    promql:
      'sum((kube_pod_container_status_last_terminated_reason{reason="OOMKilled",namespace=~"$namespace"} == 1) or (kube_pod_container_status_terminated_reason{reason="OOMKilled",namespace=~"$namespace"} == 1))',
    promqlByNode:
      'sum(((kube_pod_container_status_last_terminated_reason{reason="OOMKilled",namespace=~"$namespace"} == 1) or (kube_pod_container_status_terminated_reason{reason="OOMKilled",namespace=~"$namespace"} == 1)) and on(namespace,pod) kube_pod_info{node="$node"})',
    viz: 'stat',
    unit: '个',
    scope: 'namespace',
    threshold: { warn: 1, crit: 2 },
    zeroWhenEmpty: true,
    defaultSize: { w: 3, h: 3, minW: 2, minH: 3 },
  },
  {
    id: 'preset:deploy_unavail',
    category: 'preset',
    title: '副本不达标 Deployment',
    description: '统计存在不可用副本（unavailable > 0）的 Deployment 数量',
    promql: 'count(kube_deployment_status_replicas_unavailable{namespace=~"$namespace"} > 0)',
    viz: 'stat',
    unit: '个',
    scope: 'namespace',
    threshold: { warn: 1, crit: 2 },
    zeroWhenEmpty: true,
    defaultSize: { w: 3, h: 3, minW: 2, minH: 3 },
  },
  {
    id: 'preset:abnormal_pods',
    category: 'preset',
    title: 'Pending / Failed 异常 Pod',
    description: '统计处于 Pending、Failed 或 Unknown 阶段的异常 Pod 数',
    promql: 'count(kube_pod_status_phase{phase=~"Pending|Failed|Unknown",namespace=~"$namespace"} == 1)',
    promqlByNode:
      'count((kube_pod_status_phase{phase=~"Pending|Failed|Unknown",namespace=~"$namespace"} == 1) and on(namespace,pod) kube_pod_info{node="$node"})',
    viz: 'stat',
    unit: '个',
    scope: 'namespace',
    threshold: { warn: 1, crit: 2 },
    zeroWhenEmpty: true,
    defaultSize: { w: 3, h: 3, minW: 2, minH: 3 },
  },
  {
    id: 'preset:cpu_throttling_top5',
    category: 'preset',
    title: '容器 CPU 限流率 Top 5',
    description: '定位表面 Running 但因 CPU Limit 触发 CFS 限流导致服务卡顿的 Pod',
    promql:
      'topk(5, sum by (namespace,pod) (rate(container_cpu_cfs_throttled_periods_total{container!="",container!="POD",namespace=~"$namespace",node=~"$node"}[5m])) / clamp_min(sum by (namespace,pod) (rate(container_cpu_cfs_periods_total{container!="",container!="POD",namespace=~"$namespace",node=~"$node"}[5m])), 1e-6) * 100)',
    viz: 'top',
    unit: '%',
    scope: 'namespace',
    threshold: { warn: 10, crit: 25 },
    defaultSize: { w: 6, h: 10, minW: 4, minH: 8 },
  },
  {
    id: 'preset:mem_limit_ratio_top5',
    category: 'preset',
    title: '容器内存占 Limit 比例 Top 5',
    description: '评估工作集内存逼近 Limit 的高危 Pod，提前预警 OOMKilled',
    promql:
      'topk(5, sum by (namespace,pod) (container_memory_working_set_bytes{container!="",container!="POD",namespace=~"$namespace",node=~"$node"}) / on(namespace,pod) group_left sum by (namespace,pod) (kube_pod_container_resource_limits{resource="memory",namespace=~"$namespace",node=~"$node"} > 0) * 100)',
    viz: 'top',
    unit: '%',
    scope: 'namespace',
    threshold: { warn: 75, crit: 90 },
    defaultSize: { w: 6, h: 10, minW: 4, minH: 8 },
  },
  {
    id: 'preset:root_disk_usage',
    category: 'preset',
    title: '节点根分区磁盘使用率',
    description: '监控节点根分区 mount / 空间占用，多节点按最高水位预警防 DiskPressure',
    promql:
      'max((1 - sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",fstype!="tmpfs",instance=~"$instance"}) / sum by (instance) (node_filesystem_size_bytes{mountpoint="/",fstype!="tmpfs",instance=~"$instance"})) * 100)',
    viz: 'stat',
    unit: '%',
    scope: 'cluster',
    bottleneckField: 'diskPercent',
    threshold: { warn: 75, crit: 88 },
    defaultSize: { w: 6, h: 3, minW: 3, minH: 3 },
  },
  {
    id: 'preset:mem_request_ratio',
    category: 'preset',
    title: '节点内存 Request 分配率',
    description: '评估已承诺内存 Request 占节点可分配内存比例，多节点按最高水位预警防调度不足',
    promql:
      'max(sum by (node) (kube_pod_container_resource_requests{resource="memory",node=~"$node"}) / sum by (node) (kube_node_status_allocatable{resource="memory",node=~"$node"}) * 100)',
    viz: 'stat',
    unit: '%',
    scope: 'cluster',
    bottleneckField: 'memRequestPercent',
    threshold: { warn: 75, crit: 90 },
    defaultSize: { w: 6, h: 3, minW: 3, minH: 3 },
  },
  {
    id: 'preset:kagent_resources',
    category: 'preset',
    title: 'kagent 组件资源占用',
    description: '实时监控 kagent 命名空间各组件 Pod 的内存与 CPU 开销',
    promql:
      'sum by (pod) (container_memory_working_set_bytes{namespace="kagent",container!="",container!="POD",node=~"$node"}) / 1024 / 1024',
    secondaryPromql:
      'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="kagent",container!="",container!="POD",node=~"$node"}[5m])) * 1000',
    viz: 'kagent_pods',
    unit: 'MiB',
    scope: 'cluster',
    threshold: { warn: 1536, crit: 2560 },
    defaultSize: { w: 5, h: 12, minW: 4, minH: 9 },
  },
];

export function buildPresetOverviewLayout(): DashboardGridItem[] {
  return [
    { i: 'builtin:gauges', x: 0, y: 0, w: 5, h: 9, minW: 4, minH: 8 },
    { i: 'builtin:workloads', x: 5, y: 0, w: 4, h: 9, minW: 3, minH: 8 },
    { i: 'builtin:namespaces', x: 9, y: 0, w: 3, h: 9, minW: 3, minH: 8 },
    { i: 'preset:pod_restarts_1h', x: 0, y: 9, w: 3, h: 3, minW: 2, minH: 3 },
    { i: 'preset:oom_killed', x: 3, y: 9, w: 3, h: 3, minW: 2, minH: 3 },
    { i: 'preset:deploy_unavail', x: 6, y: 9, w: 3, h: 3, minW: 2, minH: 3 },
    { i: 'preset:abnormal_pods', x: 9, y: 9, w: 3, h: 3, minW: 2, minH: 3 },
    { i: 'builtin:alerts', x: 0, y: 12, w: 6, h: 10, minW: 4, minH: 8 },
    { i: 'builtin:agents', x: 6, y: 12, w: 6, h: 10, minW: 4, minH: 8 },
  ];
}

export function buildPresetCapacityLayout(): DashboardGridItem[] {
  return [
    { i: 'builtin:node_comparison', x: 0, y: 0, w: 12, h: 4, minW: 6, minH: 4 },
    { i: 'preset:root_disk_usage', x: 0, y: 4, w: 6, h: 3, minW: 3, minH: 3 },
    { i: 'preset:mem_request_ratio', x: 6, y: 4, w: 6, h: 3, minW: 3, minH: 3 },
    { i: 'builtin:cpu_mem_trend', x: 0, y: 7, w: 6, h: 8, minW: 4, minH: 6 },
    { i: 'builtin:network_trend', x: 6, y: 7, w: 6, h: 8, minW: 4, minH: 6 },
    { i: 'preset:cpu_throttling_top5', x: 0, y: 15, w: 6, h: 10, minW: 4, minH: 8 },
    { i: 'preset:mem_limit_ratio_top5', x: 6, y: 15, w: 6, h: 10, minW: 4, minH: 8 },
    { i: 'builtin:pod_hotspots', x: 0, y: 25, w: 7, h: 12, minW: 5, minH: 9 },
    { i: 'preset:kagent_resources', x: 7, y: 25, w: 5, h: 12, minW: 4, minH: 9 },
  ];
}

export function createDefaultDashboardStorage(): DashboardStorageV1 {
  return {
    schemaVersion: DASHBOARD_SCHEMA_VERSION,
    activeViewId: 'view-overview',
    views: [
      {
        id: 'view-overview',
        name: '总览与故障急救',
        description: '核心集群水位、隐性重启/OOM 急救指标与实时告警巡检',
        builtin: true,
        presetKey: 'overview',
        layout: buildPresetOverviewLayout(),
      },
      {
        id: 'view-capacity',
        name: '性能与容量预警',
        description: '多节点水位对比、CPU 限流卡顿定位与集群容量瓶颈预警',
        builtin: true,
        presetKey: 'capacity',
        layout: buildPresetCapacityLayout(),
      },
    ],
    customWidgets: [],
  };
}

export function getDefaultSizeForWidget(
  widgetId: string,
  customWidgets: MetricWidgetDefinition[],
): { w: number; h: number; minW: number; minH: number } {
  const builtin = BUILTIN_WIDGET_CATALOG.find((w) => w.id === widgetId);
  if (builtin) return builtin.defaultSize;
  const preset = PRESET_METRIC_CATALOG.find((w) => w.id === widgetId);
  if (preset) return preset.defaultSize;
  const custom = customWidgets.find((w) => w.id === widgetId);
  if (custom) return custom.defaultSize;
  return { w: 4, h: 3, minW: 2, minH: 2 };
}

export function findMetricWidgetDef(
  widgetId: string,
  customWidgets: MetricWidgetDefinition[],
): MetricWidgetDefinition | undefined {
  return (
    PRESET_METRIC_CATALOG.find((w) => w.id === widgetId) ||
    customWidgets.find((w) => w.id === widgetId)
  );
}

export function appendWidgetToLayout(
  layout: DashboardGridItem[],
  widgetId: string,
  customWidgets: MetricWidgetDefinition[],
): DashboardGridItem[] {
  if (layout.some((item) => item.i === widgetId)) return layout;
  const size = getDefaultSizeForWidget(widgetId, customWidgets);
  const maxY = layout.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  return [
    ...layout,
    {
      i: widgetId,
      x: 0,
      y: maxY,
      w: size.w,
      h: size.h,
      minW: size.minW,
      minH: size.minH,
    },
  ];
}

function sanitizeGridItem(raw: unknown): DashboardGridItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.i !== 'string' || !obj.i.trim()) return null;
  const x = Number(obj.x);
  const y = Number(obj.y);
  const w = Number(obj.w);
  const h = Number(obj.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  const item: DashboardGridItem = {
    i: obj.i.trim(),
    x: Math.max(0, Math.min(11, Math.round(x))),
    y: Math.max(0, Math.round(y)),
    w: Math.max(2, Math.min(12, Math.round(w))),
    h: Math.max(2, Math.min(24, Math.round(h))),
  };
  if (Number.isFinite(Number(obj.minW))) item.minW = Math.max(2, Math.round(Number(obj.minW)));
  if (Number.isFinite(Number(obj.minH))) item.minH = Math.max(2, Math.round(Number(obj.minH)));
  return item;
}

function sanitizeCustomWidget(raw: unknown): MetricWidgetDefinition | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.startsWith('custom:')) return null;
  if (typeof obj.title !== 'string' || !obj.title.trim()) return null;
  if (typeof obj.promql !== 'string' || !obj.promql.trim()) return null;
  const viz: MetricVizType =
    obj.viz === 'stat' || obj.viz === 'timeseries' || obj.viz === 'top' ? obj.viz : 'stat';
  const scope: MetricScope = obj.scope === 'cluster' ? 'cluster' : 'namespace';
  const unit = typeof obj.unit === 'string' ? obj.unit : '';
  let threshold: MetricThreshold | undefined;
  if (obj.threshold && typeof obj.threshold === 'object') {
    const t = obj.threshold as Record<string, unknown>;
    const warn = t.warn !== undefined && t.warn !== '' ? Number(t.warn) : undefined;
    const crit = t.crit !== undefined && t.crit !== '' ? Number(t.crit) : undefined;
    if ((warn !== undefined && Number.isFinite(warn)) || (crit !== undefined && Number.isFinite(crit))) {
      threshold = {
        warn: warn !== undefined && Number.isFinite(warn) ? warn : undefined,
        crit: crit !== undefined && Number.isFinite(crit) ? crit : undefined,
      };
    }
  }
  const defaultSize = getDefaultSizeForViz(viz);
  return {
    id: obj.id,
    category: 'custom',
    title: obj.title.trim().slice(0, 48),
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 120) : undefined,
    promql: obj.promql.trim(),
    viz,
    unit: unit.slice(0, 16),
    scope,
    threshold,
    zeroWhenEmpty: Boolean(obj.zeroWhenEmpty),
    defaultSize,
  };
}

function rescaleLegacyLayoutToFineGrid(
  items: DashboardGridItem[],
  customWidgets: MetricWidgetDefinition[],
): DashboardGridItem[] {
  return items.map((it) => {
    const def = getDefaultSizeForWidget(it.i, customWidgets);
    const scaledH = Math.max(def.minH, Math.min(24, Math.round(it.h * 2)));
    return {
      ...it,
      y: Math.max(0, Math.round(it.y * 2)),
      h: Math.max(def.h, scaledH),
      minW: def.minW,
      minH: def.minH,
    };
  });
}

export function validateAndMigrateDashboardConfig(raw: unknown): {
  config: DashboardStorageV1;
  migrated?: boolean;
  error?: string;
} {
  const fallback = createDefaultDashboardStorage();
  if (!raw || typeof raw !== 'object') {
    return { config: fallback, error: '配置格式无效：顶层必须为 JSON 对象' };
  }
  const obj = raw as Record<string, unknown>;
  const ver = obj.schemaVersion;
  const isSupportedLegacy =
    typeof ver === 'number' && Number.isInteger(ver) && ver >= 1 && ver < DASHBOARD_SCHEMA_VERSION;
  if (!isSupportedLegacy && ver !== DASHBOARD_SCHEMA_VERSION) {
    return {
      config: fallback,
      error: `不支持的配置版本号：${String(ver ?? '未知')}（当前支持 v1–v${DASHBOARD_SCHEMA_VERSION}）`,
    };
  }
  const isLegacy = isSupportedLegacy;

  if (!Array.isArray(obj.views) || obj.views.length === 0) {
    return { config: fallback, error: '配置缺少有效的视图列表 (views)' };
  }

  const customWidgets: MetricWidgetDefinition[] = Array.isArray(obj.customWidgets)
    ? obj.customWidgets
        .map(sanitizeCustomWidget)
        .filter((w): w is MetricWidgetDefinition => w !== null)
    : [];

  const validWidgetIds = new Set<string>([
    ...BUILTIN_WIDGET_CATALOG.map((w) => w.id),
    ...PRESET_METRIC_CATALOG.map((w) => w.id),
    ...customWidgets.map((w) => w.id),
  ]);

  const parsedViews: DashboardViewConfig[] = [];
  const seenViewIds = new Set<string>();
  for (const vRaw of obj.views) {
    if (!vRaw || typeof vRaw !== 'object') continue;
    const v = vRaw as Record<string, unknown>;
    if (typeof v.id !== 'string' || !v.id.trim() || seenViewIds.has(v.id)) continue;
    if (typeof v.name !== 'string' || !v.name.trim()) continue;
    seenViewIds.add(v.id);
    const seenItems = new Set<string>();
    let layout = Array.isArray(v.layout)
      ? v.layout
          .map(sanitizeGridItem)
          .filter((item): item is DashboardGridItem => {
            if (!item || !validWidgetIds.has(item.i) || seenItems.has(item.i)) return false;
            seenItems.add(item.i);
            return true;
          })
      : [];

    let name = v.name.trim().slice(0, 32);
    let description =
      typeof v.description === 'string' ? v.description.trim().slice(0, 120) : undefined;
    const presetKey =
      v.presetKey === 'overview' || v.presetKey === 'capacity' ? v.presetKey : undefined;

    // Seamless migration from coarse-grid versions (v1-v5) -> fine-grid v6
    if (isLegacy) {
      if (v.id === 'view-overview' || presetKey === 'overview') {
        name = '总览与故障急救';
        description = '核心集群水位、隐性重启/OOM 急救指标与实时告警巡检';
        layout = buildPresetOverviewLayout();
      } else if (v.id === 'view-capacity' || presetKey === 'capacity') {
        name = '性能与容量预警';
        description = '多节点水位对比、CPU 限流卡顿定位与集群容量瓶颈预警';
        layout = buildPresetCapacityLayout();
      } else {
        // Preserve user custom views and rescale their row coordinates & heights to fine grid
        layout = rescaleLegacyLayoutToFineGrid(layout, customWidgets);
      }
    }

    parsedViews.push({
      id: v.id.trim(),
      name,
      description,
      builtin: Boolean(v.builtin),
      presetKey,
      layout,
    });
  }

  if (parsedViews.length === 0) {
    return { config: fallback, error: '未解析到任何有效视图' };
  }

  // Ensure both built-in preset views always exist so users can never lose default views
  for (const defView of fallback.views) {
    if (!parsedViews.some((v) => v.id === defView.id)) {
      parsedViews.unshift(defView);
    }
  }

  const activeViewId =
    typeof obj.activeViewId === 'string' && parsedViews.some((v) => v.id === obj.activeViewId)
      ? obj.activeViewId
      : parsedViews[0].id;

  return {
    migrated: isLegacy,
    config: {
      schemaVersion: DASHBOARD_SCHEMA_VERSION,
      activeViewId,
      views: parsedViews,
      customWidgets,
    },
  };
}

export function loadDashboardConfig(): DashboardStorageV1 {
  if (typeof window === 'undefined') return createDefaultDashboardStorage();
  try {
    const raw = window.localStorage.getItem(DASHBOARD_STORAGE_KEY);
    if (!raw) return createDefaultDashboardStorage();
    const parsed = JSON.parse(raw);
    const { config, migrated, error } = validateAndMigrateDashboardConfig(parsed);
    if (error) return createDefaultDashboardStorage();
    if (migrated) saveDashboardConfig(config);
    return config;
  } catch {
    return createDefaultDashboardStorage();
  }
}

export function saveDashboardConfig(config: DashboardStorageV1): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DASHBOARD_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore quota / privacy-mode storage errors
  }
}

export function exportDashboardConfigJson(config: DashboardStorageV1): string {
  return JSON.stringify(config, null, 2);
}

export function importDashboardConfigJson(jsonText: string): {
  ok: boolean;
  config?: DashboardStorageV1;
  error?: string;
} {
  try {
    const parsed = JSON.parse(jsonText);
    const { config, error } = validateAndMigrateDashboardConfig(parsed);
    if (error) return { ok: false, error };
    return { ok: true, config };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `JSON 解析失败: ${err.message}` : 'JSON 格式无效',
    };
  }
}
