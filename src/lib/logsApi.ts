/**
 * KubeSight 日志洞察（Log Insights）Canonical Schema v1 类型定义、三区联动筛选状态与 BFF 客户端。
 * 后端路由由 Nginx `/core/v1/logs/*` 经 `auth_request /_auth_verify` 鉴权后反代至 `kubesight-core`。
 */

export type LogFilterOperator =
  | 'eq'
  | 'neq'
  | 'prefix'
  | 'not_prefix'
  | 'contains'
  | 'not_contains'
  | 'in'
  | 'not_in';

export type LogTimePreset = '15m' | '1h' | '6h' | '24h' | '7d';

export interface LogCustomTimeRange {
  startIso: string;
  endIso: string;
}

export interface LogFieldFilter {
  field: string;
  op: LogFilterOperator;
  value?: string;
  values?: string[];
}

export interface LogEvent {
  timestamp: string;
  host_id: string;
  source_type: string;
  host?: string;
  method?: string;
  path?: string;
  query_string?: string;
  status?: number;
  status_class?: string;
  latency_ms: number;
  client_ip?: string;
  level: string;
  message: string;
  bytes_sent?: number;
  user_agent?: string;
  referer?: string;
  request_id?: string;
  protocol?: string;
  upstream_addr?: string;
  upstream_status?: string;
  upstream_latency_ms?: number;
  country?: string;
  cache_status?: string;
  service?: string;
  is_static: boolean;
  is_internal_poll: boolean;
  attrs?: Record<string, string>;
}

/** 严格对齐 `services/kubesight-core/internal/query/handler.go` 的 `LogQueryRequest`（DisallowUnknownFields）。 */
export interface LogQueryRequest {
  start?: string;
  end?: string;
  host_ids?: string[];
  source_types?: string[];
  hosts?: string[];
  methods?: string[];
  status_classes?: string[];
  statuses?: number[];
  levels?: string[];
  client_ips?: string[];
  path_prefix?: string;
  path_exact?: string;
  exclude_paths?: string[];
  min_latency_ms?: number;
  max_latency_ms?: number;
  search?: string;
  exclude_static?: boolean;
  exclude_internal_poll?: boolean;
  filters?: LogFieldFilter[];
  limit?: number;
  offset?: number;
  sort?: 'desc' | 'asc';
  step?: string;
  group_by?: string;
  fields_limit?: number;
  fields?: string[];
  facet_limit?: number;
}

export interface LogQueryResponse {
  items: LogEvent[];
  count: number;
  has_more: boolean;
  limit: number;
  offset: number;
  start: string;
  end: string;
  compiled_query: string;
  duration_ms: number;
}

export interface LogHitsSeries {
  key: string;
  fields: Record<string, string>;
  timestamps: string[];
  values: number[];
  total: number;
}

export interface LogHitsResponse {
  step: string;
  group_by?: string;
  total: number;
  series: LogHitsSeries[];
  start: string;
  end: string;
  compiled_query: string;
  duration_ms: number;
}

export interface LogFacetValue {
  value: string;
  hits: number;
  pct: number;
}

export interface LogFacetGroup {
  field: string;
  values: LogFacetValue[];
}

export interface LogFacetsResponse {
  total_hits: number;
  facets: LogFacetGroup[];
  start: string;
  end: string;
  compiled_query: string;
  duration_ms: number;
}

export interface LogSummaryResponse {
  total: number;
  ok_2xx: number;
  redir_3xx: number;
  err_4xx: number;
  err_5xx: number;
  error_rate_pct: number;
  avg_latency_ms: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
  unique_ips: number;
  unique_paths: number;
  start: string;
  end: string;
  compiled_query: string;
  duration_ms: number;
}

export interface LogNoiseRulesSnapshot {
  static_prefixes: string[];
  static_extensions: string[];
  poll_exact_paths: string[];
  poll_prefixes: string[];
  readonly_post_poll_paths: string[];
  safe_methods_only: string[];
}

