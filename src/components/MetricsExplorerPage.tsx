// KubeSight 指标查询台、查询历史与服务自动发现监控页

import {
  Activity,
  ArrowLeft,
  BarChart3,
  Bot,
  Clock,
  Code2,
  History,
  Layers,
  LineChart,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Server,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PROMQL_PRESETS,
  appendQueryHistory,
  clearQueryHistory,
  computeRecommendedStep,
  discoverExporterServices,
  executePromExplorerQuery,
  fetchPromMetricNames,
  loadQueryHistory,
  type DiscoveredServiceJob,
  type ExplorerChartType,
  type ExplorerQueryMode,
  type ExplorerQueryResult,
  type QueryHistoryEntry,
} from '@/lib/metricsExplorerApi';
import { ExplorerChart } from './ExplorerChart';

export type MetricsSubTab = 'explorer' | 'history' | 'services';

interface MetricsExplorerPageProps {
  activeCluster: string;
  initialQuery?: { query: string; nonce: number };
  onQuickDiagnose: (agentName: string, prompt: string, title?: string) => void;
}

const TIME_WINDOWS = [
  { label: '最近 15 分钟', minutes: 15 },
  { label: '最近 1 小时', minutes: 60 },
  { label: '最近 3 小时', minutes: 180 },
  { label: '最近 6 小时', minutes: 360 },
  { label: '最近 12 小时', minutes: 720 },
  { label: '最近 24 小时', minutes: 1440 },
];

const CATEGORY_META: Record<DiscoveredServiceJob['category'], { label: string; cls: string }> = {
  k8s: { label: 'K8s 核心', cls: 'border-info-line bg-info-soft text-info-ink' },
  host: { label: '主机节点', cls: 'border-ok-line bg-ok-soft text-ok-ink' },
  exporter: { label: '中间件 / Exporter', cls: 'border-warn-line bg-warn-soft text-warn-ink' },
  app: { label: '业务服务', cls: 'border-line bg-chip text-ink-2' },
};

function formatNumberSmart(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '--';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  if (abs >= 10) return v.toFixed(2);
  return v.toFixed(4).replace(/\.?0+$/, '');
}

