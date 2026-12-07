// KubeSight 通用多序列 SVG 图表（1:1 容器自适应坐标、按时间戳精确悬停、折线/面积/堆叠柱状图）

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildMonotoneSmoothPath,
  computeTooltipLeftPx,
  findPointNearTimestamp,
  snapTimestampToGrid,
} from '@/lib/chartCurve';
import type { ExplorerChartType, ExplorerSeries } from '@/lib/metricsExplorerApi';
import type { TimeSeriesPoint } from '@/types/kagent';

const SERIES_COLORS = [
  'var(--ks-chart-1)',
  'var(--ks-chart-2)',
  'var(--ks-chart-3)',
  'var(--ks-ok)',
  'var(--ks-warn)',
  'var(--ks-err)',
  'var(--ks-info)',
  'var(--ks-ink-2)',
];

function formatCompactVal(v: number): string {
  if (!Number.isFinite(v)) return '--';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}G`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(2)}K`;
  if (abs >= 10) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2).replace(/\.?0+$/, '');
  if (abs >= 0.1) return v.toFixed(3).replace(/\.?0+$/, '');
  return v.toFixed(4).replace(/\.?0+$/, '');
}

function toEpochMs(ts: number): number {
  // Normalize Unix epoch seconds (e.g. from telemetryApi) vs milliseconds seamlessly
  return ts > 0 && ts < 1e12 ? ts * 1000 : ts;
}