export interface LogSchemaResponse {
  schema_version: string;
  stream_fields: string[];
  filterable_fields: string[];
  facet_fields: string[];
  group_by_fields: string[];
  filter_operators: LogFilterOperator[];
  default_facets: string[];
  default_noise_rules: LogNoiseRulesSnapshot;
  limits: {
    max_query_limit: number;
    max_query_offset: number;
    max_query_range_sec: number;
    max_facet_limit: number;
  };
}

export interface LogFilterChip {
  id: string;
  field: string;
  op: Exclude<LogFilterOperator, 'in' | 'not_in'>;
  value: string;
}

export interface LogInsightsFilterState {
  timePreset: LogTimePreset;
  customRange: LogCustomTimeRange | null;
  search: string;
  excludeStatic: boolean;
  excludeInternalPoll: boolean;
  minLatencyMs: number | null;
  chips: LogFilterChip[];
  groupBy: string;
  sort: 'desc' | 'asc';
}

export const DEFAULT_FACET_FIELDS: readonly string[] = [
  'path',
  'status_class',
  'method',
  'host',
  'client_ip',
  'host_id',
  'source_type',
];

export const DEFAULT_FILTERABLE_FIELDS: readonly string[] = [
  'path',
  'status_class',
  'status',
  'method',
  'host',
  'client_ip',
  'host_id',
  'source_type',
  'level',
  'service',
  'country',
  'cache_status',
  'upstream_status',
  'upstream_addr',
  'request_id',
  'protocol',
  'user_agent',
  'referer',
  'query_string',
  'message',
];

export const DEFAULT_GROUP_BY_FIELDS: readonly string[] = [
  'status_class',
  'method',
  'host_id',
  'source_type',
  'level',
  'host',
  'status',
  'service',
  'country',
  'cache_status',
];

export const LOG_TIME_PRESETS: ReadonlyArray<{ id: LogTimePreset; label: string }> = [
  { id: '15m', label: '过去 15 分钟' },
  { id: '1h', label: '过去 1 小时' },
  { id: '6h', label: '过去 6 小时' },
  { id: '24h', label: '过去 24 小时' },
  { id: '7d', label: '过去 7 天' },
];

export const DEFAULT_LOG_FILTER_STATE: LogInsightsFilterState = {
  timePreset: '1h',
  customRange: null,
  search: '',
  excludeStatic: true,
  excludeInternalPoll: true,
  minLatencyMs: null,
  chips: [],
  groupBy: 'status_class',
  sort: 'desc',
};

const FIELD_LABELS: Record<string, string> = {
  path: '路径',
  status_class: '状态分类',
  status: '状态码',
  method: 'HTTP 方法',
  host: '主机域名',
  client_ip: '来源 IP',
  host_id: '采集主机',
  source_type: '日志源',
  level: '日志级别',
  service: '服务名',
  country: '国家/地区',
  cache_status: '缓存状态',
  upstream_status: '上游状态码',
  upstream_addr: '上游地址',
  request_id: '请求 ID',
  protocol: '协议',
  user_agent: 'User-Agent',
  referer: 'Referer',
  query_string: '查询参数',
  latency_ms: '耗时 (ms)',
  is_static: '静态资源',
  is_internal_poll: '自身轮询',
  message: '日志消息',
  none: '总请求量（不分组）',
};

const OPERATOR_LABELS: Record<LogFilterChip['op'], string> = {
  eq: '=',
  neq: '≠',
  prefix: '前缀',
  not_prefix: '非前缀',
  contains: '包含',
  not_contains: '不包含',
};

export function getLogFieldLabel(field: string): string {
  return FIELD_LABELS[field] || field;
}

export function getLogOperatorLabel(op: LogFilterChip['op']): string {
  return OPERATOR_LABELS[op] || op;
}

export function makeFilterChipId(field: string, op: LogFilterChip['op'], value: string): string {
  return `${field}::${op}::${value}`;
}

const UPPERCASE_FIELDS = new Set(['method', 'country']);
const LOWERCASE_FIELDS = new Set([
  'status_class',
  'level',
  'source_type',
  'is_static',
  'is_internal_poll',
]);

