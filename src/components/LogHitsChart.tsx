// 日志洞察顶部时序趋势图：支持按状态/方法/主机等维度分组、平滑曲线或堆叠柱状切换、图例开关与拖拽框选时间范围联动。

import { BarChart3, Filter, RotateCcw, TrendingUp } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildMonotoneSmoothPath,
  computeTooltipLeftPx,
  resolveHoverPointIndex,
} from '@/lib/chartCurve';
import {
  computeNiceYAxisMax,
  formatCompactCount,
  formatShortTime,
  getLogFieldLabel,
  parseStepDurationMs,
  type LogCustomTimeRange,
  type LogHitsResponse,
} from '@/lib/logsApi';

const EMPTY_HIDDEN_KEYS = new Set<string>();

interface LogHitsChartProps {
  data: LogHitsResponse | null;
  loading: boolean;
  groupBy: string;
  groupByFields: string[];
  customRange: LogCustomTimeRange | null;
  onChangeGroupBy: (nextGroupBy: string) => void;
  onBrushSelectRange: (startIso: string, endIso: string) => void;
  onResetCustomRange: () => void;
  onFilterBySeriesKey: (field: string, key: string) => void;
}

const FALLBACK_PALETTE = [
  'var(--ks-chart-1)',
  'var(--ks-chart-2)',
  'var(--ks-chart-3)',
  'var(--ks-ok)',
  'var(--ks-warn)',
  'var(--ks-err)',
  'var(--ks-info)',
  'var(--ks-ink-2)',
];

function resolveSeriesColor(groupBy: string, key: string, idx: number): string {
  if (groupBy === 'status_class') {
    if (key === '2xx') return 'var(--ks-ok)';
    if (key === '3xx') return 'var(--ks-info)';
    if (key === '4xx') return 'var(--ks-warn)';
    if (key === '5xx') return 'var(--ks-err)';
    if (key === '1xx') return 'var(--ks-chart-3)';
    return 'var(--ks-muted)';
  }
  if (groupBy === 'level') {
    if (key === 'error' || key === 'fatal') return 'var(--ks-err)';
    if (key === 'warn') return 'var(--ks-warn)';
    if (key === 'info') return 'var(--ks-info)';
    return 'var(--ks-muted)';
  }
  return FALLBACK_PALETTE[idx % FALLBACK_PALETTE.length];
}