function formatTimeLabel(ts: number): string {
  const d = new Date(toEpochMs(ts));
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

interface ExplorerChartProps {
  series: ExplorerSeries[];
  chartType?: ExplorerChartType;
  height?: number;
  emptyText?: string;
}

export function ExplorerChart({
  series,
  chartType = 'line',
  height = 260,
  emptyText = '暂无匹配的时序数据',
}: ExplorerChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(720);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [hoverTs, setHoverTs] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 80) setMeasuredWidth(w);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => update());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Preserve stable color per series even when legend items are toggled
  const indexedSeries = useMemo(
    () =>
      series.slice(0, 12).map((s, idx) => ({
        ...s,
        color: SERIES_COLORS[idx % SERIES_COLORS.length],
      })),
    [series],
  );

  const visibleSeries = useMemo(
    () => indexedSeries.filter((s) => !hiddenIds.has(s.id) && s.points.length > 0),
    [indexedSeries, hiddenIds],
  );

  const toggleSeries = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Stacked bars only when bar mode has >1 non-negative series
  const isStackedBar = useMemo(() => {
    if (chartType !== 'bar' || visibleSeries.length <= 1) return false;
    for (const s of visibleSeries) {
      for (const p of s.points) {
        if (p.value < 0) return false;
      }
    }
    return true;
  }, [chartType, visibleSeries]);

  // Build unified sorted timestamp grid + accurate Y bounds (stacked sum for stacked bars)
  const { bounds, tsGrid, matchToleranceMs, stackedCols } = useMemo(() => {
    let minTs = Infinity;
    let maxTs = -Infinity;
    let minVal = Infinity;
    let maxVal = -Infinity;
    const tsSet = new Set<number>();

    for (const s of visibleSeries) {
      for (const p of s.points) {
        tsSet.add(p.ts);
        if (p.ts < minTs) minTs = p.ts;
        if (p.ts > maxTs) maxTs = p.ts;
        if (p.value < minVal) minVal = p.value;
        if (p.value > maxVal) maxVal = p.value;
      }
    }

    if (!Number.isFinite(minTs) || !Number.isFinite(maxVal)) {
      return {
        bounds: null,
        tsGrid: [] as number[],
        matchToleranceMs: 15000,
        stackedCols: [] as Array<{
          ts: number;
          total: number;
          segs: Array<{ id: string; color: string; y0: number; y1: number; value: number }>;
        }>,
      };
    }

    const sortedGrid = [...tsSet].sort((a, b) => a - b);
    let stepMs = 30000;
    if (sortedGrid.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < sortedGrid.length; i++) {
        const d = sortedGrid[i] - sortedGrid[i - 1];
        if (d > 0) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        stepMs = diffs[Math.floor(diffs.length / 2)];
      }
    }
    const tolMs = Math.max(1000, Math.round(stepMs * 0.55));

    const cols: Array<{
      ts: number;
      total: number;
      segs: Array<{ id: string; color: string; y0: number; y1: number; value: number }>;
    }> = [];

    if (isStackedBar) {
      let maxSum = 0;
      for (const ts of sortedGrid) {
        let acc = 0;
        const segs: Array<{ id: string; color: string; y0: number; y1: number; value: number }> = [];
        for (const s of visibleSeries) {
          const pt = findPointNearTimestamp(s.points, ts, tolMs);
          if (pt && pt.value > 0) {
            segs.push({ id: s.id, color: s.color, y0: acc, y1: acc + pt.value, value: pt.value });
            acc += pt.value;
          }
        }
        if (acc > maxSum) maxSum = acc;
        if (segs.length > 0) cols.push({ ts, total: acc, segs });
      }
      minVal = 0;
      maxVal = maxSum;
    }

    if (minTs === maxTs) {
      minTs -= 60000;
      maxTs += 60000;
    }
    const low = minVal >= 0 ? 0 : minVal * 1.1;
    const high = maxVal === low ? low + 1 : maxVal + (maxVal - low) * 0.12;

    return {
      bounds: { minTs, maxTs, minVal: low, maxVal: high },
      tsGrid: sortedGrid,
      matchToleranceMs: tolMs,
      stackedCols: cols,
    };
  }, [visibleSeries, isStackedBar]);

  // 1:1 CSS pixel viewBox eliminates distortion, squishing on narrow cards, and cursor offset
  const vw = Math.max(280, measuredWidth);
  const vh = height;
  const padL = vw < 420 ? 42 : 54;
  const padR = 14;
  const padT = 12;
  const padB = 24;
  const plotW = Math.max(40, vw - padL - padR);
  const plotH = Math.max(40, vh - padT - padB);

  const toX = (ts: number) =>
    bounds
      ? padL + ((ts - bounds.minTs) / Math.max(1, bounds.maxTs - bounds.minTs)) * plotW
      : padL;
  const toY = (val: number) =>
    bounds
      ? padT + (1 - (val - bounds.minVal) / Math.max(1e-9, bounds.maxVal - bounds.minVal)) * plotH
      : padT;

  const yTickSteps = vh < 200 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const yTicks = bounds
    ? yTickSteps.map((ratio) => ({
        y: padT + (1 - ratio) * plotH,
        val: bounds.minVal + ratio * (bounds.maxVal - bounds.minVal),
      }))
    : [];

  const xTickSteps = vw < 420 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const xTicks = bounds
    ? xTickSteps.map((ratio) => {
        const ts = bounds.minTs + ratio * (bounds.maxTs - bounds.minTs);
        return { x: padL + ratio * plotW, label: formatTimeLabel(ts) };
      })
    : [];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!bounds || tsGrid.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const localX = ((e.clientX - rect.left) / rect.width) * vw;
    const clampedX = Math.min(padL + plotW, Math.max(padL, localX));
    const ratio = (clampedX - padL) / Math.max(1, plotW);
    const targetTs = bounds.minTs + ratio * (bounds.maxTs - bounds.minTs);
    const snapped = snapTimestampToGrid(tsGrid, targetTs);
    if (snapped !== null) setHoverTs(snapped);
  };

  const hoveredX = hoverTs !== null && bounds ? toX(hoverTs) : null;

  const hoveredMatches = useMemo(() => {
    if (hoverTs === null) return [];
    return visibleSeries
      .map((s) => {
        const pt = findPointNearTimestamp(s.points, hoverTs, matchToleranceMs);
        return pt ? { series: s, point: pt } : null;
      })
      .filter(
        (item): item is { series: (typeof visibleSeries)[number]; point: TimeSeriesPoint } =>
          item !== null,
      )
      .sort((a, b) => b.point.value - a.point.value);
  }, [hoverTs, visibleSeries, matchToleranceMs]);

  const hoveredTotal = useMemo(
    () => hoveredMatches.reduce((acc, m) => acc + m.point.value, 0),
    [hoveredMatches],
  );

  const hoverLeftPx =
    hoveredX !== null
      ? computeTooltipLeftPx({
          anchorX: hoveredX,
          containerWidth: vw,
          tooltipWidth: Math.min(248, Math.max(180, vw - 24)),
        })
      : 0;

  const barWidth = Math.max(
    2.5,
    Math.min(18, (plotW / Math.max(1, tsGrid.length)) * 0.72),
  );
  const areaFillOpacity = visibleSeries.length > 3 ? 0.08 : 0.14;

  return (
    <div className="space-y-2.5">
      <div ref={wrapRef} className="relative w-full">
        {!bounds || visibleSeries.length === 0 ? (
          <div
            className="flex items-center justify-center rounded-xl border border-dashed border-line bg-well/60 text-sm text-muted"
            style={{ height }}
          >
            {emptyText}
          </div>
        ) : (
          <svg
            data-testid="explorer-chart-svg"
            width={vw}
            height={vh}
            viewBox={`0 0 ${vw} ${vh}`}
            className="block w-full select-none overflow-visible"
            style={{ height }}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverTs(null)}
          >
            {/* Horizontal grid + Y labels */}
            {yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={vw - padR}
                  y2={t.y}
                  stroke="var(--ks-chart-grid)"
                  strokeWidth="1"
                />
                <text
                  x={padL - 8}
                  y={t.y + 3.5}
                  textAnchor="end"
                  className="fill-muted text-[11px] tabular-nums"
                >
                  {formatCompactVal(t.val)}
                </text>
              </g>
            ))}

            {/* X labels */}
            {xTicks.map((t, i) => (
              <text
                key={i}
                x={t.x}
                y={vh - 5}
                textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
                className="fill-muted text-[11px] tabular-nums"
              >
                {t.label}
              </text>
            ))}

            {/* Subtle hover column highlight behind bars */}
            {chartType === 'bar' && hoveredX !== null && (
              <rect
                x={hoveredX - Math.max(barWidth * 0.8, 6)}
                y={padT}
                width={Math.max(barWidth * 1.6, 12)}
                height={plotH}
                rx="3"
                fill="var(--ks-chip-active)"
              />
            )}

            {/* True Stacked Bar Mode (multi-series non-negative) */}
            {chartType === 'bar' && isStackedBar && (
              <g>
                {stackedCols.map((col) => {
                  const cx = toX(col.ts);
                  const isActive =
                    hoverTs !== null && Math.abs(col.ts - hoverTs) <= matchToleranceMs;
                  return (
                    <g key={col.ts}>
                      {col.segs.map((seg) => {
                        const topY = toY(seg.y1);
                        const botY = toY(seg.y0);
                        const h = Math.max(0.8, botY - topY);
                        return (
                          <rect
                            key={`${col.ts}-${seg.id}`}
                            x={cx - barWidth / 2}
                            y={topY}
                            width={barWidth}
                            height={h}
                            fill={seg.color}
                            opacity={hoverTs === null ? 0.84 : isActive ? 1 : 0.34}
                          />
                        );
                      })}
                    </g>
                  );
                })}
              </g>
            )}

            {/* Single-series Bar Mode OR Line/Area Mode */}
            {!(chartType === 'bar' && isStackedBar) &&
              visibleSeries.map((s) => {
                const color = s.color;
                const coords = s.points.map((p) => ({ x: toX(p.ts), y: toY(p.value), ts: p.ts }));

                if (chartType === 'bar') {
                  return (
                    <g key={s.id}>
                      {coords.map((pt) => {
                        const barH = Math.max(1, padT + plotH - pt.y);
                        const isActive =
                          hoverTs !== null && Math.abs(pt.ts - hoverTs) <= matchToleranceMs;
                        return (
                          <rect
                            key={pt.ts}
                            x={pt.x - barWidth / 2}
                            y={pt.y}
                            width={barWidth}
                            height={barH}
                            rx="1.5"
                            fill={color}
                            opacity={hoverTs === null ? 0.84 : isActive ? 1 : 0.36}
                          />
                        );
                      })}
                    </g>
                  );
                }

                // Split line/area into contiguous segments so topk gaps don't create misleading bridges
                const gapThresholdMs = matchToleranceMs * 4.5;
                const segments: Array<Array<{ x: number; y: number }>> = [];
                let currentSeg: Array<{ x: number; y: number }> = [];
                for (let i = 0; i < coords.length; i++) {
                  if (i > 0 && coords[i].ts - coords[i - 1].ts > gapThresholdMs) {
                    if (currentSeg.length > 0) segments.push(currentSeg);
                    currentSeg = [];
                  }
                  currentSeg.push({ x: coords[i].x, y: coords[i].y });
                }
                if (currentSeg.length > 0) segments.push(currentSeg);

                return (
                  <g key={s.id}>
                    {segments.map((seg, segIdx) => {
                      if (seg.length === 1) {
                        // Do not clutter sparse topk charts with stray isolated static circles
                        return null;
                      }
                      const linePath = buildMonotoneSmoothPath(seg, padT, padT + plotH);
                      const areaPath = `${linePath} L ${seg[seg.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${seg[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
                      return (
                        <g key={segIdx}>
                          {chartType === 'area' && (
                            <path d={areaPath} fill={color} opacity={areaFillOpacity} />
                          )}
                          <path
                            d={linePath}
                            fill="none"
                            stroke={color}
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </g>
                      );
                    })}
                  </g>
                );
              })}

            {/* Hover crosshair & strictly aligned dots */}
            {hoveredX !== null && hoverTs !== null && (
              <g data-testid="explorer-hover-layer">
                <line
                  data-testid="explorer-crosshair"
                  x1={hoveredX}
                  y1={padT}
                  x2={hoveredX}
                  y2={padT + plotH}
                  stroke="var(--ks-border-strong)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                {!isStackedBar &&
                  hoveredMatches.map(({ series: s, point }) => (
                    <circle
                      key={s.id}
                      data-testid="explorer-hover-dot"
                      cx={hoveredX}
                      cy={toY(point.value)}
                      r="3.5"
                      fill={s.color}
                      stroke="var(--ks-surface)"
                      strokeWidth="1.5"
                    />
                  ))}
                {isStackedBar &&
                  (() => {
                    const col = stackedCols.find(
                      (c) => Math.abs(c.ts - hoverTs) <= matchToleranceMs,
                    );
                    if (!col) return null;
                    return (
                      <circle
                        data-testid="explorer-hover-dot"
                        cx={hoveredX}
                        cy={toY(col.total)}
                        r="3.5"
                        fill="var(--ks-ink)"
                        stroke="var(--ks-surface)"
                        strokeWidth="1.5"
                      />
                    );
                  })()}
              </g>
            )}
          </svg>
        )}

        {/* Interactive Tooltip */}
        {hoverTs !== null && hoveredMatches.length > 0 && (
          <div
            data-testid="explorer-tooltip"
            className="pointer-events-none absolute top-2 z-20 w-[248px] max-w-[calc(100%-16px)] rounded-xl border border-line bg-elevated/95 p-2.5 text-xs shadow-lg backdrop-blur-sm"
            style={{ left: hoverLeftPx }}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 font-medium tabular-nums text-muted">
              <span>
                {new Date(toEpochMs(hoverTs)).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
              {isStackedBar && (
                <span className="font-semibold text-ink">合计 {formatCompactVal(hoveredTotal)}</span>
              )}
            </div>
            <div className="max-h-40 space-y-1 overflow-hidden">
              {hoveredMatches.slice(0, 7).map(({ series: s, point }) => (
                <div key={s.id} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-ink-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: s.color }}
                    />
                    <span className="truncate">{s.label}</span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-ink">
                    {formatCompactVal(point.value)}
                  </span>
                </div>
              ))}
              {hoveredMatches.length > 7 && (
                <div className="text-muted">另有 {hoveredMatches.length - 7} 条序列…</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Clickable Series Legend */}
      {indexedSeries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {isStackedBar && (
            <span className="rounded-md border border-line-subtle bg-well px-2 py-0.5 text-xs text-muted">
              堆叠柱状
            </span>
          )}
          {indexedSeries.map((s) => {
            const isHidden = hiddenIds.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => toggleSeries(s.id)}
                className={`ks-tap inline-flex max-w-[260px] items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-opacity ${
                  isHidden
                    ? 'border-line-subtle bg-well text-muted opacity-50 line-through'
                    : 'border-line-subtle bg-surface text-ink-2 hover:border-line-strong'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span className="truncate">{s.label}</span>
                {s.latest !== null && (
                  <span className="shrink-0 font-medium tabular-nums text-ink">
                    {formatCompactVal(s.latest)}
                  </span>
                )}
              </button>
            );
          })}
          {series.length > 12 && (
            <span className="inline-flex items-center px-2 text-xs text-muted">
              仅绘制峰值 Top 12 / {series.length} 条序列
            </span>
          )}
        </div>
      )}
    </div>
  );
}