/** 按后端 Schema 规范对筛选值做大小写归一化，避免自定义筛选与左侧分面选中态失配或重复。 */
export function normalizeFilterChipValue(field: string, rawValue: string): string {
  const f = field.trim();
  const val = rawValue.trim();
  if (!val) return '';
  if (UPPERCASE_FIELDS.has(f)) return val.toUpperCase();
  if (LOWERCASE_FIELDS.has(f)) return val.toLowerCase();
  return val;
}

/** 校验自定义筛选器表单输入；返回中文错误提示或 null（合法）。 */
export function validateCustomFilterInput(
  field: string,
  op: LogFilterChip['op'],
  rawValue: string,
): string | null {
  const f = field.trim();
  const val = normalizeFilterChipValue(f, rawValue);
  if (!val) return '请输入匹配值';

  if (f === 'status' && (op === 'eq' || op === 'neq')) {
    if (!/^\d{3}$/.test(val)) {
      return 'HTTP 状态码须为 3 位数字（100–999），例如 200、404、502';
    }
    const num = Number(val);
    if (num < 100 || num > 999) {
      return 'HTTP 状态码范围须在 100–999 之间';
    }
  }

  if ((f === 'is_static' || f === 'is_internal_poll') && (op === 'eq' || op === 'neq')) {
    if (val !== 'true' && val !== 'false') {
      return '布尔降噪字段仅支持 true 或 false';
    }
  }

  if (f === 'latency_ms' && (op === 'eq' || op === 'neq')) {
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) {
      return '耗时须为非负数字（单位 ms）';
    }
  }

  return null;
}

/** 解析后端返回的步长字符串（如 15s / 5m / 2h / 1d）为毫秒数，供趋势图框选结束时间计算。 */
export function parseStepDurationMs(step?: string): number | null {
  if (!step) return null;
  const m = step.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2];
  if (unit === 'ms') return Math.round(n);
  if (unit === 's') return Math.round(n * 1000);
  if (unit === 'm') return Math.round(n * 60_000);
  if (unit === 'h') return Math.round(n * 3_600_000);
  if (unit === 'd') return Math.round(n * 86_400_000);
  return null;
}

/** 切换分面值的筛选状态（支持「包含 =」与「排除 ≠」，再次点击同一模式取消筛选，互斥模式自动替换）。 */
export function toggleFacetChip(
  chips: LogFilterChip[],
  field: string,
  rawValue: string,
  mode: 'include' | 'exclude' = 'include',
): LogFilterChip[] {
  const f = field.trim();
  const value = normalizeFilterChipValue(f, rawValue);
  if (!f || !value) return chips;

  const targetOp: LogFilterChip['op'] = mode === 'include' ? 'eq' : 'neq';
  const oppositeOp: LogFilterChip['op'] = mode === 'include' ? 'neq' : 'eq';
  const targetId = makeFilterChipId(f, targetOp, value);
  const oppositeId = makeFilterChipId(f, oppositeOp, value);

  if (chips.some((c) => c.id === targetId)) {
    return chips.filter((c) => c.id !== targetId);
  }
  const cleaned = chips.filter((c) => c.id !== oppositeId);
  return [...cleaned, { id: targetId, field: f, op: targetOp, value }];
}

/** 添加自定义结构化筛选芯片（自动归一化、去重并清理首尾空白；若存在同值反向 eq/neq 自动替换）。 */
export function addCustomFilterChip(
  chips: LogFilterChip[],
  field: string,
  op: LogFilterChip['op'],
  rawValue: string,
): LogFilterChip[] {
  const f = field.trim();
  const value = normalizeFilterChipValue(f, rawValue);
  if (!f || !value) return chips;

  const id = makeFilterChipId(f, op, value);
  if (chips.some((c) => c.id === id)) {
    return chips;
  }
  let base = chips;
  if (op === 'eq' || op === 'neq') {
    const oppositeId = makeFilterChipId(f, op === 'eq' ? 'neq' : 'eq', value);
    base = chips.filter((c) => c.id !== oppositeId);
  }
  return [...base, { id, field: f, op, value }];
}

export function removeFilterChip(chips: LogFilterChip[], chipId: string): LogFilterChip[] {
  return chips.filter((c) => c.id !== chipId);
}

