import { Boxes, SearchCode } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildMonotoneSmoothPath,
  computeTooltipLeftPx,
  resolveHoverPointIndex,
} from '@/lib/chartCurve';
import { useAnimatedNumber } from '@/lib/useAnimatedNumber';
import type { PodPhaseCounts, PodResourceHotspot, TimeSeriesPoint } from '@/types/kagent';

/* ============================================================================
 * 1. Radial Arc Gauge (Precision Calibrated Scale + Capacity Readout)
 * ========================================================================== */
interface RadialGaugeProps {
  label: string;
  percent: number | null;
  usageText?: string;
  sublabel?: string;
  accentVar?: string;
  onAction?: () => void;
  actionHint?: string;
}

const GAUGE_TICKS = Array.from({ length: 21 }, (_, idx) => {
  const pct = idx * 5;
  const deg = 150 + (pct / 100) * 240;
  const rad = (deg * Math.PI) / 180;
  const isMajor = idx % 5 === 0;
  return {
    pct,
    isMajor,
    cos: Math.cos(rad),
    sin: Math.sin(rad),
  };
});

export function RadialGauge({
  label,
  percent,
  usageText,
  sublabel,
  accentVar = 'var(--ks-chart-1)',
  onAction,
  actionHint = '点击 AI 诊断',
}: RadialGaugeProps) {
  const [hovered, setHovered] = useState(false);
  const animatedPercent = useAnimatedNumber(percent, 560);

  const vw = 136;
  const vh = 114;
  const cx = 68;
  const cy = 64;
  const r = 40;
  const stroke = hovered ? 7.2 : 6.2;
  const circumference = 2 * Math.PI * r;
  const arcFraction = 240 / 360;
  const arcLength = circumference * arcFraction;

  const clamped = animatedPercent !== null ? Math.min(100, Math.max(0, animatedPercent)) : 0;
  const filledLength = (clamped / 100) * arcLength;

  const strokeColor =
    percent === null
      ? 'var(--ks-muted)'
      : clamped >= 88
        ? 'var(--ks-err)'
        : clamped >= 75
          ? 'var(--ks-warn)'
          : accentVar;

  const tooltipText = [
    label,
    animatedPercent !== null ? `${clamped.toFixed(1)}%` : null,
    usageText ? `已用/总量: ${usageText}` : null,
    sublabel || null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <button
      type="button"
      onClick={onAction}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      disabled={!onAction}
      title={tooltipText}
      className="ks-tap group flex flex-col items-center rounded-xl px-1.5 py-1.5 text-center transition-colors hover:bg-chip/75 disabled:cursor-default"
    >
      <div className="relative aspect-[136/114] w-full max-w-[152px]">
        <svg
          viewBox={`0 0 ${vw} ${vh}`}
          className="h-full w-full overflow-visible"
        >
          {/* Outer Precision Scale Ticks (0%..100%, major ticks at 0/25/50/75/100) */}
          {GAUGE_TICKS.map((tk) => {
            const innerR = tk.isMajor ? r + 6.2 : r + 6.8;
            const outerR = tk.isMajor ? r + 10.8 : r + 9;
            const active = animatedPercent !== null && tk.pct <= clamped + 0.5;
            return (
              <line
                key={tk.pct}
                x1={cx + innerR * tk.cos}
                y1={cy + innerR * tk.sin}
                x2={cx + outerR * tk.cos}
                y2={cy + outerR * tk.sin}
                stroke={active ? strokeColor : 'var(--ks-border-strong)'}
                strokeWidth={tk.isMajor ? 1.5 : 1}
                strokeLinecap="round"
                opacity={active ? (tk.isMajor ? 0.92 : 0.65) : tk.isMajor ? 0.62 : 0.35}
                style={{ transition: 'stroke 220ms ease, opacity 220ms ease' }}
              />
            );
          })}

          {/* Calibrated Scale Numerals (0 / 50 / 100) */}
          <text
            x={cx - 51}
            y={cy + 34}
            textAnchor="middle"
            className="fill-muted text-[9.5px] tabular-nums"
            opacity="0.85"
          >
            0
          </text>
          <text
            x={cx}
            y={cy - 54}
            textAnchor="middle"
            className="fill-muted text-[9.5px] tabular-nums"
            opacity="0.85"
          >
            50
          </text>
          <text
            x={cx + 51}
            y={cy + 34}
            textAnchor="middle"
            className="fill-muted text-[9.5px] tabular-nums"
            opacity="0.85"
          >
            100
          </text>

          {/* Background Arc Track */}
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="var(--ks-track)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${arcLength} ${circumference}`}
            transform={`rotate(150 ${cx} ${cy})`}
            style={{ transition: 'stroke-width 180ms ease' }}
          />
          {/* Foreground Value Arc */}
          {animatedPercent !== null && (
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={strokeColor}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={`${filledLength} ${circumference}`}
              transform={`rotate(150 ${cx} ${cy})`}
              style={{
                transition: 'stroke-width 180ms ease, stroke 250ms ease',
              }}
            />
          )}
          {/* Center Percentage Readout — SVG text scales 1:1 with ring at every viewport */}
          <text
            x={cx}
            y={cy + 7}
            textAnchor="middle"
            className="fill-ink font-semibold tabular-nums"
          >
            <tspan fontSize="19" letterSpacing="-0.02em">
              {animatedPercent !== null ? clamped.toFixed(1) : '--'}
            </tspan>
            {animatedPercent !== null && (
              <tspan dx="1.5" fontSize="11" className="fill-muted font-medium">
                %
              </tspan>
            )}
          </text>
        </svg>
      </div>

      <span className="mt-1 text-[13px] font-medium text-ink transition-colors">
        {label}
      </span>

      <span className="mt-0.5 max-w-full truncate text-[12px] font-medium tabular-nums text-muted">
        {hovered && onAction ? (
          <span className="font-medium text-chart-1">{actionHint} →</span>
        ) : (
          usageText || '--'
        )}
      </span>
    </button>
  );
}

