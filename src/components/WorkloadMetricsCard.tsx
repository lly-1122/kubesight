import { Activity, RefreshCw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildMonotoneSmoothPath, resolveHoverPointIndex } from '@/lib/chartCurve';
import {
  fetchWorkloadHistory,
  type WorkloadHistorySeries,
  type WorkloadMetricKind,
} from '@/lib/telemetryApi';
import type { TimeRangeMinutes, TimeSeriesPoint } from '@/types/kagent';

interface WorkloadMetricsCardProps {
  clusterId?: string;
  kind: WorkloadMetricKind;
  namespace: string;
  name: string;
}

function formatAxisTime(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatCpu(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(2)} core`;
  if (m >= 100) return `${Math.round(m)}m`;
  if (m >= 1) return `${m.toFixed(1)}m`;
  return `${m.toFixed(2)}m`;
}

function formatMem(mib: number): string {
  if (mib >= 1024) return `${(mib / 1024).toFixed(2)} GiB`;
  if (mib >= 10) return `${mib.toFixed(1)} MiB`;
  return `${mib.toFixed(2)} MiB`;
}

interface MiniSmoothChartProps {
  title: string;
  points: TimeSeriesPoint[];
  colorVar: string;
  formatValue: (v: number) => string;
  loading: boolean;
}

function MiniSmoothChart({
  title,
  points,
  colorVar,
  formatValue,
  loading,
}: MiniSmoothChartProps) {
  const uid = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [chartWidth, setChartWidth] = useState(280);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setChartWidth(w);
    };
    syncWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const nextW = Math.round(entries[0]?.contentRect.width ?? el.getBoundingClientRect().width);
      if (nextW > 0) setChartWidth(nextW);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const W = Math.max(200, chartWidth);
  const H = 104;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const stats = useMemo(() => {
    if (points.length === 0) return { latest: null, peak: null, maxY: 1 };
    let peak = 0;
    for (const p of points) {
      if (p.value > peak) peak = p.value;
    }
    const latest = points[points.length - 1].value;
    const maxY = peak <= 0.001 ? 1 : peak * 1.18;
    return { latest, peak, maxY };
  }, [points]);

  const geo = useMemo(() => {
    if (points.length === 0) {
      return { line: '', area: '', coords: [] as Array<{ x: number; y: number; pt: TimeSeriesPoint }> };
    }
    const n = points.length;
    const coords = points.map((pt, i) => {
      const x = padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
      const ratio = Math.min(1, Math.max(0, pt.value / stats.maxY));
      const y = padT + plotH - ratio * plotH;
      return { x, y, pt };
    });
    const line = buildMonotoneSmoothPath(coords, padT, padT + plotH);
    const area =
      coords.length >= 2
        ? `${line} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
        : '';
    return { line, area, coords };
  }, [points, stats.maxY, plotW, plotH]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (points.length === 0 || !svgRef.current) return;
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
      count: points.length,
    });
    setHoverIdx(idx);
  };

  const activeCoord = hoverIdx !== null ? geo.coords[Math.min(hoverIdx, geo.coords.length - 1)] : undefined;
  const displayVal = activeCoord ? activeCoord.pt.value : stats.latest;

  return (
    <div className="rounded-xl border border-line-subtle bg-surface p-3">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: colorVar }} />
          <span className="text-[11.5px] font-medium text-ink-2">{title}</span>
        </div>
        <div className="text-right font-mono tabular-nums">
          <span className="text-[12.5px] font-semibold text-ink">
            {displayVal !== null ? formatValue(displayVal) : '--'}
          </span>
          {activeCoord ? (
            <span className="ml-1.5 text-[10px] text-muted">
              {formatAxisTime(activeCoord.pt.ts)}
            </span>
          ) : stats.peak !== null ? (
            <span className="ml-1.5 text-[10px] text-muted">
              峰值 {formatValue(stats.peak)}
            </span>
          ) : null}
        </div>
      </div>

      <div ref={containerRef} className="w-full">
        {loading && points.length === 0 ? (
          <div className="flex h-[104px] items-center justify-center rounded-lg bg-well/60 text-[11px] text-muted">
            拉取监控指标...
          </div>
        ) : points.length === 0 ? (
          <div className="flex h-[104px] items-center justify-center rounded-lg bg-well/60 text-[11px] text-muted">
            暂无容器监控数据
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className={`block h-[104px] w-full cursor-crosshair select-none overflow-visible transition-opacity ${loading ? 'opacity-60' : ''}`}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
          >
          <defs>
            <linearGradient id={`mini-grad-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={colorVar} stopOpacity="0.26" />
              <stop offset="100%" stopColor={colorVar} stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Baseline + mid dashed grid */}
          <line
            x1={padL}
            x2={W - padR}
            y1={padT + plotH / 2}
            y2={padT + plotH / 2}
            stroke="var(--ks-chart-grid)"
            strokeDasharray="3 3"
          />
          <line
            x1={padL}
            x2={W - padR}
            y1={padT + plotH}
            y2={padT + plotH}
            stroke="var(--ks-chart-grid)"
          />

          {geo.area && <path d={geo.area} fill={`url(#mini-grad-${uid})`} />}
          {geo.line && (
            <path
              d={geo.line}
              fill="none"
              stroke={colorVar}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* X-axis start & end timestamps */}
          <text x={padL} y={H - 2} textAnchor="start" className="fill-muted font-mono text-[9px]">
            {formatAxisTime(points[0].ts)}
          </text>
          <text x={W - padR} y={H - 2} textAnchor="end" className="fill-muted font-mono text-[9px]">
            {formatAxisTime(points[points.length - 1].ts)}
          </text>

          {/* Active hover crosshair or latest dot */}
          {activeCoord ? (
            <g>
              <line
                x1={activeCoord.x}
                x2={activeCoord.x}
                y1={padT}
                y2={padT + plotH}
                stroke="var(--ks-border-strong)"
                strokeDasharray="2 2"
              />
              <circle cx={activeCoord.x} cy={activeCoord.y} r="6" fill={colorVar} opacity="0.18" />
              <circle
                cx={activeCoord.x}
                cy={activeCoord.y}
                r="3.2"
                fill={colorVar}
                stroke="var(--ks-surface)"
                strokeWidth="1.4"
              />
            </g>
          ) : geo.coords.length > 0 ? (
            <circle
              cx={geo.coords[geo.coords.length - 1].x}
              cy={geo.coords[geo.coords.length - 1].y}
              r="2.4"
              fill={colorVar}
            />
          ) : null}
          </svg>
        )}
      </div>
    </div>
  );
}

export function WorkloadMetricsCard({
  clusterId = 'main',
  kind,
  namespace,
  name,
}: WorkloadMetricsCardProps) {
  const [windowMinutes, setWindowMinutes] = useState<TimeRangeMinutes>(60);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestKey = `${clusterId}/${kind}/${namespace}/${name}/${windowMinutes}#${refreshNonce}`;
  const [loadedKey, setLoadedKey] = useState('');
  const [series, setSeries] = useState<WorkloadHistorySeries | null>(null);

  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let active = true;
    const curKey = `${clusterId}/${kind}/${namespace}/${name}/${windowMinutes}#${refreshNonce}`;
    void fetchWorkloadHistory(kind, namespace, name, windowMinutes, clusterId).then((data) => {
      if (!active) return;
      setSeries(data);
      setLoadedKey(curKey);
    });
    return () => {
      active = false;
    };
  }, [clusterId, kind, namespace, name, windowMinutes, refreshNonce]);

  const timeOpts: Array<{ value: TimeRangeMinutes; label: string }> = [
    { value: 15, label: '15m' },
    { value: 60, label: '1h' },
    { value: 360, label: '6h' },
  ];

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-2">
          <Activity className="h-3.5 w-3.5 text-chart-1" />
          <span>资源趋势</span>
          <span className="font-normal text-muted">
            ({kind === 'Pod' ? '容器' : 'Pod 聚合'})
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-md border border-line-subtle bg-well p-0.5 text-[10.5px]">
            {timeOpts.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setWindowMinutes(opt.value)}
                className={`ks-tap rounded px-1.5 py-0.5 font-mono transition-colors ${
                  windowMinutes === opt.value
                    ? 'bg-surface font-semibold text-ink shadow-2xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setRefreshNonce((n) => n + 1)}
            disabled={loading}
            title="刷新指标趋势"
            className="ks-tap inline-flex h-6 w-6 items-center justify-center rounded-md border border-line-subtle bg-surface text-muted hover:border-line-strong hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin text-chart-1' : ''}`} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <MiniSmoothChart
          title="CPU 消耗"
          points={series?.cpuMillicoresSeries ?? []}
          colorVar="var(--ks-chart-1)"
          formatValue={formatCpu}
          loading={loading}
        />
        <MiniSmoothChart
          title="内存工作集"
          points={series?.memMiBSeries ?? []}
          colorVar="var(--ks-chart-2)"
          formatValue={formatMem}
          loading={loading}
        />
      </div>
    </div>
  );
}