/** 判断指定分面值当前是否处于选中包含或排除状态。 */
export function getFacetChipSelection(
  chips: LogFilterChip[],
  field: string,
  value: string,
): 'include' | 'exclude' | null {
  const f = field.trim();
  const normalized = normalizeFilterChipValue(f, value);
  const eqId = makeFilterChipId(f, 'eq', normalized);
  if (chips.some((c) => c.id === eqId)) return 'include';
  const neqId = makeFilterChipId(f, 'neq', normalized);
  if (chips.some((c) => c.id === neqId)) return 'exclude';
  return null;
}

const DEDICATED_EQ_ARRAY_FIELDS = new Set([
  'host_id',
  'source_type',
  'host',
  'method',
  'status_class',
  'level',
  'client_ip',
]);

/**
 * 将前端统一的 `LogInsightsFilterState` 编译为严格符合 `kubesight-core` 契约的 `LogQueryRequest`。
 * 同一字段多选 `eq`（含 `service`、`country`、`cache_status` 等扩展维度）统一编译为 OR 语义，
 * 排除项编译为 `exclude_paths` 或 `neq`/`not_in` 过滤条件。
 */
export function buildBaseLogQueryRequest(state: LogInsightsFilterState): LogQueryRequest {
  const req: LogQueryRequest = {
    start: state.customRange ? state.customRange.startIso : state.timePreset,
    end: state.customRange ? state.customRange.endIso : 'now',
    exclude_static: state.excludeStatic,
    exclude_internal_poll: state.excludeInternalPoll,
  };

  const trimmedSearch = state.search.trim();
  if (trimmedSearch) {
    req.search = trimmedSearch;
  }

  if (
    typeof state.minLatencyMs === 'number' &&
    Number.isFinite(state.minLatencyMs) &&
    state.minLatencyMs > 0
  ) {
    req.min_latency_ms = state.minLatencyMs;
  }

  const eqBuckets: Record<string, string[]> = {};
  const genericEqBuckets: Record<string, string[]> = {};
  const genericNeqBuckets: Record<string, string[]> = {};
  const pathEqValues: string[] = [];
  const pathNeqValues: string[] = [];
  const statusEqValues: number[] = [];
  const extraFilters: LogFieldFilter[] = [];

  for (const chip of state.chips) {
    const field = chip.field.trim();
    const val = normalizeFilterChipValue(field, chip.value);
    if (!field || !val) continue;

    if (chip.op === 'eq') {
      if (DEDICATED_EQ_ARRAY_FIELDS.has(field)) {
        if (!eqBuckets[field]) eqBuckets[field] = [];
        if (!eqBuckets[field].includes(val)) eqBuckets[field].push(val);
        continue;
      }
      if (field === 'path') {
        if (!pathEqValues.includes(val)) pathEqValues.push(val);
        continue;
      }
      if (field === 'status') {
        const parsed = Number(val);
        if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 999) {
          if (!statusEqValues.includes(parsed)) statusEqValues.push(parsed);
          continue;
        }
      }
      if (!genericEqBuckets[field]) genericEqBuckets[field] = [];
      if (!genericEqBuckets[field].includes(val)) genericEqBuckets[field].push(val);
      continue;
    }

    if (chip.op === 'neq') {
      if (field === 'path') {
        if (!pathNeqValues.includes(val)) pathNeqValues.push(val);
        continue;
      }
      if (!genericNeqBuckets[field]) genericNeqBuckets[field] = [];
      if (!genericNeqBuckets[field].includes(val)) genericNeqBuckets[field].push(val);
      continue;
    }

    if (chip.op === 'prefix' && field === 'path' && !req.path_prefix) {
      req.path_prefix = val;
      continue;
    }

    extraFilters.push({ field, op: chip.op, value: val });
  }

  if (eqBuckets.host_id?.length) req.host_ids = eqBuckets.host_id;
  if (eqBuckets.source_type?.length) req.source_types = eqBuckets.source_type;
  if (eqBuckets.host?.length) req.hosts = eqBuckets.host;
  if (eqBuckets.method?.length) req.methods = eqBuckets.method;
  if (eqBuckets.status_class?.length) req.status_classes = eqBuckets.status_class;
  if (eqBuckets.level?.length) req.levels = eqBuckets.level;
  if (eqBuckets.client_ip?.length) req.client_ips = eqBuckets.client_ip;
  if (statusEqValues.length) req.statuses = statusEqValues;

  if (pathEqValues.length === 1) {
    req.path_exact = pathEqValues[0];
  } else if (pathEqValues.length > 1) {
    extraFilters.push({ field: 'path', op: 'in', values: pathEqValues });
  }

  if (pathNeqValues.length > 0) {
    req.exclude_paths = pathNeqValues;
  }

  for (const [field, vals] of Object.entries(genericEqBuckets)) {
    if (vals.length === 1) {
      extraFilters.push({ field, op: 'eq', value: vals[0] });
    } else if (vals.length > 1) {
      extraFilters.push({ field, op: 'in', values: vals });
    }
  }

  for (const [field, vals] of Object.entries(genericNeqBuckets)) {
    if (vals.length === 1) {
      extraFilters.push({ field, op: 'neq', value: vals[0] });
    } else if (vals.length > 1) {
      extraFilters.push({ field, op: 'not_in', values: vals });
    }
  }

  if (extraFilters.length > 0) {
    req.filters = extraFilters;
  }

  return req;
}

