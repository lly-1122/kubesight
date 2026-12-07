// KubeSight 日志洞察（#/logs）三区联动主工作区：左侧分面排行 + 顶部筛选/降噪芯片与趋势图 + 底部结构化日志表与可展开 JSON 详情。

import {
  AlertTriangle,
  Clock,
  Code2,
  Filter,
  Gauge,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LogEventsTable } from '@/components/LogEventsTable';
import { LogFacetRail } from '@/components/LogFacetRail';
import { LogHitsChart } from '@/components/LogHitsChart';
import {
  DEFAULT_FACET_FIELDS,
  DEFAULT_FILTERABLE_FIELDS,
  DEFAULT_GROUP_BY_FIELDS,
  DEFAULT_LOG_FILTER_STATE,
  LOG_TIME_PRESETS,
  addCustomFilterChip,
  buildLogAiDiagnosePrompt,
  fetchLogSchema,
  formatCompactCount,
  formatLatencyMs,
  getFacetChipSelection,
  getLogFieldLabel,
  getLogOperatorLabel,
  queryLogEvents,
  queryLogFacets,
  queryLogHits,
  queryLogSummary,
  removeFilterChip,
  toggleFacetChip,
  validateCustomFilterInput,
  type LogEvent,
  type LogFacetGroup,
  type LogFilterChip,
  type LogHitsResponse,
  type LogInsightsFilterState,
  type LogSchemaResponse,
  type LogSummaryResponse,
  type LogTimePreset,
} from '@/lib/logsApi';

interface LogInsightsPageProps {
  onAskAiPrefill: (prompt: string, agentName?: string) => void;
}

const PAGE_LIMIT = 100;

const CUSTOM_FILTER_OPS: ReadonlyArray<{ id: LogFilterChip['op']; label: string }> = [
  { id: 'eq', label: '等于 (=)' },
  { id: 'neq', label: '不等于 (≠)' },
  { id: 'prefix', label: '前缀匹配' },
  { id: 'not_prefix', label: '排除前缀' },
  { id: 'contains', label: '包含子串' },
  { id: 'not_contains', label: '不包含子串' },
];

