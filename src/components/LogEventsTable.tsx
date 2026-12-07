// 日志洞察底部结构化日志表与行内可展开 JSON 详情抽屉：支持排序、属性检索、快速联动筛选、复制 JSON 与单条日志问 AI。

import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Filter,
  Loader2,
  Minus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { CodeHighlightView } from '@/components/CodeHighlightView';
import { copyToClipboard } from '@/lib/clipboard';
import {
  filterLogEventForJsonView,
  formatBytesCompact,
  formatCompactCount,
  formatLatencyMs,
  formatLogTimestamp,
  formatStatusPill,
  type LogEvent,
} from '@/lib/logsApi';

interface LogEventsTableProps {
  items: LogEvent[];
  totalMatched: number | null;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  sort: 'desc' | 'asc';
  onToggleSort: () => void;
  onLoadMore: () => void;
  onQuickFilter: (field: string, value: string, mode: 'include' | 'exclude') => void;
  onAskAiForLog: (event: LogEvent) => void;
}

function getRowKey(ev: LogEvent, idx: number): string {
  return `${ev.timestamp}|${ev.request_id || ''}|${ev.method || ''}|${ev.path || ''}|${ev.status ?? ''}|${idx}`;
}

function getStatusAccentClass(statusClass?: string, status?: number): string {
  if (statusClass === '5xx' || (status && status >= 500)) return 'bg-err';
  if (statusClass === '4xx' || (status && status >= 400)) return 'bg-warn';
  if (statusClass === '3xx' || (status && status >= 300)) return 'bg-info';
  if (statusClass === '2xx' || (status && status >= 200)) return 'bg-ok';
  return 'bg-muted/40';
}

function getStatusBadgeClass(statusClass?: string, status?: number): string {
  if (statusClass === '5xx' || (status && status >= 500)) {
    return 'border-err-line bg-err-soft text-err-ink';
  }
  if (statusClass === '4xx' || (status && status >= 400)) {
    return 'border-warn-line bg-warn-soft text-warn-ink';
  }
  if (statusClass === '3xx' || (status && status >= 300)) {
    return 'border-info-line bg-info-soft text-info-ink';
  }
  if (statusClass === '2xx' || (status && status >= 200)) {
    return 'border-ok-line bg-ok-soft text-ok-ink';
  }
  return 'border-line-subtle bg-chip text-ink-2';
}

function getLatencyToneClass(ms: number): string {
  if (ms >= 2000) return 'text-err-ink font-semibold';
  if (ms >= 500) return 'text-warn-ink font-medium';
  return 'text-ink-2';
}

interface ExpandedLogDetailProps {
  event: LogEvent;
  onQuickFilter: (field: string, value: string, mode: 'include' | 'exclude') => void;
  onAskAiForLog: (event: LogEvent) => void;
}