/** 将单条日志对象按展开抽屉内的属性搜索词实时过滤，用于 JSON 视图展示。 */
export function filterLogEventForJsonView(
  event: LogEvent,
  propertyQuery: string,
): Record<string, unknown> {
  const entries = Object.entries(event).filter(([, v]) => {
    if (v === undefined || v === '') return false;
    if (v && typeof v === 'object' && Object.keys(v as Record<string, unknown>).length === 0) {
      return false;
    }
    return true;
  });

  const q = propertyQuery.trim().toLowerCase();
  if (!q) {
    return Object.fromEntries(entries);
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (k.toLowerCase().includes(q)) {
      out[k] = v;
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const subMatched: Record<string, unknown> = {};
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (
          sk.toLowerCase().includes(q) ||
          String(sv ?? '')
            .toLowerCase()
            .includes(q)
        ) {
          subMatched[sk] = sv;
        }
      }
      if (Object.keys(subMatched).length > 0) {
        out[k] = subMatched;
      }
      continue;
    }
    if (
      String(v ?? '')
        .toLowerCase()
        .includes(q)
    ) {
      out[k] = v;
    }
  }
  return out;
}

/** 构造安全的只读取证 AI 诊断提示词，可针对当前筛选视图或单条日志发起排障。 */
export function buildLogAiDiagnosePrompt(
  state: LogInsightsFilterState,
  summary: LogSummaryResponse | null,
  event?: LogEvent,
): string {
  const timeDesc = state.customRange
    ? `${state.customRange.startIso} ~ ${state.customRange.endIso}`
    : `最近 ${state.timePreset}`;

  if (event) {
    const lines = [
      '请作为 KubeSight SRE 助手，结合以下结构化访问日志做只读取证与异常原因分析；若需执行任何集群变更操作，务必通过人工审批门控展示改前→改后 Diff：',
      `- 时间戳: ${event.timestamp}`,
      `- 主机 / 来源: ${event.host_id || '-'} (${event.source_type || '-'})${event.host ? ` · Host: ${event.host}` : ''}`,
      `- 请求: ${event.method || '-'} ${event.path || '/'}${event.query_string ? `?${event.query_string.slice(0, 120)}` : ''}`,
      `- 状态码 / 耗时: HTTP ${event.status ?? '-'} (${event.status_class || '-'}) · ${formatLatencyMs(event.latency_ms)}`,
      `- 客户端 IP: ${event.client_ip || '-'}${event.country ? ` (${event.country})` : ''}`,
    ];
    if (event.upstream_addr || event.upstream_status) {
      lines.push(
        `- 上游后端: ${event.upstream_addr || '-'} (status=${event.upstream_status || '-'}, latency=${formatLatencyMs(event.upstream_latency_ms ?? 0)})`,
      );
    }
    if (event.request_id) {
      lines.push(`- Request ID: ${event.request_id}`);
    }
    if (event.message) {
      lines.push(`- 摘要消息: ${event.message.slice(0, 240)}`);
    }
    return lines.join('\n');
  }

  const filterSummary = [
    state.excludeStatic ? '排除静态资源' : '含静态资源',
    state.excludeInternalPoll ? '排除自身轮询' : '含自身轮询',
    ...(state.minLatencyMs ? [`耗时 >= ${state.minLatencyMs}ms`] : []),
    ...(state.search.trim() ? [`关键词="${state.search.trim().slice(0, 80)}"`] : []),
    ...state.chips.map((c) => `${c.field} ${getLogOperatorLabel(c.op)} ${c.value}`),
  ].join('，');

  const lines = [
    '请作为 KubeSight SRE 助手，分析当前日志洞察视图的流量与异常特征，给出只读排查思路与优先核查项；若涉及写操作必须走人工审批门控：',
    `- 时间窗口: ${timeDesc}`,
    `- 筛选条件: ${filterSummary}`,
  ];
  if (summary) {
    lines.push(
      `- 请求概览: 总计 ${summary.total} 次（2xx=${summary.ok_2xx} / 3xx=${summary.redir_3xx} / 4xx=${summary.err_4xx} / 5xx=${summary.err_5xx}，错误率 ${summary.error_rate_pct.toFixed(2)}%）`,
      `- 延迟分位: avg=${summary.avg_latency_ms}ms, P50=${summary.p50_latency_ms}ms, P95=${summary.p95_latency_ms}ms, P99=${summary.p99_latency_ms}ms`,
      `- 覆盖维度: 独立 IP ${summary.unique_ips} 个，独立路径 ${summary.unique_paths} 个`,
    );
  }
  return lines.join('\n');
}