/* ============================================================================
 * 2. Pod Phase Donut Ring Chart (Interactive Segment & Legend Hover)
 * ========================================================================== */
export type PodDonutFilter = 'running' | 'succeeded' | 'abnormal';

interface PodDonutChartProps {
  phases: PodPhaseCounts;
  abnormalCount: number | null;
  available: boolean;
  onOpenPodsView?: (filter?: PodDonutFilter) => void;
}

export function PodDonutChart({
  phases,
  abnormalCount,
  available,
  onOpenPodsView,
}: PodDonutChartProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const size = 106;
  const baseStroke = 9.5;
  const r = (size - 12) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const c = 2 * Math.PI * r;

  const abnormal = Math.max(
    abnormalCount ?? 0,
    phases.Pending + phases.Failed + phases.Unknown,
  );
  const healthyRunning = Math.max(
    0,
    phases.Running -
      Math.max(0, (abnormalCount ?? 0) - (phases.Pending + phases.Failed + phases.Unknown)),
  );
  const succeeded = phases.Succeeded;
  const total = healthyRunning + succeeded + abnormal;

  const animatedTotal = useAnimatedNumber(available ? total : null, 450);

  const segments = useMemo(() => {
    if (!available || total === 0) return [];
    const raw = [
      { key: 'running', label: '运行中', value: healthyRunning, color: 'var(--ks-ok)' },
      { key: 'succeeded', label: '已完成', value: succeeded, color: 'var(--ks-chart-1)' },
      { key: 'abnormal', label: '异常', value: abnormal, color: 'var(--ks-err)' },
    ].filter((s) => s.value > 0);

    let accOffset = 0;
    return raw.map((seg) => {
      const len = (seg.value / total) * c;
      const item = {
        ...seg,
        pct: Math.round((seg.value / total) * 100),
        len: Math.max(0, len - (raw.length > 1 ? 2 : 0)),
        offset: -accOffset,
      };
      accOffset += len;
      return item;
    });
  }, [abnormal, available, c, healthyRunning, succeeded, total]);

  const hoveredSeg = segments.find((s) => s.key === hoveredKey);

  const legendRows: Array<{
    key: PodDonutFilter;
    label: string;
    dotClass: string;
    value: number;
    valClass: string;
  }> = [
    {
      key: 'running',
      label: '运行中',
      dotClass: 'bg-ok',
      value: healthyRunning,
      valClass: 'font-semibold text-ink',
    },
    {
      key: 'succeeded',
      label: '已完成 Job',
      dotClass: 'bg-chart-1',
      value: succeeded,
      valClass: 'font-medium text-ink-2',
    },
    {
      key: 'abnormal',
      label: '异常 / 未就绪',
      dotClass: 'bg-err',
      value: abnormal,
      valClass: abnormal > 0 ? 'font-semibold text-err-ink' : 'font-semibold text-muted',
    },
  ];

  return (
    <div className="flex items-center gap-4">
      <button
        type="button"
        onClick={() => onOpenPodsView?.()}
        disabled={!onOpenPodsView}
        title={onOpenPodsView ? '点击查看全部 Pod' : undefined}
        className="ks-tap group relative shrink-0 rounded-full focus:outline-none disabled:cursor-default"
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible">
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="var(--ks-track)"
            strokeWidth={baseStroke}
          />
          <g transform={`rotate(-90 ${cx} ${cy})`}>
            {segments.map((s) => {
              const isHighlighted = hoveredKey === s.key;
              const isDimmed = hoveredKey !== null && !isHighlighted;
              return (
                <circle
                  key={s.key}
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={isHighlighted ? 10.5 : baseStroke}
                  strokeDasharray={`${s.len} ${c}`}
                  strokeDashoffset={s.offset}
                  onMouseEnter={() => setHoveredKey(s.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  style={{
                    opacity: isDimmed ? 0.35 : 1,
                    transition:
                      'stroke-dasharray 450ms cubic-bezier(0.22, 1, 0.36, 1), stroke-dashoffset 450ms ease, stroke-width 160ms ease, opacity 160ms ease',
                  }}
                />
              );
            })}
          </g>
        </svg>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          {hoveredSeg ? (
            <>
              <span className="text-[19px] font-semibold tracking-tight tabular-nums text-ink">
                {hoveredSeg.pct}%
              </span>
              <span className="text-[12px] font-medium text-ink-2">{hoveredSeg.label}</span>
            </>
          ) : (
            <>
              <span className="text-[22px] font-semibold tracking-tight tabular-nums text-ink transition-transform duration-150 group-hover:scale-105">
                {animatedTotal !== null ? Math.round(animatedTotal) : '--'}
              </span>
              <span className="text-[12px] text-muted">Pods</span>
            </>
          )}
        </div>
      </button>

      <div className="min-w-0 flex-1 space-y-1.5 text-[13px]">
        {legendRows.map((row) => {
          const sharePct = available && total > 0 ? Math.round((row.value / total) * 100) : null;
          return (
            <button
              key={row.key}
              type="button"
              disabled={!onOpenPodsView}
              title={onOpenPodsView ? `点击查看「${row.label}」Pod` : undefined}
              onMouseEnter={() => setHoveredKey(row.key)}
              onMouseLeave={() => setHoveredKey(null)}
              onClick={() => onOpenPodsView?.(row.key)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors disabled:cursor-default ${
                onOpenPodsView ? 'cursor-pointer' : ''
              } ${hoveredKey === row.key ? 'bg-chip' : 'hover:bg-chip/60'}`}
            >
              <span className="inline-flex items-center gap-2 text-ink-2">
                <span className={`h-2.5 w-2.5 rounded-full ${row.dotClass}`} />
                <span>{row.label}</span>
              </span>
              <span className="inline-flex items-baseline gap-1.5 tabular-nums">
                <span className={`text-[14px] ${row.valClass}`}>
                  {available ? row.value : '--'}
                </span>
                {sharePct !== null && (
                  <span className="w-9 text-right text-[12px] text-muted">{sharePct}%</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. Interactive Dual-Series SVG Area Trend Chart (Crosshair + Halo + Tooltip)
 * ========================================================================== */
interface SeriesSpec {
  label: string;
  colorVar: string;
  points: TimeSeriesPoint[];
  unit: string;
}

interface InteractiveTrendChartProps {
  title: string;
  subtitle?: string;
  seriesA: SeriesSpec;
  seriesB: SeriesSpec;
  peakOverlayA?: TimeSeriesPoint[];
  peakOverlayB?: TimeSeriesPoint[];
  fixedMaxY?: number;
  refreshing?: boolean;
  embedded?: boolean;
  formatValue?: (v: number) => string;
}

function formatAxisTime(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildSeriesGeometry(
  pts: TimeSeriesPoint[],
  maxY: number,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
) {
  if (pts.length === 0) {
    return {
      line: '',
      area: '',
      coords: [] as Array<{ x: number; y: number; pt: TimeSeriesPoint }>,
    };
  }
  const n = pts.length;
  const coords = pts.map((pt, i) => {
    const x = padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const ratio = Math.min(1, Math.max(0, pt.value / maxY));
    const y = padT + plotH - ratio * plotH;
    return { x, y, pt };
  });
  const line = buildMonotoneSmoothPath(coords, padT, padT + plotH);
  const area = `${line} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  return { line, area, coords };
}

export function InteractiveTrendChart({
  title,
  subtitle,
  seriesA,
  seriesB,
  peakOverlayA,
  peakOverlayB,
  fixedMaxY,
  refreshing = false,
  embedded = false,
  formatValue = (v) => `${v.toFixed(1)}%`,
}: InteractiveTrendChartProps) {
  const uid = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [chartSize, setChartSize] = useState({ w: 540, h: 148 });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showA, setShowA] = useState(true);
  const [showB, setShowB] = useState(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0) {
        setChartSize((prev) => ({
          w,
          h: embedded && h >= 100 ? h : prev.h,
        }));
      }
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect ?? el.getBoundingClientRect();
      const nextW = Math.round(r.width);
      const nextH = Math.round(r.height);
      if (nextW > 0) {
        setChartSize((prev) => ({
          w: nextW,
          h: embedded && nextH >= 100 ? nextH : prev.h,
        }));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [embedded]);

  const W = Math.max(300, chartSize.w);
  const H = embedded ? Math.max(112, chartSize.h) : 148;
  const isPercentSeries = seriesA.unit === '%' && seriesB.unit === '%';
  const padL = isPercentSeries ? 46 : 62;
  const padR = 12;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const basePoints =
    seriesA.points.length >= seriesB.points.length ? seriesA.points : seriesB.points;
  const count = basePoints.length;

  const maxY = useMemo(() => {
    if (fixedMaxY !== undefined) return fixedMaxY;
    let peak = 0;
    const includeA = showA || (!showA && !showB);
    const includeB = showB || (!showA && !showB);
    if (includeA) {
      for (const p of seriesA.points) if (p.value > peak) peak = p.value;
      if (peakOverlayA) {
        for (const p of peakOverlayA) if (p.value > peak) peak = p.value;
      }
    }
    if (includeB) {
      for (const p of seriesB.points) if (p.value > peak) peak = p.value;
      if (peakOverlayB) {
        for (const p of peakOverlayB) if (p.value > peak) peak = p.value;
      }
    }
    if (isPercentSeries) {
      if (peak <= 0.1) return 10;
      const padded = peak * 1.28;
      if (padded >= 100) return 100;
      const step = padded <= 20 ? 5 : 10;
      return Math.min(100, Math.max(10, Math.ceil(padded / step) * step));
    }
    if (peak <= 1) return 2;
    return Math.ceil(peak * 1.22);
  }, [fixedMaxY, isPercentSeries, peakOverlayA, peakOverlayB, seriesA.points, seriesB.points, showA, showB]);

  const geoA = useMemo(
    () => buildSeriesGeometry(seriesA.points, maxY, padL, padT, plotW, plotH),
    [seriesA.points, maxY, padL, plotW, plotH],
  );
  const geoB = useMemo(
    () => buildSeriesGeometry(seriesB.points, maxY, padL, padT, plotW, plotH),
    [seriesB.points, maxY, padL, plotW, plotH],
  );
  const geoPeakA = useMemo(
    () =>
      peakOverlayA && peakOverlayA.length > 1
        ? buildSeriesGeometry(peakOverlayA, maxY, padL, padT, plotW, plotH)
        : null,
    [peakOverlayA, maxY, padL, plotW, plotH],
  );
  const geoPeakB = useMemo(
    () =>
      peakOverlayB && peakOverlayB.length > 1
        ? buildSeriesGeometry(peakOverlayB, maxY, padL, padT, plotW, plotH)
        : null,
    [peakOverlayB, maxY, padL, plotW, plotH],
  );

  const rawLatestA = seriesA.points[seriesA.points.length - 1]?.value ?? null;
  const rawLatestB = seriesB.points[seriesB.points.length - 1]?.value ?? null;
  const animLatestA = useAnimatedNumber(rawLatestA, 480);
  const animLatestB = useAnimatedNumber(rawLatestB, 480);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (count === 0 || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const idx = resolveHoverPointIndex({
      clientX: e.clientX,
      rectLeft: rect.left,
      rectWidth: rect.width,
      rectHeight: rect.height,
      viewBoxW: W,
      viewBoxH: H,
      padL,
      plotW,
      count,
    });
    setHoverIdx(idx);
  };

  const hoverCoordA =
    showA && hoverIdx !== null
      ? geoA.coords[Math.min(hoverIdx, geoA.coords.length - 1)]
      : undefined;
  const hoverCoordB =
    showB && hoverIdx !== null
      ? geoB.coords[Math.min(hoverIdx, geoB.coords.length - 1)]
      : undefined;
  const hoverTs = hoverCoordA?.pt.ts ?? hoverCoordB?.pt.ts;

  const yTicks = [0, maxY / 2, maxY];
  const xTickIndices =
    count >= 4
      ? [0, Math.floor((count - 1) / 3), Math.floor(((count - 1) * 2) / 3), count - 1]
      : count > 0
        ? [0, count - 1]
        : [];

  return (
    <div
      className={
        embedded
          ? 'relative flex h-full w-full flex-col overflow-hidden p-4'
          : 'ks-dash-card relative overflow-hidden rounded-xl p-4'
      }
    >
      {refreshing && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] overflow-hidden bg-transparent">
          <div className="ks-refresh-bar h-full w-2/5 bg-gradient-to-r from-transparent via-chart-1 to-transparent" />
        </div>
      )}

      {/* Header & Interactive Click-to-Filter Legend */}
      <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2 sm:flex-nowrap sm:items-center">
        <div className="min-w-0">
          <h3 className="truncate text-[13.5px] font-semibold text-ink">{title}</h3>
          {subtitle && <p className="truncate text-[11px] text-muted">{subtitle}</p>}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums">
          <button
            type="button"
            onClick={() => setShowA((v) => !v)}
            aria-pressed={showA}
            title={showA ? `点击隐藏${seriesA.label}曲线` : `点击显示${seriesA.label}曲线`}
            className={`ks-tap inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-all ${
              showA
                ? 'border-line-subtle bg-well/80 hover:border-line-strong hover:bg-surface'
                : 'border-transparent bg-well/35 opacity-45 hover:border-line-subtle hover:opacity-85'
            }`}
          >
            <span
              className="h-2 w-2 rounded-full transition-colors"
              style={
                showA
                  ? { backgroundColor: seriesA.colorVar }
                  : { border: `1.5px solid ${seriesA.colorVar}`, backgroundColor: 'transparent' }
              }
            />
            <span className={showA ? 'font-medium text-ink-2' : 'text-muted'}>
              {seriesA.label}
            </span>
            <span className="font-semibold text-ink">
              {hoverCoordA
                ? formatValue(hoverCoordA.pt.value)
                : animLatestA !== null
                  ? formatValue(animLatestA)
                  : '--'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowB((v) => !v)}
            aria-pressed={showB}
            title={showB ? `点击隐藏${seriesB.label}曲线` : `点击显示${seriesB.label}曲线`}
            className={`ks-tap inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-all ${
              showB
                ? 'border-line-subtle bg-well/80 hover:border-line-strong hover:bg-surface'
                : 'border-transparent bg-well/35 opacity-45 hover:border-line-subtle hover:opacity-85'
            }`}
          >
            <span
              className="h-2 w-2 rounded-full transition-colors"
              style={
                showB
                  ? { backgroundColor: seriesB.colorVar }
                  : { border: `1.5px solid ${seriesB.colorVar}`, backgroundColor: 'transparent' }
              }
            />
            <span className={showB ? 'font-medium text-ink-2' : 'text-muted'}>
              {seriesB.label}
            </span>
            <span className="font-semibold text-ink">
              {hoverCoordB
                ? formatValue(hoverCoordB.pt.value)
                : animLatestB !== null
                  ? formatValue(animLatestB)
                  : '--'}
            </span>
          </button>
        </div>
      </div>

      {/* SVG Canvas */}
      <div
        ref={containerRef}
        className={`relative w-full select-none ${embedded ? 'min-h-[112px] flex-1' : ''}`}
      >
        {count === 0 ? (
          <div
            className={`flex items-center justify-center rounded-lg border border-line-subtle bg-well text-[12px] text-muted ${
              embedded ? 'h-full min-h-[112px]' : 'h-[148px]'
            }`}
          >
            正在拉取时序监控曲线...
          </div>
        ) : (
          <>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              className={`block w-full cursor-crosshair overflow-visible ${
                embedded ? 'h-full' : 'h-[148px]'
              }`}
              onMouseMove={handleMouseMove}
              onMouseLeave={() => setHoverIdx(null)}
            >
            <defs>
              <linearGradient id={`gradA-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={seriesA.colorVar} stopOpacity="0.24" />
                <stop offset="100%" stopColor={seriesA.colorVar} stopOpacity="0.0" />
              </linearGradient>
              <linearGradient id={`gradB-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={seriesB.colorVar} stopOpacity="0.20" />
                <stop offset="100%" stopColor={seriesB.colorVar} stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Horizontal Gridlines & Y Labels */}
            {yTicks.map((val) => {
              const y = padT + plotH - (val / maxY) * plotH;
              return (
                <g key={val}>
                  <line
                    x1={padL}
                    x2={W - padR}
                    y1={y}
                    y2={y}
                    stroke="var(--ks-chart-grid)"
                    strokeDasharray={val === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-muted text-[9.5px] tabular-nums"
                  >
                    {fixedMaxY === 100
                      ? `${Math.round(val)}%`
                      : isPercentSeries
                        ? `${Number.isInteger(val) ? val : val.toFixed(1)}%`
                        : formatValue(val)}
                  </text>
                </g>
              );
            })}

            {/* Optional Multi-Node Peak Reference Overlays (dashed subtle lines) */}
            {showB && geoPeakB?.line && (
              <path
                d={geoPeakB.line}
                fill="none"
                stroke={seriesB.colorVar}
                strokeWidth="1.2"
                strokeDasharray="3 3"
                opacity="0.45"
              />
            )}
            {showA && geoPeakA?.line && (
              <path
                d={geoPeakA.line}
                fill="none"
                stroke={seriesA.colorVar}
                strokeWidth="1.2"
                strokeDasharray="3 3"
                opacity="0.45"
              />
            )}

            {/* Area & Line Series B */}
            {showB && geoB.area && <path d={geoB.area} fill={`url(#gradB-${uid})`} />}
            {showB && geoB.line && (
              <path
                d={geoB.line}
                fill="none"
                stroke={seriesB.colorVar}
                strokeWidth={hoverIdx !== null ? '2' : '1.75'}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Area & Line Series A */}
            {showA && geoA.area && <path d={geoA.area} fill={`url(#gradA-${uid})`} />}
            {showA && geoA.line && (
              <path
                d={geoA.line}
                fill="none"
                stroke={seriesA.colorVar}
                strokeWidth={hoverIdx !== null ? '2.1' : '1.85'}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Live Latest Pulse Dots at Right Edge (when not hovering) */}
            {hoverIdx === null && showB && geoB.coords.length > 0 && (
              <circle
                cx={geoB.coords[geoB.coords.length - 1].x}
                cy={geoB.coords[geoB.coords.length - 1].y}
                r="2.6"
                fill={seriesB.colorVar}
              />
            )}
            {hoverIdx === null && showA && geoA.coords.length > 0 && (
              <circle
                cx={geoA.coords[geoA.coords.length - 1].x}
                cy={geoA.coords[geoA.coords.length - 1].y}
                r="2.6"
                fill={seriesA.colorVar}
              />
            )}

            {/* Empty Series Hint when both series are toggled off */}
            {!showA && !showB && (
              <text
                x={padL + plotW / 2}
                y={padT + plotH / 2 + 3}
                textAnchor="middle"
                className="fill-muted text-[11px]"
              >
                已隐藏全部曲线，点击右上角图例可重新启用
              </text>
            )}

            {/* X-Axis Timestamps */}
            {Array.from(new Set(xTickIndices)).map((idx) => {
              const pt = basePoints[idx];
              if (!pt) return null;
              const x = padL + (count === 1 ? plotW / 2 : (idx / (count - 1)) * plotW);
              return (
                <text
                  key={idx}
                  x={x}
                  y={H - 4}
                  textAnchor={idx === 0 ? 'start' : idx === count - 1 ? 'end' : 'middle'}
                  className="fill-muted font-mono text-[9.5px]"
                >
                  {formatAxisTime(pt.ts)}
                </text>
              );
            })}

            {/* Hover Crosshair & Glowing Active Dots */}
            {hoverIdx !== null && (hoverCoordA || hoverCoordB) && (
              <g>
                <line
                  x1={(hoverCoordA ?? hoverCoordB)!.x}
                  x2={(hoverCoordA ?? hoverCoordB)!.x}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="var(--ks-border-strong)"
                  strokeDasharray="2 2"
                />
                {hoverCoordB && (
                  <>
                    <circle
                      cx={hoverCoordB.x}
                      cy={hoverCoordB.y}
                      r="8"
                      fill={seriesB.colorVar}
                      opacity="0.18"
                    />
                    <circle
                      cx={hoverCoordB.x}
                      cy={hoverCoordB.y}
                      r="3.8"
                      fill={seriesB.colorVar}
                      stroke="var(--ks-surface)"
                      strokeWidth="1.5"
                    />
                  </>
                )}
                {hoverCoordA && (
                  <>
                    <circle
                      cx={hoverCoordA.x}
                      cy={hoverCoordA.y}
                      r="8"
                      fill={seriesA.colorVar}
                      opacity="0.18"
                    />
                    <circle
                      cx={hoverCoordA.x}
                      cy={hoverCoordA.y}
                      r="3.8"
                      fill={seriesA.colorVar}
                      stroke="var(--ks-surface)"
                      strokeWidth="1.5"
                    />
                  </>
                )}
              </g>
            )}
          </svg>

          {/* Floating Tooltip — follows active crosshair and flips before right edge */}
          {hoverIdx !== null && hoverTs !== undefined && (hoverCoordA || hoverCoordB) && (
            <div
              className="animate-fade-in pointer-events-none absolute top-1 z-10 min-w-[144px] rounded-lg border border-line bg-elevated/95 px-2.5 py-1.5 text-[11px] tabular-nums shadow-md backdrop-blur-sm transition-[left] duration-75 ease-out"
              style={{
                left: `${computeTooltipLeftPx({
                  anchorX: (hoverCoordA ?? hoverCoordB)!.x,
                  containerWidth: W,
                  tooltipWidth: 162,
                  gap: 12,
                  minLeft: padL,
                  rightMargin: 6,
                })}px`,
              }}
            >
              <div className="mb-0.5 font-mono text-[10px] text-muted">
                {new Date(hoverTs * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
              </div>
              {hoverCoordA && (
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1 text-ink-2">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: seriesA.colorVar }}
                    />
                    {seriesA.label}
                  </span>
                  <span className="font-mono font-semibold text-ink">
                    {formatValue(hoverCoordA.pt.value)}
                  </span>
                </div>
              )}
              {hoverCoordB && (
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1 text-ink-2">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: seriesB.colorVar }}
                    />
                    {seriesB.label}
                  </span>
                  <span className="font-mono font-semibold text-ink">
                    {formatValue(hoverCoordB.pt.value)}
                  </span>
                </div>
              )}
            </div>
          )}
          </>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. Pod Resource Hotspot Horizontal Bars (Hover Lift + Headlamp & AI Actions)
 * ========================================================================== */
interface PodHotspotBarsProps {
  title: string;
  items: PodResourceHotspot[];
  barColorVar: string;
  formatValue: (val: number) => string;
  onInspectPod: (namespace: string, pod: string) => void;
  onLocateInHeadlamp?: (namespace: string, pod: string) => void;
}

export function PodHotspotBars({
  title,
  items,
  barColorVar,
  formatValue,
  onInspectPod,
  onLocateInHeadlamp,
}: PodHotspotBarsProps) {
  const maxVal = items.length > 0 ? Math.max(...items.map((i) => i.value), 1e-6) : 1;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium text-ink-2">{title}</span>
        <span className="text-[10.5px] text-muted">Top {items.length || 5}</span>
      </div>

      {items.length === 0 ? (
        <div className="rounded-lg border border-line-subtle bg-well px-3 py-4 text-center text-[12px] text-muted">
          暂无容器资源排行数据
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((it) => {
            const pct = it.value > 0 ? Math.min(100, Math.max(4, (it.value / maxVal) * 100)) : 0;
            return (
              <div
                key={`${it.namespace}/${it.pod}`}
                onClick={() => {
                  if (onLocateInHeadlamp) {
                    onLocateInHeadlamp(it.namespace, it.pod);
                  } else {
                    onInspectPod(it.namespace, it.pod);
                  }
                }}
                className="group cursor-pointer rounded-lg border border-line-subtle bg-well/60 px-2.5 py-2 transition-all duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:bg-surface hover:shadow-xs"
              >
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded bg-chip px-1.5 py-px font-mono text-[10px] text-muted transition-colors group-hover:text-ink-2">
                      {it.namespace}
                    </span>
                    <span
                      title={it.pod}
                      className="truncate font-mono text-[11.5px] text-ink"
                    >
                      {it.pod}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <span className="font-mono text-[11.5px] font-medium tabular-nums text-ink-2 transition-colors group-hover:text-ink">
                      {formatValue(it.value)}
                    </span>

                    {onLocateInHeadlamp && (
                      <button
                        type="button"
                        title={`在 Headlamp 中查看 ${it.namespace}/${it.pod}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onLocateInHeadlamp(it.namespace, it.pod);
                        }}
                        className="ks-tap hidden rounded px-1 py-0.5 text-[10px] text-muted hover:bg-chip-hover hover:text-ink group-hover:inline-flex items-center gap-0.5"
                      >
                        <Boxes className="h-3 w-3" />
                      </button>
                    )}

                    <button
                      type="button"
                      title={`让 AI 诊断 ${it.namespace}/${it.pod}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onInspectPod(it.namespace, it.pod);
                      }}
                      className="ks-tap rounded px-1 py-0.5 text-muted opacity-0 transition-opacity hover:bg-info-soft hover:text-info-ink group-hover:opacity-100 focus:opacity-100"
                    >
                      <SearchCode className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)] transition-all duration-150 group-hover:h-2">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: barColorVar,
                      transition: 'width 460ms cubic-bezier(0.22, 1, 0.36, 1)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