function formatAxisTick(tsMs: number, spanMs: number): string {
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  if (spanMs >= 36 * 3600 * 1000) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:00`;
  }
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatYVal(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(Math.round(v));
}

export function LogHitsChart({
  data,
  loading,
  groupBy,
  groupByFields,
  customRange,
  onChangeGroupBy,
  onBrushSelectRange,
  onResetCustomRange,
  onFilterBySeriesKey,
}: LogHitsChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const gradientPrefix = useId().replace(/:/g, '');
  const [measuredWidth, setMeasuredWidth] = useState(760);
  const [chartMode, setChartMode] = useState<'line' | 'bar'>('line');
  const [hiddenState, setHiddenState] = useState<{ groupBy: string; keys: Set<string> }>(() => ({
    groupBy: '',
    keys: new Set(),
  }));
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [brushStartIdx, setBrushStartIdx] = useState<number | null>(null);
  const [brushCurrentIdx, setBrushCurrentIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 120) setMeasuredWidth(w);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const effectiveGroupBy = data?.group_by ?? (groupBy === 'none' ? '' : groupBy);

  // Build aligned timeline grid and sorted series
  const { timestamps, tsMsList, allSeries } = useMemo(() => {
    const rawSeries = data?.series ?? [];
    if (rawSeries.length === 0) {
      return {
        timestamps: [] as string[],
        tsMsList: [] as number[],
        allSeries: [] as Array<{
          key: string;
          color: string;
          total: number;
          values: number[];
        }>,
      };
    }

    const tsSet = new Set<string>();
    for (const s of rawSeries) {
      for (const ts of s.timestamps) tsSet.add(ts);
    }
    const sortedTs = [...tsSet].sort((a, b) => Date.parse(a) - Date.parse(b));
    const msList = sortedTs.map((t) => Date.parse(t));

    // Order status_class intuitively: 2xx, 3xx, 4xx, 5xx, other
    const statusOrder: Record<string, number> = {
      '2xx': 0,
      '3xx': 1,
      '4xx': 2,
      '5xx': 3,
      '1xx': 4,
      other: 5,
    };
    const ordered = [...rawSeries].sort((a, b) => {
      if (effectiveGroupBy === 'status_class') {
        const oa = statusOrder[a.key] ?? 99;
        const ob = statusOrder[b.key] ?? 99;
        if (oa !== ob) return oa - ob;
      }
      return b.total - a.total;
    });

    const mapped = ordered.map((s, idx) => {
      const lookup = new Map<string, number>();
      for (let i = 0; i < s.timestamps.length; i++) {
        lookup.set(s.timestamps[i], Number(s.values[i] ?? 0));
      }
      return {
        key: s.key,
        color: resolveSeriesColor(effectiveGroupBy, s.key, idx),
        total: s.total,
        values: sortedTs.map((t) => lookup.get(t) ?? 0),
      };
    });

    return { timestamps: sortedTs, tsMsList: msList, allSeries: mapped };
  }, [data, effectiveGroupBy]);

  const hiddenKeys =
    hiddenState.groupBy === effectiveGroupBy ? hiddenState.keys : EMPTY_HIDDEN_KEYS;

  const visibleSeries = useMemo(
    () => allSeries.filter((s) => !hiddenKeys.has(s.key)),
    [allSeries, hiddenKeys],
  );

  const toggleSeriesKey = (key: string) => {
    setHiddenState((prev) => {
      const base = prev.groupBy === effectiveGroupBy ? prev.keys : EMPTY_HIDDEN_KEYS;
      const next = new Set(base);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { groupBy: effectiveGroupBy, keys: next };
    });
  };

  const vw = Math.max(320, measuredWidth);
  const vh = 172;
  const padL = 44;
  const padR = 14;
  const padT = 10;
  const padB = 24;
  const plotW = Math.max(60, vw - padL - padR);
  const plotH = Math.max(40, vh - padT - padB);

  const bucketCount = timestamps.length;
  const maxYValue = useMemo(() => {
    if (bucketCount === 0 || visibleSeries.length === 0) return 10;
    let peak = 0;
    if (chartMode === 'bar') {
      for (let i = 0; i < bucketCount; i++) {
        let sum = 0;
        for (const s of visibleSeries) sum += s.values[i] ?? 0;
        if (sum > peak) peak = sum;
      }
    } else {
      for (const s of visibleSeries) {
        for (const v of s.values) {
          if (v > peak) peak = v;
        }
      }
    }
    return computeNiceYAxisMax(peak);
  }, [bucketCount, visibleSeries, chartMode]);

  const barSlotW = bucketCount > 0 ? plotW / bucketCount : plotW;
  const barWidth =
    bucketCount > 0 ? Math.max(1.5, Math.min(20, barSlotW * 0.72)) : 8;

  const indexToX = (idx: number) => {
    if (bucketCount <= 1) return padL + plotW / 2;
    if (chartMode === 'bar') {
      return padL + (idx + 0.5) * barSlotW;
    }
    return padL + (idx / (bucketCount - 1)) * plotW;
  };
  const valToY = (v: number) => padT + (1 - Math.max(0, v) / Math.max(1, maxYValue)) * plotH;

  const clientXToIndex = (clientX: number, rect: DOMRect): number => {
    if (bucketCount <= 1 || rect.width <= 0 || rect.height <= 0) return 0;
    if (chartMode === 'bar') {
      const scale = Math.min(rect.width / vw, rect.height / vh);
      const renderedW = vw * scale;
      const offsetX = (rect.width - renderedW) / 2;
      const svgX = (clientX - rect.left - offsetX) / scale;
      const clamped = Math.min(padL + plotW - 0.001, Math.max(padL, svgX));
      return Math.min(bucketCount - 1, Math.max(0, Math.floor((clamped - padL) / barSlotW)));
    }
    return resolveHoverPointIndex({
      clientX,
      rectLeft: rect.left,
      rectWidth: rect.width,
      rectHeight: rect.height,
      viewBoxW: vw,
      viewBoxH: vh,
      padL,
      plotW,
      count: bucketCount,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (bucketCount < 2 || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const idx = clientXToIndex(e.clientX, rect);
    setBrushStartIdx(idx);
    setBrushCurrentIdx(idx);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (bucketCount === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const idx = clientXToIndex(e.clientX, rect);
    setHoverIdx(idx);
    if (brushStartIdx !== null) {
      setBrushCurrentIdx(idx);
    }
  };

  const cancelBrush = () => {
    setBrushStartIdx(null);
    setBrushCurrentIdx(null);
  };

  const finishBrush = () => {
    if (brushStartIdx === null || brushCurrentIdx === null) {
      cancelBrush();
      return;
    }
    const lo = Math.min(brushStartIdx, brushCurrentIdx);
    const hi = Math.max(brushStartIdx, brushCurrentIdx);
    cancelBrush();

    if (hi > lo && timestamps[lo] && timestamps[hi]) {
      const startMs = tsMsList[lo];
      const parsedStepMs = parseStepDurationMs(data?.step);
      const fallbackStepMs =
        hi + 1 < bucketCount
          ? Math.max(5000, tsMsList[hi + 1] - tsMsList[hi])
          : bucketCount >= 2
            ? Math.max(5000, tsMsList[1] - tsMsList[0])
            : 60_000;
      const stepMs = parsedStepMs ?? fallbackStepMs;
      const endMs = tsMsList[hi] + stepMs;
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        onBrushSelectRange(new Date(startMs).toISOString(), new Date(endMs).toISOString());
      }
    }
  };

  const spanMs =
    bucketCount >= 2 ? Math.max(1, tsMsList[bucketCount - 1] - tsMsList[0]) : 3600_000;

  const yTicks = [0, 0.5, 1].map((ratio) => ({
    y: padT + (1 - ratio) * plotH,
    label: formatYVal(ratio * maxYValue),
  }));

  const xTickIndices = useMemo(() => {
    if (bucketCount === 0) return [] as number[];
    if (bucketCount <= 4) return Array.from({ length: bucketCount }, (_, i) => i);
    const steps = vw < 480 ? 3 : 5;
    const out: number[] = [];
    for (let i = 0; i < steps; i++) {
      out.push(Math.round((i / (steps - 1)) * (bucketCount - 1)));
    }
    return [...new Set(out)];
  }, [bucketCount, vw]);

  const brushRect =
    brushStartIdx !== null && brushCurrentIdx !== null && brushStartIdx !== brushCurrentIdx
      ? (() => {
          const loX = Math.min(indexToX(brushStartIdx), indexToX(brushCurrentIdx));
          const hiX = Math.max(indexToX(brushStartIdx), indexToX(brushCurrentIdx));
          if (chartMode === 'bar') {
            const x = Math.max(padL, loX - barSlotW / 2);
            const right = Math.min(padL + plotW, hiX + barSlotW / 2);
            return { x, w: Math.max(2, right - x) };
          }
          return { x: loX, w: Math.max(2, hiX - loX) };
        })()
      : null;

  const activeHoverIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bucketCount ? hoverIdx : null;
  const hoverX = activeHoverIdx !== null ? indexToX(activeHoverIdx) : null;
  const tooltipLeft =
    hoverX !== null
      ? computeTooltipLeftPx({
          anchorX: hoverX,
          containerWidth: vw,
          tooltipWidth: 184,
        })
      : 8;

  return (
    <div
      data-testid="log-hits-chart"
      className="ks-card shrink-0 rounded-xl p-3"
    >
      {/* Chart Header Row */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[13px] font-semibold text-ink">请求趋势</h2>
          {data?.step && (
            <span className="rounded bg-well px-1.5 py-0.5 text-xs tabular-nums text-muted">
              步长 {data.step}
            </span>
          )}
          {customRange ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-info-line bg-info-soft px-2 py-0.5 text-xs text-info-ink">
              <span className="tabular-nums">
                框选区间：{formatShortTime(customRange.startIso)} ~ {formatShortTime(customRange.endIso)}
              </span>
              <button
                type="button"
                onClick={onResetCustomRange}
                className="ks-tap inline-flex items-center gap-0.5 font-medium hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                重置
              </button>
            </span>
          ) : (
            <span className="hidden text-xs text-muted sm:inline">
              拖拽图表可框选缩放时间区间
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <span>分组</span>
            <select
              aria-label="趋势图分组维度"
              value={groupBy}
              onChange={(e) => {
                onChangeGroupBy(e.target.value);
              }}
              className="h-7 rounded-md border border-line-subtle bg-well px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
            >
              {groupByFields.map((f) => (
                <option key={f} value={f} className="bg-surface text-ink">
                  {getLogFieldLabel(f)}
                </option>
              ))}
              <option value="none" className="bg-surface text-ink">
                总请求量（不分组）
              </option>
            </select>
          </label>

          <div
            role="group"
            aria-label="图表形态切换"
            className="inline-flex rounded-md border border-line-subtle bg-well p-0.5"
          >
            <button
              type="button"
              onClick={() => setChartMode('line')}
              aria-pressed={chartMode === 'line'}
              title="平滑曲线"
              className={`ks-tap inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs ${
                chartMode === 'line'
                  ? 'bg-surface font-medium text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <TrendingUp className="h-3.5 w-3.5" />
              <span>曲线</span>
            </button>
            <button
              type="button"
              onClick={() => setChartMode('bar')}
              aria-pressed={chartMode === 'bar'}
              title="堆叠柱状"
              className={`ks-tap inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs ${
                chartMode === 'bar'
                  ? 'bg-surface font-medium text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              <span>柱状</span>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Legend Row */}
      {allSeries.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {allSeries.map((s) => {
            const isHidden = hiddenKeys.has(s.key);
            const canFilter = Boolean(effectiveGroupBy && s.key !== 'all' && s.key !== 'other');
            return (
              <div
                key={s.key}
                className={`inline-flex items-center rounded-md border text-xs transition-opacity ${
                  isHidden
                    ? 'border-line-subtle bg-well/60 opacity-45'
                    : 'border-line-subtle bg-well/90'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleSeriesKey(s.key)}
                  title={isHidden ? `显示序列 ${s.key}` : `隐藏序列 ${s.key}`}
                  className="ks-tap inline-flex items-center gap-1.5 px-2 py-0.5 text-ink hover:text-info-ink"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="font-medium">{s.key}</span>
                  <span className="tabular-nums text-muted">{formatCompactCount(s.total)}</span>
                </button>
                {canFilter && (
                  <button
                    type="button"
                    onClick={() => onFilterBySeriesKey(effectiveGroupBy, s.key)}
                    title={`筛选 ${getLogFieldLabel(effectiveGroupBy)} = ${s.key}`}
                    aria-label={`按 ${s.key} 筛选`}
                    className="ks-tap border-l border-line-subtle px-1.5 py-0.5 text-muted hover:text-info-ink"
                  >
                    <Filter className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* SVG Canvas */}
      <div ref={wrapRef} className="relative w-full select-none">
        {bucketCount === 0 ? (
          <div className="flex h-[172px] items-center justify-center rounded-lg border border-dashed border-line-subtle bg-well/40 text-xs text-muted">
            {loading ? '正在加载请求趋势…' : '当前筛选条件下暂无时序命中数据'}
          </div>
        ) : (
          <svg
            data-testid="log-hits-svg"
            viewBox={`0 0 ${vw} ${vh}`}
            className="block h-[172px] w-full cursor-crosshair overflow-visible"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishBrush}
            onPointerCancel={cancelBrush}
            onPointerLeave={() => {
              if (brushStartIdx === null) {
                setHoverIdx(null);
              }
            }}
          >
            <defs>
              {visibleSeries.map((s, idx) => (
                <linearGradient
                  key={s.key}
                  id={`${gradientPrefix}-area-${idx}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={s.color} stopOpacity="0.18" />
                  <stop offset="100%" stopColor={s.color} stopOpacity="0.01" />
                </linearGradient>
              ))}
            </defs>

            {/* Horizontal Gridlines & Y Ticks */}
            {yTicks.map((tick, idx) => (
              <g key={idx}>
                <line
                  x1={padL}
                  y1={tick.y}
                  x2={padL + plotW}
                  y2={tick.y}
                  stroke="var(--ks-chart-grid)"
                  strokeWidth="1"
                />
                <text
                  x={padL - 8}
                  y={tick.y + 4}
                  textAnchor="end"
                  fill="var(--ks-muted)"
                  fontSize="11"
                  className="tabular-nums"
                >
                  {tick.label}
                </text>
              </g>
            ))}

            {/* X Ticks */}
            {xTickIndices.map((idx) => (
              <text
                key={idx}
                x={indexToX(idx)}
                y={vh - 6}
                textAnchor={
                  idx === 0 ? 'start' : idx === bucketCount - 1 ? 'end' : 'middle'
                }
                fill="var(--ks-muted)"
                fontSize="11"
                className="tabular-nums"
              >
                {formatAxisTick(tsMsList[idx], spanMs)}
              </text>
            ))}

            {/* Line / Area Mode */}
            {chartMode === 'line' &&
              visibleSeries.map((s, sIdx) => {
                const coords = s.values.map((v, i) => ({
                  x: indexToX(i),
                  y: valToY(v),
                }));
                const linePath = buildMonotoneSmoothPath(coords, padT, padT + plotH);
                const areaPath =
                  coords.length >= 2
                    ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
                    : '';

                return (
                  <g key={s.key}>
                    {areaPath && (
                      <path d={areaPath} fill={`url(#${gradientPrefix}-area-${sIdx})`} />
                    )}
                    {coords.length >= 2 ? (
                      <path
                        d={linePath}
                        fill="none"
                        stroke={s.color}
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ) : coords.length === 1 ? (
                      <circle
                        cx={coords[0].x}
                        cy={coords[0].y}
                        r="4"
                        fill={s.color}
                        stroke="var(--ks-surface)"
                        strokeWidth="1.5"
                      />
                    ) : null}
                  </g>
                );
              })}

            {/* Stacked Bar Mode */}
            {chartMode === 'bar' &&
              timestamps.map((ts, i) => {
                let acc = 0;
                const cx = indexToX(i);
                const barX = Math.max(padL, cx - barWidth / 2);
                return (
                  <g key={ts}>
                    {visibleSeries.map((s) => {
                      const v = s.values[i] ?? 0;
                      if (v <= 0) return null;
                      const y1 = valToY(acc + v);
                      const y0 = valToY(acc);
                      const h = Math.max(1, y0 - y1);
                      acc += v;
                      return (
                        <rect
                          key={s.key}
                          x={barX}
                          y={y1}
                          width={barWidth}
                          height={h}
                          rx="1.5"
                          fill={s.color}
                          fillOpacity="0.85"
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* Drag-to-Zoom Brush Overlay */}
            {brushRect && (
              <g>
                <rect
                  x={brushRect.x}
                  y={padT}
                  width={brushRect.w}
                  height={plotH}
                  fill="var(--ks-info-soft)"
                  stroke="var(--ks-info)"
                  strokeWidth="1"
                  strokeDasharray="3 2"
                />
              </g>
            )}

            {/* Hover Crosshair & Points */}
            {hoverX !== null && activeHoverIdx !== null && !brushRect && (
              <g>
                <line
                  x1={hoverX}
                  y1={padT}
                  x2={hoverX}
                  y2={padT + plotH}
                  stroke="var(--ks-border-strong)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                {chartMode === 'line' &&
                  visibleSeries.map((s) => (
                    <circle
                      key={s.key}
                      cx={hoverX}
                      cy={valToY(s.values[activeHoverIdx] ?? 0)}
                      r="3.5"
                      fill={s.color}
                      stroke="var(--ks-surface)"
                      strokeWidth="1.5"
                    />
                  ))}
              </g>
            )}
          </svg>
        )}

        {/* Floating Hover Tooltip */}
        {activeHoverIdx !== null && !brushRect && visibleSeries.length > 0 && (
          <div
            style={{ left: `${tooltipLeft}px`, top: '8px' }}
            className="pointer-events-none absolute z-20 w-[184px] rounded-lg border border-line bg-elevated/95 p-2 shadow-md backdrop-blur-xs"
          >
            <div className="mb-1 border-b border-line-subtle pb-1 text-xs font-medium tabular-nums text-ink">
              {formatShortTime(timestamps[activeHoverIdx])}
            </div>
            <div className="space-y-0.5">
              {visibleSeries.slice(0, 6).map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-ink-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="truncate">{s.key}</span>
                  </span>
                  <span className="font-medium tabular-nums text-ink">
                    {formatCompactCount(s.values[activeHoverIdx] ?? 0)}
                  </span>
                </div>
              ))}
              {visibleSeries.length > 1 && (
                <div className="mt-1 flex items-center justify-between border-t border-line-subtle pt-1 text-xs font-semibold text-ink">
                  <span>合计</span>
                  <span className="tabular-nums">
                    {formatCompactCount(
                      visibleSeries.reduce(
                        (acc, s) => acc + (s.values[activeHoverIdx] ?? 0),
                        0,
                      ),
                    )}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