export function formatLogTimestamp(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatShortTime(isoOrMs: string | number): string {
  const d = typeof isoOrMs === 'number' ? new Date(isoOrMs) : new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms >= 1) return `${Math.round(ms)}ms`;
  if (ms === 0) return '0ms';
  return `${ms.toFixed(2).replace(/\.?0+$/, '')}ms`;
}

/** 格式化分面占比：当 hits < totalHits 时严禁向上舍入成 100%（例如 390/391 显示 99.7%）。 */
export function formatFacetPct(pct: number, hits: number, totalHits: number): string {
  if (!Number.isFinite(pct) || hits <= 0 || pct <= 0) return '0%';
  const isStrictlyPartial = totalHits > 0 && hits < totalHits;
  if (isStrictlyPartial) {
    if (pct >= 99.9) return '99.9%';
    if (pct >= 99) {
      const floored = Math.min(99.9, Math.floor(pct * 10) / 10);
      return `${floored.toFixed(1)}%`;
    }
  } else if (pct >= 99.95) {
    return '100%';
  }
  if (pct >= 1) return `${Math.round(pct)}%`;
  return `${Math.max(0.1, pct).toFixed(1)}%`;
}

/** 计算柱/折线趋势图的友好纵轴上限（Nice Numbers，确保 0 / mid / max 均为整洁整数刻度）。 */
export function computeNiceYAxisMax(peak: number): number {
  if (!Number.isFinite(peak) || peak <= 0) return 4;
  if (peak <= 10) {
    for (const candidate of [2, 4, 6, 8, 10]) {
      if (peak <= candidate) return candidate;
    }
  }
  const exp = Math.floor(Math.log10(peak));
  const base = 10 ** exp;
  const scaled = peak / base;
  for (const mult of [1, 2, 3, 4, 5, 6, 8, 10]) {
    if (scaled <= mult) return mult * base;
  }
  return 10 * base;
}

export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('en-US');
}