export function LogInsightsPage({ onAskAiPrefill }: LogInsightsPageProps) {
  const [filterState, setFilterState] = useState<LogInsightsFilterState>(DEFAULT_LOG_FILTER_STATE);
  const [searchDraft, setSearchDraft] = useState('');
  const [railOpen, setRailOpen] = useState(true);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [showCompiledQuery, setShowCompiledQuery] = useState(false);

  // Custom filter popover state
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [draftField, setDraftField] = useState('path');
  const [draftOp, setDraftOp] = useState<LogFilterChip['op']>('prefix');
  const [draftValue, setDraftValue] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // Schema & facet field customization
  const [schema, setSchema] = useState<LogSchemaResponse | null>(null);
  const [activeFacetFields, setActiveFacetFields] = useState<string[]>([...DEFAULT_FACET_FIELDS]);

  // 3-zone data states
  const [summary, setSummary] = useState<LogSummaryResponse | null>(null);
  const [hits, setHits] = useState<LogHitsResponse | null>(null);
  const [facets, setFacets] = useState<LogFacetGroup[]>([]);
  const [facetsTotal, setFacetsTotal] = useState(0);
  const [events, setEvents] = useState<LogEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [compiledQuery, setCompiledQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [partialErrors, setPartialErrors] = useState<string[]>([]);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const queryWindowRef = useRef<{ start: string; end: string } | null>(null);

  // Load schema metadata once (preserve array ref when default_facets is unchanged to avoid double initial fetch)
  useEffect(() => {
    const controller = new AbortController();
    void fetchLogSchema(controller.signal)
      .then((s) => {
        setSchema(s);
        if (s.default_facets?.length) {
          const nextFields = s.default_facets.slice(0, 10);
          setActiveFacetFields((prev) =>
            prev.length === nextFields.length && prev.every((f, idx) => f === nextFields[idx])
              ? prev
              : nextFields,
          );
        }
      })
      .catch(() => {
        // Fallback defaults remain active if /schema is temporarily unavailable
      });
    return () => controller.abort();
  }, []);

  // Close custom filter popover on outside click / Escape
  useEffect(() => {
    if (!filterPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setFilterPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterPopoverOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [filterPopoverOpen]);

  // Unified 3-zone fetch whenever filterState, activeFacetFields, or manual refreshNonce changes
  const runLinkedQuery = useCallback(
    async (state: LogInsightsFilterState, facetFields: string[]) => {
      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const myReqId = ++reqIdRef.current;

      setLoading(true);
      setLoadingMore(false);
      setPartialErrors([]);
      queryWindowRef.current = null;

      const [summaryRes, hitsRes, facetsRes, queryRes] = await Promise.allSettled([
        queryLogSummary(state, controller.signal),
        queryLogHits(state, { fieldsLimit: 8 }, controller.signal),
        queryLogFacets(state, facetFields, 15, controller.signal),
        queryLogEvents(state, { limit: PAGE_LIMIT, offset: 0 }, controller.signal),
      ]);

      if (reqIdRef.current !== myReqId || controller.signal.aborted) {
        return;
      }

      const errs: string[] = [];

      if (summaryRes.status === 'fulfilled') {
        setSummary(summaryRes.value);
      } else {
        setSummary(null);
        errs.push(`概览指标：${summaryRes.reason instanceof Error ? summaryRes.reason.message : '加载失败'}`);
      }

      if (hitsRes.status === 'fulfilled') {
        setHits(hitsRes.value);
      } else {
        errs.push(`趋势图：${hitsRes.reason instanceof Error ? hitsRes.reason.message : '加载失败'}`);
      }

      if (facetsRes.status === 'fulfilled') {
        setFacets(facetsRes.value.facets ?? []);
        setFacetsTotal(facetsRes.value.total_hits ?? 0);
      } else {
        errs.push(`分面排行：${facetsRes.reason instanceof Error ? facetsRes.reason.message : '加载失败'}`);
      }

      if (queryRes.status === 'fulfilled') {
        setEvents(queryRes.value.items ?? []);
        setHasMore(Boolean(queryRes.value.has_more));
        setCompiledQuery(queryRes.value.compiled_query || '');
        if (queryRes.value.start && queryRes.value.end) {
          queryWindowRef.current = {
            start: queryRes.value.start,
            end: queryRes.value.end,
          };
        }
      } else {
        errs.push(`日志明细：${queryRes.reason instanceof Error ? queryRes.reason.message : '加载失败'}`);
      }

      setPartialErrors(errs);
      setLoading(false);
    },
    [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runLinkedQuery(filterState, activeFacetFields);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [filterState, activeFacetFields, refreshNonce, runLinkedQuery]);

  // Optional 30s auto-refresh (respects document visibilityState & skips when zoomed into custom historical range)
  useEffect(() => {
    if (!autoRefresh || filterState.customRange) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      setRefreshNonce((n) => n + 1);
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [autoRefresh, filterState.customRange]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const snapReqId = reqIdRef.current;

    setLoadingMore(true);
    try {
      const res = await queryLogEvents(
        filterState,
        {
          limit: PAGE_LIMIT,
          offset: events.length,
          pinnedRange: queryWindowRef.current,
        },
        controller.signal,
      );
      if (reqIdRef.current !== snapReqId || controller.signal.aborted) return;
      setEvents((prev) => [...prev, ...(res.items ?? [])]);
      setHasMore(Boolean(res.has_more));
    } catch (err) {
      if (reqIdRef.current !== snapReqId || controller.signal.aborted) return;
      setPartialErrors((prev) => [
        ...prev,
        `加载更多失败：${err instanceof Error ? err.message : '请求异常'}`,
      ]);
    } finally {
      if (reqIdRef.current === snapReqId) {
        setLoadingMore(false);
      }
    }
  };

  const handleToggleFacet = useCallback(
    (field: string, value: string, mode: 'include' | 'exclude') => {
      setFilterState((prev) => ({
        ...prev,
        chips: toggleFacetChip(prev.chips, field, value, mode),
      }));
    },
    [],
  );

  const handleToggleFacetField = useCallback((field: string) => {
    setActiveFacetFields((prev) => {
      if (prev.includes(field)) {
        return prev.length > 1 ? prev.filter((f) => f !== field) : prev;
      }
      if (prev.length >= 10) return prev;
      return [...prev, field];
    });
  }, []);

  const handleApplySearch = () => {
    setFilterState((prev) =>
      prev.search === searchDraft.trim() ? prev : { ...prev, search: searchDraft.trim() },
    );
  };

  const handleClearSearch = () => {
    setSearchDraft('');
    setFilterState((prev) => (prev.search ? { ...prev, search: '' } : prev));
  };

  const handleAddCustomFilter = (e: React.FormEvent) => {
    e.preventDefault();
    const validationErr = validateCustomFilterInput(draftField, draftOp, draftValue);
    if (validationErr) {
      setDraftError(validationErr);
      return;
    }
    setFilterState((prev) => ({
      ...prev,
      chips: addCustomFilterChip(prev.chips, draftField, draftOp, draftValue),
    }));
    setDraftValue('');
    setDraftError(null);
    setFilterPopoverOpen(false);
  };

  const draftPlaceholder = useMemo(() => {
    if (draftField === 'status') return '3 位状态码，如 200 / 404 / 502';
    if (draftField === 'status_class') return '2xx / 3xx / 4xx / 5xx';
    if (draftField === 'method') return 'GET / POST / PUT / DELETE';
    if (draftField === 'client_ip') return '客户端 IP，如 10.42.0.1';
    if (draftField === 'is_static' || draftField === 'is_internal_poll') return 'true 或 false';
    if (draftField === 'latency_ms') return '毫秒数值，如 500';
    return '例如 /api/ 或 kubesight-ui';
  }, [draftField]);

  const handleResetFilters = () => {
    setSearchDraft('');
    setFilterState((prev) => ({
      ...DEFAULT_LOG_FILTER_STATE,
      timePreset: prev.timePreset,
      groupBy: prev.groupBy,
      sort: prev.sort,
    }));
  };

  const availableFilterFields = useMemo(
    () => (schema?.filterable_fields?.length ? schema.filterable_fields : [...DEFAULT_FILTERABLE_FIELDS]),
    [schema],
  );
  const availableFacetFields = useMemo(
    () => (schema?.facet_fields?.length ? schema.facet_fields : [...DEFAULT_FACET_FIELDS]),
    [schema],
  );
  const availableGroupByFields = useMemo(
    () => (schema?.group_by_fields?.length ? schema.group_by_fields : [...DEFAULT_GROUP_BY_FIELDS]),
    [schema],
  );

  const staticTooltip = useMemo(() => {
    const rules = schema?.default_noise_rules;
    if (!rules) {
      return '排除静态资源（/assets/、.js/.css/.png/.woff2 等只读静态请求）';
    }
    return `排除静态资源：前缀 ${rules.static_prefixes.slice(0, 5).join(', ')}；扩展名 ${rules.static_extensions.slice(0, 8).join(', ')} 等（仅作用于安全只读方法，路径穿越永不隐藏）`;
  }, [schema]);

  const pollTooltip = useMemo(() => {
    const rules = schema?.default_noise_rules;
    if (!rules) {
      return '排除 KubeSight 自身探活与监控轮询接口（/prom/、/dispatcher/、/headlamp/、/core/v1/logs/ 等）';
    }
    return `排除自身轮询：前缀 ${rules.poll_prefixes.join(', ')}；探活/监控路径 ${rules.poll_exact_paths.slice(0, 6).join(', ')} 等（业务写操作永不隐藏）`;
  }, [schema]);

  const hasClearableFilters =
    filterState.chips.length > 0 ||
    Boolean(filterState.search) ||
    filterState.minLatencyMs !== null ||
    filterState.customRange !== null ||
    !filterState.excludeStatic ||
    !filterState.excludeInternalPoll;

  return (
    <div
      data-testid="log-insights-page"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas text-ink"
    >
      {/* Top Toolbar */}
      <header className="shrink-0 space-y-2 border-b border-line-subtle bg-surface px-3 py-2.5 lg:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left cluster: Rail Toggle + Add Filter + Search Input */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {/* Desktop rail toggle */}
            <button
              type="button"
              onClick={() => setRailOpen((v) => !v)}
              title={railOpen ? '收起左侧分面排行栏' : '展开左侧分面排行栏'}
              aria-label={railOpen ? '收起分面栏' : '展开分面栏'}
              className="ks-tap hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line-subtle bg-well text-ink-2 hover:border-line hover:text-ink lg:inline-flex"
            >
              {railOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>

            {/* Mobile rail trigger */}
            <button
              type="button"
              onClick={() => setMobileRailOpen(true)}
              aria-label="打开分面排行栏"
              className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-subtle bg-well px-2.5 text-xs font-medium text-ink-2 hover:text-ink lg:hidden"
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
              <span>分面</span>
            </button>

            {/* + Add Filter Popover */}
            <div ref={popoverRef} className="relative shrink-0">
              <button
                type="button"
                data-testid="add-filter-btn"
                onClick={() => setFilterPopoverOpen((v) => !v)}
                aria-expanded={filterPopoverOpen}
                className={`ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
                  filterPopoverOpen
                    ? 'border-info-line bg-info-soft text-info-ink'
                    : 'border-line bg-surface text-ink hover:border-line-strong hover:bg-surface-hover'
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>添加筛选器</span>
              </button>

              {filterPopoverOpen && (
                <form
                  onSubmit={handleAddCustomFilter}
                  className="ks-modal-panel absolute left-0 top-10 z-40 w-[320px] space-y-2.5 rounded-xl border border-line bg-elevated p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-ink">新建结构化筛选</span>
                    <button
                      type="button"
                      onClick={() => setFilterPopoverOpen(false)}
                      aria-label="关闭筛选弹窗"
                      className="rounded p-0.5 text-muted hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-xs text-muted">
                      <span>字段</span>
                      <select
                        value={draftField}
                        onChange={(e) => {
                          setDraftField(e.target.value);
                          setDraftError(null);
                        }}
                        className="h-8 w-full rounded-lg border border-line-subtle bg-well px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
                      >
                        {availableFilterFields.map((f) => (
                          <option key={f} value={f} className="bg-surface text-ink">
                            {getLogFieldLabel(f)} ({f})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-xs text-muted">
                      <span>操作符</span>
                      <select
                        value={draftOp}
                        onChange={(e) => {
                          setDraftOp(e.target.value as LogFilterChip['op']);
                          setDraftError(null);
                        }}
                        className="h-8 w-full rounded-lg border border-line-subtle bg-well px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
                      >
                        {CUSTOM_FILTER_OPS.map((op) => (
                          <option key={op.id} value={op.id} className="bg-surface text-ink">
                            {op.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs text-muted">
                    <span>匹配值</span>
                    <input
                      type="text"
                      value={draftValue}
                      onChange={(e) => {
                        setDraftValue(e.target.value);
                        if (draftError) setDraftError(null);
                      }}
                      placeholder={draftPlaceholder}
                      aria-invalid={Boolean(draftError)}
                      autoFocus
                      className={`h-8 w-full rounded-lg border bg-well px-2.5 text-xs text-ink placeholder:text-muted focus:bg-surface focus:outline-none ${
                        draftError
                          ? 'border-err-line focus:border-err'
                          : 'border-line-subtle focus:border-line-strong'
                      }`}
                    />
                    {draftError && (
                      <div role="alert" className="text-xs text-err-ink">
                        {draftError}
                      </div>
                    )}
                  </label>

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setFilterPopoverOpen(false)}
                      className="ks-tap rounded-lg border border-line-subtle px-2.5 py-1 text-xs text-muted hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={!draftValue.trim()}
                      className="ks-tap inline-flex items-center gap-1 rounded-lg bg-cta px-3 py-1 text-xs font-medium text-cta-fg hover:bg-cta-hover disabled:opacity-45"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>应用</span>
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Full-Text Search Input */}
            <div className="relative min-w-[200px] flex-1 max-w-[460px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplySearch();
                  }
                }}
                onBlur={handleApplySearch}
                placeholder="全文检索路径、消息、Request ID（回车确认）..."
                aria-label="日志全文检索"
                className="h-8 w-full rounded-lg border border-line-subtle bg-well pl-8 pr-7 text-xs text-ink placeholder:text-muted focus:border-line-strong focus:bg-surface focus:outline-none"
              />
              {searchDraft && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="清空关键词"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Right cluster: Time Range + Auto Refresh + Manual Refresh + Ask AI */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center gap-1 rounded-lg border border-line-subtle bg-well px-2 h-8">
              <Clock className="h-3.5 w-3.5 shrink-0 text-muted" />
              <select
                aria-label="日志时间范围"
                value={filterState.timePreset}
                onChange={(e) =>
                  setFilterState((prev) => ({
                    ...prev,
                    timePreset: e.target.value as LogTimePreset,
                    customRange: null,
                  }))
                }
                className="cursor-pointer bg-transparent text-xs font-medium text-ink focus:outline-none"
              >
                {LOG_TIME_PRESETS.map((p) => (
                  <option key={p.id} value={p.id} className="bg-surface text-ink">
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              aria-pressed={autoRefresh}
              title={autoRefresh ? '已开启 30 秒自动刷新（点击关闭）' : '开启 30 秒自动刷新'}
              className={`ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
                autoRefresh
                  ? 'border-ok-line bg-ok-soft text-ok-ink'
                  : 'border-line-subtle bg-well text-ink-2 hover:border-line hover:text-ink'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${autoRefresh ? 'animate-pulse bg-ok' : 'bg-muted'}`}
              />
              <span>{autoRefresh ? '实时 30s' : '手动'}</span>
            </button>

            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              disabled={loading}
              title="立即刷新三区数据"
              aria-label="立即刷新日志洞察"
              className="ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line-subtle bg-well text-ink-2 hover:border-line hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-chart-1' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => onAskAiPrefill(buildLogAiDiagnosePrompt(filterState, summary))}
              className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-info-line bg-info-soft px-3 text-xs font-medium text-info-ink hover:border-chart-1 hover:bg-surface-hover"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>询问 AI</span>
            </button>
          </div>
        </div>

        {/* Noise-Exclusion Quick Chips + Active Filter Chips Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Constraint #3: Two prominent noise-exclusion toggles */}
            <button
              type="button"
              data-testid="chip-exclude-static"
              aria-pressed={filterState.excludeStatic}
              title={staticTooltip}
              onClick={() =>
                setFilterState((prev) => ({
                  ...prev,
                  excludeStatic: !prev.excludeStatic,
                }))
              }
              className={`ks-tap inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                filterState.excludeStatic
                  ? 'border-ok-line bg-ok-soft text-ok-ink'
                  : 'border-line-subtle bg-well text-muted hover:border-line hover:text-ink'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>排除静态资源</span>
            </button>

            <button
              type="button"
              data-testid="chip-exclude-poll"
              aria-pressed={filterState.excludeInternalPoll}
              title={pollTooltip}
              onClick={() =>
                setFilterState((prev) => ({
                  ...prev,
                  excludeInternalPoll: !prev.excludeInternalPoll,
                }))
              }
              className={`ks-tap inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                filterState.excludeInternalPoll
                  ? 'border-ok-line bg-ok-soft text-ok-ink'
                  : 'border-line-subtle bg-well text-muted hover:border-line hover:text-ink'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>排除自身轮询</span>
            </button>

            <button
              type="button"
              data-testid="chip-slow-requests"
              aria-pressed={filterState.minLatencyMs !== null}
              title="快速筛选响应耗时 ≥ 500ms 的慢请求"
              onClick={() =>
                setFilterState((prev) => ({
                  ...prev,
                  minLatencyMs: prev.minLatencyMs !== null ? null : 500,
                }))
              }
              className={`ks-tap inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                filterState.minLatencyMs !== null
                  ? 'border-warn-line bg-warn-soft text-warn-ink'
                  : 'border-line-subtle bg-well text-muted hover:border-line hover:text-ink'
              }`}
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>慢请求 ≥500ms</span>
            </button>

            {/* Active Structured Filter Chips */}
            {filterState.chips.map((chip) => {
              const isNeg =
                chip.op === 'neq' || chip.op === 'not_prefix' || chip.op === 'not_contains';
              return (
                <span
                  key={chip.id}
                  data-testid="active-filter-chip"
                  className={`inline-flex max-w-[260px] items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs ${
                    isNeg
                      ? 'border-err-line bg-err-soft text-err-ink'
                      : 'border-info-line bg-info-soft text-info-ink'
                  }`}
                >
                  <span className="shrink-0 opacity-80">{getLogFieldLabel(chip.field)}</span>
                  <span className="shrink-0 font-semibold">{getLogOperatorLabel(chip.op)}</span>
                  <span className="truncate font-medium" title={chip.value}>
                    {chip.value}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setFilterState((prev) => ({
                        ...prev,
                        chips: removeFilterChip(prev.chips, chip.id),
                      }))
                    }
                    aria-label={`移除筛选 ${chip.field} ${chip.value}`}
                    className="ml-0.5 shrink-0 rounded-full p-0.5 hover:bg-chip-active"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })}

            {hasClearableFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="ks-tap inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted hover:bg-chip hover:text-ink"
              >
                <RotateCcw className="h-3 w-3" />
                <span>恢复默认</span>
              </button>
            )}
          </div>

          {compiledQuery && (
            <button
              type="button"
              onClick={() => setShowCompiledQuery((v) => !v)}
              className="ks-tap inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted hover:bg-chip hover:text-ink"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>{showCompiledQuery ? '隐藏 LogsQL' : 'LogsQL'}</span>
            </button>
          )}
        </div>

        {showCompiledQuery && compiledQuery && (
          <div className="animate-fade-in overflow-x-auto rounded-lg border border-line-subtle bg-code px-3 py-1.5 text-xs text-ink-2">
            <code>{compiledQuery}</code>
          </div>
        )}
      </header>

      {/* Partial Error / Degrade Banner */}
      {partialErrors.length > 0 && (
        <div
          role="alert"
          className="shrink-0 border-b border-warn-line bg-warn-soft px-4 py-2 text-xs text-warn-ink"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>部分日志洞察面板加载受阻：{partialErrors.join('；')}</span>
            </div>
            <button
              type="button"
              onClick={() => setRefreshNonce((n) => n + 1)}
              className="ks-tap rounded border border-warn-line bg-surface px-2 py-0.5 font-medium text-warn-ink hover:opacity-85"
            >
              重试
            </button>
          </div>
        </div>
      )}

      {/* Main Three-Zone Linked Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Zone 1: Desktop Left Facet Rail */}
        {railOpen && (
          <aside className="hidden h-full w-[264px] shrink-0 border-r border-line-subtle xl:w-[288px] lg:block">
            <LogFacetRail
              facets={facets}
              totalHits={facetsTotal}
              loading={loading}
              chips={filterState.chips}
              availableFacetFields={availableFacetFields}
              activeFacetFields={activeFacetFields}
              onToggleFacetField={handleToggleFacetField}
              onSelectFacet={handleToggleFacet}
            />
          </aside>
        )}

        {/* Right Main Column: KPI Strip + Zone 2 (Trend Chart) + Zone 3 (Structured Table) */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3 lg:p-4">
          {/* Compact KPI Overview Strip */}
          <section
            aria-label="日志核心指标概览"
            className="grid shrink-0 grid-cols-2 gap-2.5 xl:grid-cols-4"
          >
            <div className="ks-card rounded-xl px-3 py-2.5">
              <div className="text-xs text-muted">匹配请求总数</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-lg font-semibold tabular-nums text-ink">
                  {summary ? formatCompactCount(summary.total) : '--'}
                </span>
                <span className="text-xs tabular-nums text-ok-ink">
                  2xx {summary ? formatCompactCount(summary.ok_2xx) : '-'}
                </span>
              </div>
            </div>

            <div className="ks-card rounded-xl px-3 py-2.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>异常状态与错误率</span>
                <span
                  className={`font-semibold tabular-nums ${
                    summary && summary.error_rate_pct >= 5
                      ? 'text-err-ink'
                      : summary && summary.error_rate_pct > 0
                        ? 'text-warn-ink'
                        : 'text-ok-ink'
                  }`}
                >
                  {summary ? `${summary.error_rate_pct.toFixed(2)}%` : '--'}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                {(() => {
                  const is4xxActive =
                    getFacetChipSelection(filterState.chips, 'status_class', '4xx') === 'include';
                  const is5xxActive =
                    getFacetChipSelection(filterState.chips, 'status_class', '5xx') === 'include';
                  return (
                    <>
                      <button
                        type="button"
                        aria-pressed={is4xxActive}
                        onClick={() => handleToggleFacet('status_class', '4xx', 'include')}
                        title="点击快速筛选 4xx 请求"
                        className={`ks-tap inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${
                          is4xxActive
                            ? 'border-warn bg-warn-soft text-warn-ink ring-1 ring-warn/40'
                            : 'border-warn-line bg-warn-soft text-warn-ink'
                        }`}
                      >
                        <span>4xx</span>
                        <span>{summary ? formatCompactCount(summary.err_4xx) : '-'}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={is5xxActive}
                        onClick={() => handleToggleFacet('status_class', '5xx', 'include')}
                        title="点击快速筛选 5xx 请求"
                        className={`ks-tap inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${
                          is5xxActive
                            ? 'border-err bg-err-soft text-err-ink ring-1 ring-err/40'
                            : 'border-err-line bg-err-soft text-err-ink'
                        }`}
                      >
                        <span>5xx</span>
                        <span>{summary ? formatCompactCount(summary.err_5xx) : '-'}</span>
                      </button>
                    </>
                  );
                })()}
              </div>
            </div>

            <div className="ks-card rounded-xl px-3 py-2.5">
              <div className="truncate text-xs text-muted">响应延迟分位 (P95)</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
                <span className="text-base font-semibold text-ink">
                  {summary ? formatLatencyMs(summary.p95_latency_ms) : '--'}
                </span>
                <span className="text-xs text-muted whitespace-nowrap">
                  P50 {summary ? formatLatencyMs(summary.p50_latency_ms) : '-'} · P99{' '}
                  {summary ? formatLatencyMs(summary.p99_latency_ms) : '-'}
                </span>
              </div>
            </div>

            <div className="ks-card rounded-xl px-3 py-2.5">
              <div className="text-xs text-muted">独立来源 IP / 路径</div>
              <div className="mt-1 flex items-baseline gap-2.5 tabular-nums">
                <span className="text-base font-semibold text-ink">
                  {summary ? formatCompactCount(summary.unique_ips) : '--'}
                  <span className="ml-1 text-xs font-normal text-muted">IP</span>
                </span>
                <span className="text-xs text-muted">/</span>
                <span className="text-base font-semibold text-ink">
                  {summary ? formatCompactCount(summary.unique_paths) : '--'}
                  <span className="ml-1 text-xs font-normal text-muted">路径</span>
                </span>
              </div>
            </div>
          </section>

          {/* Zone 2: Outcome Trend Chart */}
          <LogHitsChart
            data={hits}
            loading={loading}
            groupBy={filterState.groupBy}
            groupByFields={availableGroupByFields}
            customRange={filterState.customRange}
            onChangeGroupBy={(nextGroupBy) =>
              setFilterState((prev) => ({ ...prev, groupBy: nextGroupBy }))
            }
            onBrushSelectRange={(startIso, endIso) =>
              setFilterState((prev) => ({
                ...prev,
                customRange: { startIso, endIso },
              }))
            }
            onResetCustomRange={() =>
              setFilterState((prev) => ({ ...prev, customRange: null }))
            }
            onFilterBySeriesKey={(field, key) => handleToggleFacet(field, key, 'include')}
          />

          {/* Zone 3: Structured Log Table + Expandable JSON Detail */}
          <LogEventsTable
            items={events}
            totalMatched={summary ? summary.total : null}
            hasMore={hasMore}
            loading={loading}
            loadingMore={loadingMore}
            sort={filterState.sort}
            onToggleSort={() =>
              setFilterState((prev) => ({
                ...prev,
                sort: prev.sort === 'desc' ? 'asc' : 'desc',
              }))
            }
            onLoadMore={() => void handleLoadMore()}
            onQuickFilter={handleToggleFacet}
            onAskAiForLog={(ev) =>
              onAskAiPrefill(buildLogAiDiagnosePrompt(filterState, summary, ev))
            }
          />
        </main>
      </div>

      {/* Mobile Slide-Over Facet Rail */}
      {mobileRailOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setMobileRailOpen(false)}
          />
          <div className="relative z-10 h-full w-[288px] max-w-[85vw] border-r border-line bg-surface shadow-xl">
            <LogFacetRail
              testId="log-facet-rail-mobile"
              facets={facets}
              totalHits={facetsTotal}
              loading={loading}
              chips={filterState.chips}
              availableFacetFields={availableFacetFields}
              activeFacetFields={activeFacetFields}
              onToggleFacetField={handleToggleFacetField}
              onSelectFacet={(field, value, mode) => {
                handleToggleFacet(field, value, mode);
                setMobileRailOpen(false);
              }}
              onCloseMobile={() => setMobileRailOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