function ExpandedLogDetail({
  event,
  onQuickFilter,
  onAskAiForLog,
}: ExpandedLogDetailProps) {
  const [propQuery, setPropQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const filteredObj = useMemo(
    () => filterLogEventForJsonView(event, propQuery),
    [event, propQuery],
  );
  const formattedJson = useMemo(() => JSON.stringify(filteredObj, null, 2), [filteredObj]);
  const fullJson = useMemo(() => JSON.stringify(event, null, 2), [event]);
  const matchedKeyCount = Object.keys(filteredObj).length;

  const handleCopyJson = async () => {
    const ok = await copyToClipboard(propQuery.trim() ? formattedJson : fullJson);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    }
  };

  return (
    <div
      data-testid="log-row-detail"
      className="animate-fade-in space-y-2.5 border-t border-line-subtle bg-well/65 px-4 py-3"
    >
      {/* Top Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[220px] flex-1 max-w-[340px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={propQuery}
            onChange={(e) => setPropQuery(e.target.value)}
            placeholder="搜索 JSON 属性名或值..."
            aria-label="搜索日志 JSON 属性"
            className="h-8 w-full rounded-lg border border-line-subtle bg-surface pl-8 pr-7 text-xs text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
          />
          {propQuery && (
            <button
              type="button"
              onClick={() => setPropQuery('')}
              aria-label="清空属性搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {event.path && (
            <>
              <button
                type="button"
                onClick={() => onQuickFilter('path', event.path!, 'include')}
                className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 text-xs text-ink-2 hover:border-info-line hover:text-info-ink"
              >
                <Filter className="h-3 w-3" />
                <span>仅看此路径</span>
              </button>
              <button
                type="button"
                onClick={() => onQuickFilter('path', event.path!, 'exclude')}
                className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 text-xs text-ink-2 hover:border-err-line hover:text-err-ink"
              >
                <Minus className="h-3 w-3" />
                <span>排除此路径</span>
              </button>
            </>
          )}
          {event.client_ip && (
            <button
              type="button"
              onClick={() => onQuickFilter('client_ip', event.client_ip!, 'include')}
              className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 text-xs text-ink-2 hover:border-info-line hover:text-info-ink"
            >
              <Filter className="h-3 w-3" />
              <span>仅看此 IP</span>
            </button>
          )}
          {event.request_id && (
            <button
              type="button"
              onClick={() => onQuickFilter('request_id', event.request_id!, 'include')}
              className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 text-xs text-ink-2 hover:border-info-line hover:text-info-ink"
            >
              <Filter className="h-3 w-3" />
              <span>按 Request ID</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopyJson()}
            className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line-subtle bg-surface px-2 text-xs text-ink-2 hover:border-line-strong hover:text-ink"
          >
            {copied ? (
              <Check className="h-3 w-3 text-ok" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied ? '已复制' : '复制 JSON'}</span>
          </button>

          <button
            type="button"
            onClick={() => onAskAiForLog(event)}
            className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-info-line bg-info-soft px-2.5 text-xs font-medium text-info-ink hover:opacity-90"
          >
            <Sparkles className="h-3 w-3" />
            <span>询问 AI</span>
          </button>
        </div>
      </div>

      {/* Key Metadata Strip */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span className="rounded bg-surface px-2 py-0.5 border border-line-subtle">
          主机：<span className="text-ink">{event.host_id || '-'}</span>
        </span>
        <span className="rounded bg-surface px-2 py-0.5 border border-line-subtle">
          日志源：<span className="text-ink">{event.source_type || '-'}</span>
        </span>
        <span className="rounded bg-surface px-2 py-0.5 border border-line-subtle tabular-nums">
          响应大小：<span className="text-ink">{formatBytesCompact(event.bytes_sent)}</span>
        </span>
        {event.upstream_addr && (
          <span className="rounded bg-surface px-2 py-0.5 border border-line-subtle tabular-nums">
            上游：<span className="text-ink">{event.upstream_addr}</span>
            {event.upstream_status ? ` (${event.upstream_status})` : ''}
            {event.upstream_latency_ms ? ` · ${formatLatencyMs(event.upstream_latency_ms)}` : ''}
          </span>
        )}
        {event.is_static && (
          <span className="rounded-full border border-line bg-chip px-2 py-0.5 text-xs text-muted">
            已标记：静态资源
          </span>
        )}
        {event.is_internal_poll && (
          <span className="rounded-full border border-line bg-chip px-2 py-0.5 text-xs text-muted">
            已标记：自身轮询
          </span>
        )}
      </div>

      {/* JSON View */}
      {matchedKeyCount === 0 ? (
        <div className="rounded-lg border border-dashed border-line-subtle bg-surface px-4 py-6 text-center text-xs text-muted">
          没有匹配 “{propQuery}” 的日志字段
        </div>
      ) : (
        <CodeHighlightView
          code={formattedJson}
          format="json"
          maxHeightClass="max-h-[320px]"
        />
      )}
    </div>
  );
}

export function LogEventsTable({
  items,
  totalMatched,
  hasMore,
  loading,
  loadingMore,
  sort,
  onToggleSort,
  onLoadMore,
  onQuickFilter,
  onAskAiForLog,
}: LogEventsTableProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  const visibleRowKeys = useMemo(
    () => new Set(items.map((ev, idx) => getRowKey(ev, idx))),
    [items],
  );

  const visibleExpandedCount = useMemo(() => {
    let count = 0;
    for (const k of expandedKeys) {
      if (visibleRowKeys.has(k)) count++;
    }
    return count;
  }, [expandedKeys, visibleRowKeys]);

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set<string>();
      for (const existing of prev) {
        if (visibleRowKeys.has(existing)) next.add(existing);
      }
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div
      data-testid="log-events-table"
      className="ks-card flex min-h-[280px] flex-1 flex-col overflow-hidden rounded-xl"
    >
      {/* Table Meta Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line-subtle px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-muted">
          <span className="text-[13px] font-semibold text-ink">结构化日志流</span>
          <span className="tabular-nums">
            已加载 <strong className="font-semibold text-ink">{formatCompactCount(items.length)}</strong>
            {totalMatched !== null ? ` / 共 ${formatCompactCount(totalMatched)} 条` : ' 条'}
          </span>
          {loading && (
            <span className="inline-flex items-center gap-1 text-info-ink">
              <Loader2 className="h-3 w-3 animate-spin" />
              查询中…
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {visibleExpandedCount > 0 && (
            <button
              type="button"
              onClick={() => setExpandedKeys(new Set())}
              className="ks-tap rounded-md border border-line-subtle bg-well px-2 py-1 text-xs text-muted hover:text-ink"
            >
              全部折叠 ({visibleExpandedCount})
            </button>
          )}
          <button
            type="button"
            onClick={onToggleSort}
            className="ks-tap inline-flex items-center gap-1 rounded-md border border-line-subtle bg-well px-2 py-1 text-xs text-ink-2 hover:border-line hover:text-ink"
          >
            {sort === 'desc' ? (
              <>
                <ArrowDown className="h-3 w-3" />
                <span>最新优先</span>
              </>
            ) : (
              <>
                <ArrowUp className="h-3 w-3" />
                <span>最早优先</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable Table Container */}
      <div className="min-h-0 flex-1 overflow-auto">
        {items.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-1.5 px-4 text-center">
            {loading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-chart-1" />
                <div className="text-[13px] text-muted">正在检索日志明细…</div>
              </>
            ) : (
              <>
                <div className="text-[13px] font-medium text-ink">当前筛选条件下无日志记录</div>
                <div className="text-xs text-muted">
                  可尝试放宽时间范围、关闭降噪开关或清空筛选芯片。
                </div>
              </>
            )}
          </div>
        ) : (
          <table className="w-full min-w-[740px] border-collapse text-left">
            <thead className="sticky top-0 z-10 border-b border-line-subtle bg-surface/95 backdrop-blur-xs">
              <tr className="text-xs font-medium text-muted">
                <th className="w-7 py-2 pl-2 pr-1" aria-label="展开" />
                <th className="w-[164px] whitespace-nowrap px-2 py-2">时间戳</th>
                <th className="w-[62px] whitespace-nowrap px-2 py-2">方法</th>
                <th className="w-[120px] whitespace-nowrap px-2 py-2">主机</th>
                <th className="min-w-[160px] px-2 py-2">路径 / 消息</th>
                <th className="w-[96px] whitespace-nowrap px-2 py-2">状态码</th>
                <th className="w-[72px] whitespace-nowrap px-2 py-2 text-right">耗时</th>
                <th className="w-[112px] whitespace-nowrap px-2 py-2">来源 IP</th>
                <th className="w-[92px] whitespace-nowrap px-2 py-2">采集主机</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle/80 text-xs">
              {items.map((ev, idx) => {
                const rowKey = getRowKey(ev, idx);
                const isExpanded = expandedKeys.has(rowKey);
                const accent = getStatusAccentClass(ev.status_class, ev.status);
                const statusClass = getStatusBadgeClass(ev.status_class, ev.status);
                const displayPath = ev.path || ev.message || '-';

                return (
                  <Fragment key={rowKey}>
                    <tr
                      data-testid="log-event-row"
                      onClick={() => toggleExpand(rowKey)}
                      className={`group cursor-pointer transition-colors ${
                        isExpanded ? 'bg-chip/70' : 'hover:bg-surface-hover'
                      }`}
                    >
                      <td className="relative py-2 pl-2 pr-1 align-middle">
                        <span
                          className={`absolute bottom-1 left-0 top-1 w-[3px] rounded-r-full ${accent}`}
                        />
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded text-muted group-hover:text-ink">
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-2 py-2 tabular-nums text-ink-2">
                        {formatLogTimestamp(ev.timestamp)}
                      </td>

                      <td className="whitespace-nowrap px-2 py-2">
                        {ev.method ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onQuickFilter('method', ev.method!, 'include');
                            }}
                            title={`按 HTTP 方法 ${ev.method} 筛选`}
                            className="ks-tap rounded border border-line-subtle bg-well px-1.5 py-0.5 text-xs font-medium text-ink hover:border-info-line hover:text-info-ink"
                          >
                            {ev.method}
                          </button>
                        ) : (
                          <span className="text-muted">-</span>
                        )}
                      </td>

                      <td className="max-w-[160px] truncate px-2 py-2 text-ink-2" title={ev.host || ''}>
                        {ev.host || '-'}
                      </td>

                      <td className="max-w-[360px] px-2 py-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="truncate font-medium text-ink"
                            title={ev.query_string ? `${displayPath}?${ev.query_string}` : displayPath}
                          >
                            {displayPath}
                          </span>
                          {ev.query_string && (
                            <span className="hidden max-w-[120px] truncate text-muted xl:inline">
                              ?{ev.query_string}
                            </span>
                          )}
                          {ev.path && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onQuickFilter('path', ev.path!, 'include');
                              }}
                              title={`仅看路径 ${ev.path}`}
                              aria-label={`按路径 ${ev.path} 筛选`}
                              className="ks-tap hidden shrink-0 rounded p-0.5 text-muted hover:bg-info-soft hover:text-info-ink group-hover:inline-flex"
                            >
                              <Filter className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-2 py-2">
                        {ev.status ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onQuickFilter('status', String(ev.status), 'include');
                            }}
                            title={`按状态码 ${ev.status} 筛选`}
                            className={`ks-tap inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums ${statusClass}`}
                          >
                            {formatStatusPill(ev.status)}
                          </button>
                        ) : (
                          <span className="text-muted">-</span>
                        )}
                      </td>

                      <td
                        className={`whitespace-nowrap px-2 py-2 text-right tabular-nums ${getLatencyToneClass(ev.latency_ms)}`}
                      >
                        {formatLatencyMs(ev.latency_ms)}
                      </td>

                      <td className="whitespace-nowrap px-2 py-2">
                        {ev.client_ip ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onQuickFilter('client_ip', ev.client_ip!, 'include');
                            }}
                            title={`按来源 IP ${ev.client_ip} 筛选`}
                            className="ks-tap inline-flex items-center gap-1 rounded px-1 py-0.5 tabular-nums text-ink-2 hover:bg-info-soft hover:text-info-ink"
                          >
                            <span>{ev.client_ip}</span>
                            {ev.country && (
                              <span className="rounded bg-well px-1 text-xs text-muted">
                                {ev.country}
                              </span>
                            )}
                          </button>
                        ) : (
                          <span className="text-muted">-</span>
                        )}
                      </td>

                      <td className="max-w-[130px] truncate px-2 py-2 text-muted" title={`${ev.host_id} / ${ev.source_type}`}>
                        <span className="rounded bg-well px-1.5 py-0.5 text-xs text-ink-2">
                          {ev.host_id || ev.source_type || '-'}
                        </span>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr>
                        <td colSpan={9} className="p-0">
                          <ExpandedLogDetail
                            event={ev}
                            onQuickFilter={onQuickFilter}
                            onAskAiForLog={onAskAiForLog}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}

        {/* Pagination Footer */}
        {hasMore && (
          <div className="flex justify-center border-t border-line-subtle py-3">
            <button
              type="button"
              disabled={loadingMore}
              onClick={onLoadMore}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-4 py-1.5 text-xs font-medium text-ink hover:border-line-strong hover:bg-surface-hover disabled:opacity-50"
            >
              {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingMore ? '加载中…' : '加载更多日志'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