export function formatBytesCompact(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.round(bytes)} B`;
}

const HTTP_STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  206: 'Partial',
  301: 'Moved',
  302: 'Found',
  304: 'Not Modified',
  307: 'Redirect',
  308: 'Redirect',
  400: 'Bad Req',
  401: 'Unauth',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method NA',
  408: 'Timeout',
  413: 'Too Large',
  429: 'Rate Limit',
  499: 'Client Cls',
  500: 'Server Err',
  502: 'Bad GW',
  503: 'Unavail',
  504: 'GW Timeout',
};

export function formatStatusPill(status?: number): string {
  if (!status || status <= 0) return '-';
  const txt = HTTP_STATUS_TEXT[status];
  return txt ? `${status} ${txt}` : String(status);
}

const JSON_POST_HEADERS = {
  'Content-Type': 'application/json',
  'X-KubeSight-Auth': '1',
};

function mergeAbortSignal(caller?: AbortSignal, timeoutMs = 15000): AbortSignal {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!caller) return timeoutSig;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([caller, timeoutSig]);
  }
  return caller;
}

async function coreLogsFetch<T>(
  path: string,
  init: RequestInit,
  callerSignal?: AbortSignal,
  timeoutMs = 15000,
): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    signal: mergeAbortSignal(callerSignal, timeoutMs),
  });

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    let message = `日志洞察接口请求失败 (HTTP ${res.status})`;
    if (data && typeof data === 'object' && 'error' in data) {
      const errObj = (data as { error?: unknown }).error;
      if (typeof errObj === 'string' && errObj) {
        message = errObj;
      } else if (
        errObj &&
        typeof errObj === 'object' &&
        'message' in errObj &&
        typeof (errObj as { message?: unknown }).message === 'string'
      ) {
        message = (errObj as { message: string }).message;
      }
    }
    throw new Error(message);
  }

  return data as T;
}

export function fetchLogSchema(signal?: AbortSignal): Promise<LogSchemaResponse> {
  return coreLogsFetch<LogSchemaResponse>(
    '/core/v1/logs/schema',
    { method: 'GET' },
    signal,
    10000,
  );
}

export function queryLogEvents(
  state: LogInsightsFilterState,
  opts: {
    limit?: number;
    offset?: number;
    pinnedRange?: { start: string; end: string } | null;
  } = {},
  signal?: AbortSignal,
): Promise<LogQueryResponse> {
  const base = buildBaseLogQueryRequest(state);
  const payload: LogQueryRequest = {
    ...base,
    ...(opts.pinnedRange ? { start: opts.pinnedRange.start, end: opts.pinnedRange.end } : {}),
    limit: opts.limit ?? 100,
    offset: opts.offset ?? 0,
    sort: state.sort,
  };
  return coreLogsFetch<LogQueryResponse>(
    '/core/v1/logs/query',
    {
      method: 'POST',
      headers: JSON_POST_HEADERS,
      body: JSON.stringify(payload),
    },
    signal,
    18000,
  );
}

export function queryLogHits(
  state: LogInsightsFilterState,
  opts: { fieldsLimit?: number; step?: string } = {},
  signal?: AbortSignal,
): Promise<LogHitsResponse> {
  const payload: LogQueryRequest = {
    ...buildBaseLogQueryRequest(state),
    group_by: state.groupBy || 'status_class',
    fields_limit: opts.fieldsLimit ?? 8,
    ...(opts.step ? { step: opts.step } : {}),
  };
  return coreLogsFetch<LogHitsResponse>(
    '/core/v1/logs/hits',
    {
      method: 'POST',
      headers: JSON_POST_HEADERS,
      body: JSON.stringify(payload),
    },
    signal,
    18000,
  );
}

export function queryLogFacets(
  state: LogInsightsFilterState,
  fields: string[] = [...DEFAULT_FACET_FIELDS],
  facetLimit = 15,
  signal?: AbortSignal,
): Promise<LogFacetsResponse> {
  const payload: LogQueryRequest = {
    ...buildBaseLogQueryRequest(state),
    fields,
    facet_limit: facetLimit,
  };
  return coreLogsFetch<LogFacetsResponse>(
    '/core/v1/logs/facets',
    {
      method: 'POST',
      headers: JSON_POST_HEADERS,
      body: JSON.stringify(payload),
    },
    signal,
    18000,
  );
}

export function queryLogSummary(
  state: LogInsightsFilterState,
  signal?: AbortSignal,
): Promise<LogSummaryResponse> {
  const payload = buildBaseLogQueryRequest(state);
  return coreLogsFetch<LogSummaryResponse>(
    '/core/v1/logs/summary',
    {
      method: 'POST',
      headers: JSON_POST_HEADERS,
      body: JSON.stringify(payload),
    },
    signal,
    18000,
  );
}
