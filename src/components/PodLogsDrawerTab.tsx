import {
  ArrowDown,
  Check,
  Copy,
  History,
  Radio,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '@/lib/clipboard';
import { fetchPodLogs } from '@/lib/k8sProxyApi';
import {
  filterLogLines,
  parseLogLines,
  splitHighlightSegments,
  type LogLevelFilter,
} from '@/lib/logTools';

interface PodLogsDrawerTabProps {
  clusterId?: string;
  namespace: string;
  podName: string;
  containers: string[];
  restarts: number;
}

export function PodLogsDrawerTab({
  clusterId = 'main',
  namespace,
  podName,
  containers,
  restarts,
}: PodLogsDrawerTabProps) {
  const [selectedContainer, setSelectedContainer] = useState(containers[0] || '');
  const [tailLines, setTailLines] = useState(200);
  const [previous, setPrevious] = useState(false);
  const [autoTail, setAutoTail] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>('all');

  const [logsText, setLogsText] = useState('');
  const [loadedKey, setLoadedKey] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);

  const viewportRef = useRef<HTMLDivElement>(null);
  const reqIdRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  const activeContainer = selectedContainer || containers[0] || '';
  const queryKey = `${clusterId}/${namespace}/${podName}/${activeContainer}/${tailLines}/${previous ? 'prev' : 'cur'}`;
  const loading = loadedKey !== queryKey;

  const fetchLogsNow = useCallback(
    async (silent: boolean) => {
      activeAbortRef.current?.abort();
      const ctrl = new AbortController();
      activeAbortRef.current = ctrl;
      const reqId = ++reqIdRef.current;
      const curKey = `${clusterId}/${namespace}/${podName}/${activeContainer}/${tailLines}/${previous ? 'prev' : 'cur'}`;
      if (silent) {
        setRefreshing(true);
      }
      try {
        const text = await fetchPodLogs(
          namespace,
          podName,
          activeContainer || undefined,
          tailLines,
          previous,
          ctrl.signal,
          clusterId,
        );
        if (ctrl.signal.aborted || reqIdRef.current !== reqId) return;
        setError(null);
        setLogsText(text);
        setLoadedKey(curKey);
      } catch (err) {
        if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        if (reqIdRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : '日志获取失败');
        if (!silent) setLogsText('');
        setLoadedKey(curKey);
      } finally {
        if (reqIdRef.current === reqId) {
          setRefreshing(false);
        }
      }
    },
    [clusterId, namespace, podName, activeContainer, tailLines, previous],
  );

  // Initial / parameter-change load
  useEffect(() => {
    activeAbortRef.current?.abort();
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    const reqId = ++reqIdRef.current;
    const curKey = `${clusterId}/${namespace}/${podName}/${activeContainer}/${tailLines}/${previous ? 'prev' : 'cur'}`;
    void fetchPodLogs(
      namespace,
      podName,
      activeContainer || undefined,
      tailLines,
      previous,
      ctrl.signal,
      clusterId,
    )
      .then((text) => {
        if (ctrl.signal.aborted || reqIdRef.current !== reqId) return;
        setError(null);
        setLogsText(text);
        setLoadedKey(curKey);
      })
      .catch((err) => {
        if (ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        if (reqIdRef.current !== reqId) return;
        setError(err instanceof Error ? err.message : '日志获取失败');
        setLogsText('');
        setLoadedKey(curKey);
      });
    return () => {
      ctrl.abort();
    };
  }, [clusterId, namespace, podName, activeContainer, tailLines, previous]);

  // Auto-tail polling every 3s (disabled automatically in --previous mode)
  useEffect(() => {
    if (!autoTail || previous) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void fetchLogsNow(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [autoTail, previous, fetchLogsNow]);

  const parsedLines = useMemo(() => parseLogLines(logsText), [logsText]);
  const counts = useMemo(() => {
    let errors = 0;
    let warns = 0;
    for (const l of parsedLines) {
      if (l.level === 'error') errors++;
      else if (l.level === 'warn') warns++;
    }
    return { total: parsedLines.length, errors, warns };
  }, [parsedLines]);

  const visibleLines = useMemo(
    () => filterLogLines(parsedLines, { levelFilter, keyword }),
    [parsedLines, levelFilter, keyword],
  );

  // Auto-scroll to bottom on log update when autoTail is active and user hasn't scrolled away
  useEffect(() => {
    if (!autoTail || !stickToBottom || !viewportRef.current) return;
    viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
  }, [logsText, autoTail, stickToBottom]);

  const handleViewportScroll = () => {
    const el = viewportRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distanceFromBottom < 36);
  };

  const scrollToBottom = () => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setStickToBottom(true);
  };

  const handleCopy = () => {
    const textToCopy =
      levelFilter !== 'all' || keyword.trim()
        ? visibleLines.map((l) => l.raw).join('\n')
        : logsText;
    void copyToClipboard(textToCopy).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    });
  };

  return (
    <div className="flex h-full flex-col gap-2.5">
      {/* Row 1: Container / Tail / Previous / Auto-tail / Refresh / Copy */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {containers.length > 1 && (
            <select
              aria-label="选择容器"
              value={selectedContainer}
              onChange={(e) => setSelectedContainer(e.target.value)}
              className="h-7 rounded-md border border-line bg-surface px-2 font-mono text-[11.5px] text-ink"
            >
              {containers.map((c) => (
                <option key={c} value={c}>
                  容器: {c}
                </option>
              ))}
            </select>
          )}

          <select
            aria-label="日志行数"
            value={tailLines}
            onChange={(e) => setTailLines(Number(e.target.value))}
            className="h-7 rounded-md border border-line bg-surface px-2 font-mono text-[11.5px] text-ink"
          >
            <option value={100}>最近 100 行</option>
            <option value={200}>最近 200 行</option>
            <option value={500}>最近 500 行</option>
            <option value={1000}>最近 1000 行</option>
          </select>

          <button
            type="button"
            onClick={() => {
              const next = !previous;
              setPrevious(next);
              if (next) setAutoTail(false);
            }}
            title="切换查看上次崩溃终止的容器日志 (--previous)"
            className={`ks-tap inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
              previous
                ? 'border-warn-line bg-warn-soft text-warn-ink'
                : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
            }`}
          >
            <History className="h-3 w-3" />
            <span>上次崩溃</span>
            {restarts > 0 && !previous && (
              <span className="rounded bg-warn-soft px-1 font-mono text-[10px] text-warn-ink">
                ×{restarts}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={previous}
            onClick={() => {
              const next = !autoTail;
              setAutoTail(next);
              if (next) setStickToBottom(true);
            }}
            title={previous ? '上次崩溃日志为静态历史，无需追尾' : '每 3 秒自动刷新并追尾至最新日志'}
            className={`ks-tap inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:opacity-45 ${
              autoTail
                ? 'border-ok-line bg-ok-soft text-ok-ink'
                : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
            }`}
          >
            <Radio className={`h-3 w-3 ${autoTail ? 'animate-pulse text-ok' : ''}`} />
            <span>{autoTail ? '追尾中' : '自动追尾'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void fetchLogsNow(Boolean(logsText))}
            className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] text-ink-2 hover:text-ink"
          >
            <RefreshCw className={`h-3 w-3 ${loading || refreshing ? 'animate-spin text-chart-1' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="ks-tap inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] text-ink-2 hover:text-ink"
          >
            {copied ? <Check className="h-3 w-3 text-ok" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Keyword Search + ERROR/WARN Level Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[190px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索日志关键词并高亮…"
            className="h-7 w-full rounded-md border border-line bg-surface pl-8 pr-7 text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
          />
          {keyword && (
            <button
              type="button"
              onClick={() => setKeyword('')}
              aria-label="清空关键词"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-line-subtle bg-well p-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: '全部', count: counts.total },
                { id: 'warn_error', label: '异常', count: counts.errors + counts.warns },
                { id: 'error', label: 'Error', count: counts.errors },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLevelFilter(opt.id)}
                className={`ks-tap inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                  levelFilter === opt.id
                    ? 'bg-surface font-medium text-ink shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <span>{opt.label}</span>
                <span className="font-mono text-[10px] tabular-nums opacity-75">{opt.count}</span>
              </button>
            ))}
          </div>

          {(keyword.trim() || levelFilter !== 'all') && (
            <span className="font-mono text-[10.5px] tabular-nums text-muted">
              {visibleLines.length}/{counts.total} 行
            </span>
          )}
        </div>
      </div>

      {/* Log Content Viewport */}
      {error && !logsText ? (
        <div className="rounded-xl border border-err-line bg-err-soft p-3.5 text-[12px] text-err-ink">
          {error}
        </div>
      ) : (
        <div className="relative flex min-h-[320px] flex-1 flex-col overflow-hidden rounded-xl border border-line-subtle bg-code">
          {error && logsText && (
            <div className="shrink-0 border-b border-warn-line bg-warn-soft/80 px-3 py-1.5 text-[11px] text-warn-ink">
              自动刷新暂遇波动（保留已有日志）：{error}
            </div>
          )}
          <div
            ref={viewportRef}
            onScroll={handleViewportScroll}
            className="min-h-0 flex-1 overflow-auto py-2.5 font-mono text-[11.5px] leading-[1.6]"
          >
            {loading ? (
              <div className="px-4 py-6 text-muted">正在拉取容器日志...</div>
            ) : visibleLines.length === 0 ? (
              <div className="px-4 py-8 text-center text-muted">
                {counts.total === 0
                  ? previous
                    ? '上次崩溃容器无日志输出'
                    : '当前容器暂无日志输出'
                  : '当前搜索或级别过滤条件下无匹配日志行'}
              </div>
            ) : (
              visibleLines.map((line) => {
                const rowTone =
                  line.level === 'error'
                    ? 'bg-err-soft/50 text-err-ink'
                    : line.level === 'warn'
                      ? 'bg-warn-soft/45 text-warn-ink'
                      : 'text-ink-2';
                const segments = splitHighlightSegments(line.raw, keyword);
                return (
                  <div
                    key={line.lineNumber}
                    className={`flex px-3 transition-colors hover:bg-chip/60 ${rowTone}`}
                  >
                    <span className="mr-3 inline-block w-8 shrink-0 select-none text-right text-[10.5px] tabular-nums text-muted/60">
                      {line.lineNumber}
                    </span>
                    <span className="whitespace-pre-wrap break-all">
                      {segments.map((seg, idx) =>
                        seg.match ? (
                          <mark
                            key={idx}
                            className="rounded bg-warn-soft px-0.5 font-semibold text-ink ring-1 ring-warn-line"
                          >
                            {seg.text}
                          </mark>
                        ) : (
                          <span key={idx}>{seg.text}</span>
                        ),
                      )}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {!stickToBottom && visibleLines.length > 15 && (
            <button
              type="button"
              onClick={scrollToBottom}
              className="ks-tap absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-full border border-line bg-elevated/95 px-2.5 py-1 text-[11px] font-medium text-ink shadow-md backdrop-blur-sm hover:border-line-strong"
            >
              <ArrowDown className="h-3 w-3 text-chart-1" />
              <span>回到底部</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