export function MetricsExplorerPage({
  activeCluster,
  initialQuery,
  onQuickDiagnose,
}: MetricsExplorerPageProps) {
  const [subTab, setSubTab] = useState<MetricsSubTab>('explorer');

  // Explorer state
  const [queryText, setQueryText] = useState(
    () => initialQuery?.query || PROMQL_PRESETS[0].query,
  );
  const [appliedNonce, setAppliedNonce] = useState(initialQuery?.nonce ?? 0);
  const [mode, setMode] = useState<ExplorerQueryMode>('range');
  const [windowMinutes, setWindowMinutes] = useState(60);
  const [stepSec, setStepSec] = useState<number>(0); // 0 = auto
  const [scopeToCluster, setScopeToCluster] = useState(true);
  const [chartType, setChartType] = useState<ExplorerChartType>('line');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ExplorerQueryResult | null>(null);
  const [history, setHistory] = useState<QueryHistoryEntry[]>(() => loadQueryHistory());
  const [historySearch, setHistorySearch] = useState('');

  // Metric name autocomplete
  const [metricNames, setMetricNames] = useState<string[]>([]);
  const [showMetricHints, setShowMetricHints] = useState(false);

  // Service auto-discovery state
  const [services, setServices] = useState<DiscoveredServiceJob[]>([]);
  const [loadingServices, setLoadingServices] = useState(false);
  const [serviceSearch, setServiceSearch] = useState('');
  const [selectedService, setSelectedService] = useState<DiscoveredServiceJob | null>(null);
  const [serviceDetailLoading, setServiceDetailLoading] = useState(false);
  const [serviceUpRes, setServiceUpRes] = useState<ExplorerQueryResult | null>(null);
  const [serviceDurRes, setServiceDurRes] = useState<ExplorerQueryResult | null>(null);
  const [serviceSampRes, setServiceSampRes] = useState<ExplorerQueryResult | null>(null);

  const runQuery = useCallback(
    async (override?: {
      query?: string;
      mode?: ExplorerQueryMode;
      windowMinutes?: number;
      stepSec?: number;
      scopeToCluster?: boolean;
    }) => {
      const q = (override?.query ?? queryText).trim();
      const qMode = override?.mode ?? mode;
      const qWin = override?.windowMinutes ?? windowMinutes;
      const qStep = override?.stepSec ?? stepSec;
      const qScope = override?.scopeToCluster ?? scopeToCluster;
      if (!q) return;

      setRunning(true);
      const res = await executePromExplorerQuery({
        query: q,
        clusterId: activeCluster,
        scopeToCluster: qScope,
        mode: qMode,
        windowMinutes: qWin,
        stepSec: qStep > 0 ? qStep : computeRecommendedStep(qWin),
      });
      setResult(res);
      setRunning(false);

      const entry: QueryHistoryEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        clusterId: qScope ? activeCluster : 'global',
        mode: qMode,
        query: q,
        windowMinutes: qWin,
        stepSec: res.stepSec,
        seriesCount: res.series.length,
        sampleCount: res.totalSamples,
        latencyMs: res.latencyMs,
        ok: !res.error,
        error: res.error,
      };
      setHistory(appendQueryHistory(entry));
    },
    [queryText, mode, windowMinutes, stepSec, scopeToCluster, activeCluster],
  );

  // Sync deep-linked PromQL query when navigated from Alerts Center
  if (initialQuery && initialQuery.nonce > 0 && initialQuery.nonce !== appliedNonce) {
    setAppliedNonce(initialQuery.nonce);
    if (initialQuery.query) {
      setQueryText(initialQuery.query);
      setSubTab('explorer');
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      const names = await fetchPromMetricNames();
      if (active) setMetricNames(names);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Run initial query once on mount or when deep-link nonce updates
  useEffect(() => {
    let cancelled = false;
    const targetQ = initialQuery?.query || PROMQL_PRESETS[0].query;
    (async () => {
      const res = await executePromExplorerQuery({
        query: targetQ,
        clusterId: activeCluster,
        scopeToCluster: true,
        mode: 'range',
        windowMinutes: 60,
        stepSec: 30,
      });
      if (!cancelled) setResult(res);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeCluster, initialQuery?.nonce, initialQuery?.query]);

  const loadServices = useCallback(async () => {
    setLoadingServices(true);
    const list = await discoverExporterServices(activeCluster);
    setServices(list);
    setLoadingServices(false);
  }, [activeCluster]);

  useEffect(() => {
    if (subTab !== 'services') return;
    let active = true;
    (async () => {
      const list = await discoverExporterServices(activeCluster);
      if (active) setServices(list);
    })();
    return () => {
      active = false;
    };
  }, [subTab, activeCluster]);

  const openServiceDetail = async (svc: DiscoveredServiceJob) => {
    setSelectedService(svc);
    setServiceDetailLoading(true);
    const safeJob = svc.job.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const [uRes, dRes, sRes] = await Promise.all([
      executePromExplorerQuery({
        query: `up{job="${safeJob}"}`,
        clusterId: activeCluster,
        scopeToCluster: true,
        mode: 'range',
        windowMinutes: 60,
        stepSec: 60,
      }),
      executePromExplorerQuery({
        query: `scrape_duration_seconds{job="${safeJob}"} * 1000`,
        clusterId: activeCluster,
        scopeToCluster: true,
        mode: 'range',
        windowMinutes: 60,
        stepSec: 60,
      }),
      executePromExplorerQuery({
        query: `scrape_samples_scraped{job="${safeJob}"}`,
        clusterId: activeCluster,
        scopeToCluster: true,
        mode: 'range',
        windowMinutes: 60,
        stepSec: 60,
      }),
    ]);
    setServiceUpRes(uRes);
    setServiceDurRes(dRes);
    setServiceSampRes(sRes);
    setServiceDetailLoading(false);
  };

  const metricSuggestions = useMemo(() => {
    if (!showMetricHints || metricNames.length === 0) return [];
    const token = queryText.split(/[\s(){},[\]+=<>!~/*-]+/).pop()?.toLowerCase() || '';
    if (token.length < 2) return [];
    return metricNames.filter((n) => n.toLowerCase().includes(token)).slice(0, 8);
  }, [showMetricHints, metricNames, queryText]);

  const filteredHistory = useMemo(() => {
    const kw = historySearch.trim().toLowerCase();
    if (!kw) return history;
    return history.filter(
      (h) => h.query.toLowerCase().includes(kw) || h.clusterId.toLowerCase().includes(kw),
    );
  }, [history, historySearch]);

  const filteredServices = useMemo(() => {
    const kw = serviceSearch.trim().toLowerCase();
    if (!kw) return services;
    return services.filter((s) => s.job.toLowerCase().includes(kw));
  }, [services, serviceSearch]);

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-5 sm:px-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-line-subtle bg-surface px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-info-line bg-info-soft text-info-ink">
            <Code2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-ink">指标查询与服务自动发现</h1>
            <p className="mt-0.5 text-[13px] text-muted">
              多集群 PromQL 交互式表达式调试台、查询历史回溯，以及按 Prometheus Job 自动发现并生成 Exporter 服务监控页。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="rounded-full border border-line-subtle bg-well px-3 py-1 font-medium text-ink">
            当前数据源：Prometheus · 集群 {activeCluster}
          </span>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line-subtle pb-2.5">
        {(
          [
            { id: 'explorer', label: '表达式查询', icon: Code2 },
            { id: 'history', label: `查询历史 (${history.length})`, icon: History },
            { id: 'services', label: '服务自动发现监控', icon: Layers },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSubTab(tab.id);
                if (tab.id !== 'services') setSelectedService(null);
              }}
              className={`ks-tap inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                active ? 'bg-cta text-cta-fg' : 'text-ink-2 hover:bg-chip hover:text-ink'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ==================== TAB 1: PROMQL EXPLORER ==================== */}
      {subTab === 'explorer' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <div className="md:col-span-3">
                <label className="mb-1 block text-xs text-muted">查询范围</label>
                <select
                  value={scopeToCluster ? 'cluster' : 'global'}
                  onChange={(e) => setScopeToCluster(e.target.value === 'cluster')}
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:outline-none"
                >
                  <option value="cluster">当前集群 ({activeCluster})</option>
                  <option value="global">全局跨集群（原始 PromQL）</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs text-muted">查询模式</label>
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ExplorerQueryMode)}
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:outline-none"
                >
                  <option value="range">区间趋势 (Range)</option>
                  <option value="instant">瞬时值 (Instant)</option>
                </select>
              </div>
              <div className="md:col-span-3">
                <label className="mb-1 block text-xs text-muted">快捷时间</label>
                <select
                  value={windowMinutes}
                  disabled={mode === 'instant'}
                  onChange={(e) => setWindowMinutes(Number(e.target.value))}
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink disabled:opacity-50 focus:outline-none"
                >
                  {TIME_WINDOWS.map((w) => (
                    <option key={w.minutes} value={w.minutes}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs text-muted">步长 (Step)</label>
                <select
                  value={stepSec}
                  disabled={mode === 'instant'}
                  onChange={(e) => setStepSec(Number(e.target.value))}
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink disabled:opacity-50 focus:outline-none"
                >
                  <option value={0}>自动 ({computeRecommendedStep(windowMinutes)}s)</option>
                  <option value={15}>15s</option>
                  <option value={30}>30s</option>
                  <option value={60}>60s</option>
                  <option value={300}>5m</option>
                </select>
              </div>
              <div className="flex items-end md:col-span-2">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void runQuery()}
                  className="ks-tap inline-flex h-[38px] w-full items-center justify-center gap-1.5 rounded-lg bg-cta px-4 text-sm font-medium text-cta-fg hover:bg-cta-hover disabled:opacity-60"
                >
                  {running ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  执行查询
                </button>
              </div>
            </div>

            {/* PromQL Input */}
            <div className="relative">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-medium text-ink-2">PromQL 表达式（Ctrl+Enter 快速执行）</span>
                {result?.resolvedQuery && result.resolvedQuery !== result.rawQuery && (
                  <span className="truncate text-xs text-muted">
                    已自动注入集群隔离标签：{activeCluster}
                  </span>
                )}
              </div>
              <textarea
                rows={2}
                value={queryText}
                onFocus={() => setShowMetricHints(true)}
                onBlur={() => window.setTimeout(() => setShowMetricHints(false), 160)}
                onChange={(e) => setQueryText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void runQuery();
                  }
                }}
                placeholder="输入 PromQL，例如：sum by (namespace, pod) (rate(container_cpu_usage_seconds_total[5m]))"
                className="ks-code w-full rounded-xl border border-line bg-code px-3.5 py-2.5 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
              />

              {metricSuggestions.length > 0 && (
                <div className="absolute left-0 right-0 top-full z-20 mt-1 rounded-xl border border-line bg-elevated p-1.5 shadow-lg">
                  <div className="px-2 py-1 text-xs text-muted">指标自动补全</div>
                  {metricSuggestions.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        const next = queryText.replace(/[a-zA-Z0-9_:]+$/, name);
                        setQueryText(next);
                        setShowMetricHints(false);
                      }}
                      className="ks-code block w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-chip"
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Quick Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted">常用模板：</span>
              {PROMQL_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.desc}
                  onClick={() => {
                    setQueryText(p.query);
                    void runQuery({ query: p.query });
                  }}
                  className="ks-tap rounded-lg border border-line-subtle bg-well px-2.5 py-1 text-xs text-ink-2 hover:border-line-strong hover:text-ink"
                >
                  {p.title}
                </button>
              ))}
            </div>
          </div>

          {/* Query Result Visualization */}
          <div className="space-y-4 rounded-2xl border border-line-subtle bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Activity className="h-4 w-4 text-info" />
                  查询结果
                </div>
                {result && !result.error && (
                  <div className="flex items-center gap-3 text-xs tabular-nums text-muted">
                    <span>
                      <strong className="text-ink">{result.series.length}</strong> 序列
                    </span>
                    <span>
                      <strong className="text-ink">{result.totalSamples}</strong> 样本
                    </span>
                    <span>
                      <strong className="text-ink">{result.latencyMs}ms</strong> 耗时
                    </span>
                    <span>Resolution: {result.stepSec}s</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                {result && !result.error && result.series.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const topSummary = result.series
                        .slice(0, 6)
                        .map((s) => `- ${s.label}: ${formatNumberSmart(s.latest)}`)
                        .join('\n');
                      onQuickDiagnose(
                        'sre-orchestrator',
                        `我在集群 ${activeCluster} 执行了以下 PromQL 查询，请帮我解读数据是否异常、是否存在瓶颈：\nPromQL: \`${result.resolvedQuery}\`\n最新采样结果（前 6 条）：\n${topSummary}`,
                        '解读 PromQL 指标',
                      );
                    }}
                    className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-info-line bg-info-soft px-2.5 py-1.5 text-xs font-medium text-info-ink"
                  >
                    <Bot className="h-3.5 w-3.5" />
                    交给 AI 解读
                  </button>
                )}

                <div className="inline-flex rounded-lg border border-line-subtle bg-well p-0.5">
                  {(
                    [
                      { id: 'area', label: '面积图', icon: TrendingUp },
                      { id: 'line', label: '折线图', icon: LineChart },
                      { id: 'bar', label: '柱状图', icon: BarChart3 },
                    ] as const
                  ).map((ct) => {
                    const Icon = ct.icon;
                    const active = chartType === ct.id;
                    return (
                      <button
                        key={ct.id}
                        type="button"
                        onClick={() => setChartType(ct.id)}
                        className={`ks-tap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          active ? 'bg-cta text-cta-fg' : 'text-ink-2 hover:text-ink'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {ct.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {result?.error ? (
              <div className="rounded-xl border border-err-line bg-err-soft px-4 py-3 text-[13px] text-err-ink">
                {result.error}
              </div>
            ) : (
              <ExplorerChart
                series={result?.series ?? []}
                chartType={chartType}
                height={280}
                emptyText={running ? '正在执行 PromQL 查询…' : '暂无匹配数据，请调整表达式或时间范围'}
              />
            )}

            {/* Series Latest Value Table */}
            {result && result.series.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-line-subtle">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line-subtle bg-well/60 text-muted">
                      <th className="px-3 py-2 font-medium">Series ({result.series.length})</th>
                      <th className="px-3 py-2 text-right font-medium">最新值</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {result.series.map((s) => (
                      <tr key={s.id} className="hover:bg-surface-hover">
                        <td className="ks-code max-w-[680px] truncate px-3 py-2 text-ink-2">
                          {Object.entries(s.labels)
                            .map(([k, v]) => `${k}="${v}"`)
                            .join(', ') || s.label}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums text-ink">
                          {formatNumberSmart(s.latest)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 2: QUERY HISTORY ==================== */}
      {subTab === 'history' && (
        <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="搜索历史 PromQL 或集群名..."
                className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-9 pr-3 text-sm text-ink placeholder:text-muted focus:outline-none"
              />
            </div>

            {history.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearQueryHistory();
                  setHistory([]);
                }}
                className="ks-tap inline-flex items-center gap-1 rounded-lg border border-err-line bg-err-soft px-3 py-1.5 text-xs text-err-ink"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空历史
              </button>
            )}
          </div>

          {filteredHistory.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-subtle bg-well/50 py-12 text-center text-sm text-muted">
              暂无查询历史记录。在「表达式查询」中执行查询后将自动记录在此。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line-subtle text-muted">
                    <th className="py-2 pr-3 font-medium">时间</th>
                    <th className="py-2 pr-3 font-medium">集群</th>
                    <th className="py-2 pr-3 font-medium">模式</th>
                    <th className="py-2 pr-3 font-medium">PromQL</th>
                    <th className="py-2 pr-3 font-medium">序列 / 样本</th>
                    <th className="py-2 pr-3 font-medium">耗时</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {filteredHistory.map((h) => (
                    <tr key={h.id} className="hover:bg-surface-hover">
                      <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-muted">
                        {new Date(h.timestamp).toLocaleString('zh-CN', {
                          month: '2-digit',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded border border-line-subtle bg-well px-1.5 py-px text-ink-2">
                          {h.clusterId}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-ink-2">{h.mode}</td>
                      <td className="ks-code max-w-[340px] truncate py-2.5 pr-3 text-ink">
                        {h.query}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-ink-2">
                        {h.seriesCount} / {h.sampleCount}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums text-muted">
                        {h.latencyMs}ms
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`rounded-full px-2 py-0.5 font-medium ${
                            h.ok ? 'bg-ok-soft text-ok-ink' : 'bg-err-soft text-err-ink'
                          }`}
                        >
                          {h.ok ? '成功' : '失败'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setQueryText(h.query);
                            setMode(h.mode);
                            setWindowMinutes(h.windowMinutes);
                            setSubTab('explorer');
                            void runQuery({
                              query: h.query,
                              mode: h.mode,
                              windowMinutes: h.windowMinutes,
                            });
                          }}
                          className="ks-tap rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                        >
                          再次执行
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: AUTO-DISCOVERED SERVICE MONITORING ==================== */}
      {subTab === 'services' && !selectedService && (
        <div className="space-y-4 rounded-2xl border border-line-subtle bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">按 Exporter Job 自动发现服务监控页</h2>
              <p className="text-xs text-muted">
                自动扫描集群 <span className="font-medium text-ink">{activeCluster}</span> 的所有 Prometheus 抓取任务（含 node-exporter、kube-state-metrics、Redis/MySQL 等中间件 Exporter），为每个 Job 自动生成可用性、耗时与样本监控页。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={serviceSearch}
                  onChange={(e) => setServiceSearch(e.target.value)}
                  placeholder="搜索 Job 名称..."
                  className="rounded-lg border border-line bg-canvas py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-muted focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadServices()}
                disabled={loadingServices}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 hover:bg-chip hover:text-ink"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingServices ? 'animate-spin' : ''}`} />
                重新扫描
              </button>
            </div>
          </div>

          {loadingServices && services.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-14 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在自动发现集群监控目标…
            </div>
          ) : filteredServices.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-subtle bg-well/50 py-12 text-center text-sm text-muted">
              当前集群暂未发现活跃的 Exporter 抓取任务
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {filteredServices.map((svc) => {
                const cat = CATEGORY_META[svc.category];
                const healthy = svc.instancesUp === svc.instancesTotal && svc.instancesTotal > 0;
                return (
                  <div
                    key={svc.job}
                    className="ks-card-interactive flex flex-col justify-between rounded-2xl border border-line-subtle bg-canvas/70 p-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                              healthy ? 'bg-ok' : 'bg-err'
                            }`}
                          />
                          <div className="truncate text-sm font-semibold text-ink">{svc.job}</div>
                        </div>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${cat.cls}`}>
                          {cat.label}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-xl border border-line-subtle bg-surface px-3 py-2 text-center">
                        <div>
                          <div className="text-xs text-muted">在线实例</div>
                          <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
                            {svc.instancesUp}/{svc.instancesTotal}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs text-muted">采集耗时</div>
                          <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
                            {svc.avgScrapeMs !== null ? `${svc.avgScrapeMs.toFixed(1)}ms` : '--'}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs text-muted">采集样本</div>
                          <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">
                            {formatNumberSmart(svc.totalSamples)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3.5 flex items-center justify-between pt-2 border-t border-line-subtle">
                      <span className="text-xs text-muted">
                        成功率 <strong className="tabular-nums text-ink">{svc.successRate.toFixed(1)}%</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => void openServiceDetail(svc)}
                        className="ks-tap inline-flex items-center gap-1 rounded-lg border border-info-line bg-info-soft px-3 py-1 text-xs font-medium text-info-ink hover:opacity-90"
                      >
                        打开监控页 →
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== AUTO-GENERATED SERVICE DETAIL DASHBOARD ==================== */}
      {subTab === 'services' && selectedService && (
        <div className="space-y-4">
          {/* Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line-subtle bg-surface px-4 py-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedService(null)}
                className="ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-canvas text-ink-2 hover:text-ink"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <div>
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-info" />
                  <span className="text-base font-semibold text-ink">{selectedService.job}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-xs ${CATEGORY_META[selectedService.category].cls}`}>
                    {CATEGORY_META[selectedService.category].label}
                  </span>
                </div>
                <div className="text-xs text-muted">
                  集群 {activeCluster} · 按 Job 自动发现并生成的专属监控视图
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const q = `up{job="${selectedService.job}"}`;
                  setQueryText(q);
                  setSelectedService(null);
                  setSubTab('explorer');
                  void runQuery({ query: q });
                }}
                className="ks-tap rounded-lg border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 hover:bg-chip hover:text-ink"
              >
                在表达式查询台调试
              </button>
              <button
                type="button"
                onClick={() =>
                  onQuickDiagnose(
                    'sre-orchestrator',
                    `请帮我巡检集群 ${activeCluster} 中的监控服务 Job「${selectedService.job}」：当前在线实例 ${selectedService.instancesUp}/${selectedService.instancesTotal}，采集成功率 ${selectedService.successRate.toFixed(1)}%，平均采集耗时 ${selectedService.avgScrapeMs?.toFixed(1) ?? '--'}ms，采集样本数 ${selectedService.totalSamples}。请核查其健康状态与潜在异常。`,
                    `巡检 · ${selectedService.job}`,
                  )
                }
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3 py-1.5 text-xs font-medium text-cta-fg hover:bg-cta-hover"
              >
                <Bot className="h-3.5 w-3.5" />
                AI 巡检该服务
              </button>
            </div>
          </div>

          {/* 6 Meta KPI Cards (inspired by ailops Redis page) */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: '任务标识', value: selectedService.job, sub: '自动识别 Job' },
              { label: '实例总数', value: String(selectedService.instancesTotal), sub: '实时值' },
              { label: '在线实例', value: String(selectedService.instancesUp), sub: 'up == 1' },
              {
                label: '采集成功率',
                value: `${selectedService.successRate.toFixed(1)}%`,
                sub: '实时值',
              },
              {
                label: '平均采集耗时',
                value:
                  selectedService.avgScrapeMs !== null
                    ? `${selectedService.avgScrapeMs.toFixed(1)} ms`
                    : '--',
                sub: 'scrape_duration',
              },
              {
                label: '采集样本数',
                value: formatNumberSmart(selectedService.totalSamples),
                sub: 'scrape_samples',
              },
            ].map((card) => (
              <div
                key={card.label}
                className="rounded-xl border border-line-subtle bg-surface px-3.5 py-3"
              >
                <div className="text-xs text-muted">{card.label}</div>
                <div className="mt-1 truncate text-lg font-semibold tabular-nums text-ink">
                  {card.value}
                </div>
                <div className="mt-0.5 text-xs text-muted">{card.sub}</div>
              </div>
            ))}
          </div>

          {/* Auto-generated Charts */}
          {serviceDetailLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-line-subtle bg-surface py-16 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在拉取该服务的近 1 小时指标曲线…
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-line-subtle bg-surface p-4">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-ink">实例存活状态 (up)</div>
                    <div className="text-xs text-muted">1 表示抓取目标正常在线</div>
                  </div>
                  <Clock className="h-4 w-4 text-muted" />
                </div>
                <ExplorerChart series={serviceUpRes?.series ?? []} chartType="line" height={210} />
              </div>

              <div className="rounded-2xl border border-line-subtle bg-surface p-4">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-ink">指标采集耗时 (ms)</div>
                    <div className="text-xs text-muted">scrape_duration_seconds × 1000</div>
                  </div>
                  <Activity className="h-4 w-4 text-muted" />
                </div>
                <ExplorerChart series={serviceDurRes?.series ?? []} chartType="area" height={210} />
              </div>

              <div className="rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-2">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-ink">每次抓取样本量 (scrape_samples_scraped)</div>
                    <div className="text-xs text-muted">监控指标基数变化，防止高基数膨胀</div>
                  </div>
                </div>
                <ExplorerChart series={serviceSampRes?.series ?? []} chartType="bar" height={200} />
              </div>
            </div>
          )}

          {/* Instance Table */}
          <div className="rounded-2xl border border-line-subtle bg-surface p-4">
            <div className="mb-3 text-sm font-semibold text-ink">
              已发现实例列表 ({selectedService.instances.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-line-subtle text-muted">
                    <th className="py-2 pr-3 font-medium">实例端点 (Instance)</th>
                    <th className="py-2 pr-3 font-medium">命名空间 / Pod</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 pr-3 font-medium">采集耗时</th>
                    <th className="py-2 text-right font-medium">采集样本</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {selectedService.instances.map((inst) => (
                    <tr key={inst.instance} className="hover:bg-surface-hover">
                      <td className="ks-code py-2.5 pr-3 text-ink">{inst.instance}</td>
                      <td className="py-2.5 pr-3 text-ink-2">
                        {inst.namespace || '--'}
                        {inst.pod ? ` / ${inst.pod}` : ''}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`rounded-full px-2 py-0.5 font-medium ${
                            inst.up ? 'bg-ok-soft text-ok-ink' : 'bg-err-soft text-err-ink'
                          }`}
                        >
                          {inst.up ? '在线' : '离线'}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums text-ink-2">
                        {inst.scrapeMs !== null ? `${inst.scrapeMs.toFixed(2)} ms` : '--'}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-ink">
                        {inst.samples !== null ? inst.samples : '--'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
