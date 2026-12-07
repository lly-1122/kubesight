import {
  AlertTriangle,
  GripVertical,
  Pencil,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  Component,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  buildMonotoneSmoothPath,
  computeTooltipLeftPx,
  resolveHoverPointIndex,
} from '@/lib/chartCurve';
import type { MetricWidgetDefinition } from '@/lib/dashboardConfig';
import { computeBottleneckMetric } from '@/lib/nodeTelemetry';
import {
  buildWidgetAiPrompt,
  evaluateThreshold,
  formatMetricValue,
  formatWindowLabel,
  runPromWidgetQuery,
  type PromWidgetResult,
  type ThresholdSeverity,
} from '@/lib/promCustomApi';
import type { NodeTelemetryItem, TimeRangeMinutes } from '@/types/kagent';

import type { AiProbeMode } from './AiProbeFab';

export interface ProbeTargetEntry {
  title: string;
  getPrompt: () => { prompt: string; agentName?: string };
}

/* ============================================================================
 * Single-Card Error Boundary (guarantees isolated crash resilience)
 * ========================================================================== */
interface WidgetErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class WidgetErrorBoundary extends Component<
  { title: string; children: ReactNode },
  WidgetErrorBoundaryState
> {
  state: WidgetErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): WidgetErrorBoundaryState {
    return { hasError: true, message: error?.message || '卡片渲染异常' };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Isolated at card boundary
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="ks-dash-card flex h-full flex-col items-center justify-center gap-2 rounded-xl p-4 text-center">
          <AlertTriangle className="h-4 w-4 text-warn" />
          <div className="text-[12px] font-medium text-ink">{this.props.title} 渲染失败</div>
          <div className="max-w-full truncate font-mono text-[10.5px] text-muted">
            {this.state.message}
          </div>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="ks-tap rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] text-ink-2 hover:text-ink"
          >
            重新渲染
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ============================================================================
 * Reusable Shell for Both Built-in and Dynamic Metric Widgets
 * ========================================================================== */
interface DashboardCardFrameProps {
  title: string;
  editMode: boolean;
  onRemove?: () => void;
  onEdit?: () => void;
  probeTargetId?: string;
  probeMode?: AiProbeMode;
  probeHovered?: boolean;
  onProbePick?: (targetId: string) => void;
  severity?: ThresholdSeverity;
  children: ReactNode;
}

export function DashboardCardFrame({
  title,
  editMode,
  onRemove,
  onEdit,
  probeTargetId,
  probeMode = 'idle',
  probeHovered = false,
  onProbePick,
  severity = 'ok',
  children,
}: DashboardCardFrameProps) {
  const isProbeEnabled = !editMode && Boolean(probeTargetId);
  const isProbeActive = isProbeEnabled && (probeMode === 'drag' || probeMode === 'pick');
  const isProbeHighlighted = isProbeActive && probeHovered;

  const borderClass = editMode
    ? 'ring-1 ring-chart-1/35 hover:ring-chart-1/70'
    : isProbeHighlighted
      ? 'ring-2 ring-chart-1 border-chart-1/70 shadow-[0_0_24px_-6px_var(--ks-chart-1)]'
      : isProbeActive
        ? 'ring-1 ring-chart-1/40 border-chart-1/40'
        : severity === 'crit'
          ? 'border-err-line/80'
          : severity === 'warn'
            ? 'border-warn-line/80'
            : '';

  return (
    <div
      data-ai-probe-id={isProbeEnabled ? probeTargetId : undefined}
      className={`ks-dash-card relative flex h-full w-full flex-col overflow-hidden rounded-xl ${borderClass}`}
    >
      {editMode && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-well/90 px-2.5 py-1">
          <div
            className="ks-grid-drag-handle flex min-w-0 flex-1 cursor-grab items-center gap-1.5 text-[11px] font-medium text-ink-2 select-none active:cursor-grabbing"
            title="按住拖动调整卡片位置"
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span className="truncate">{title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                title="编辑此自定义指标卡"
                className="ks-tap inline-flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-chip hover:text-ink"
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={onRemove}
                title="从当前视图移除此卡片"
                className="ks-tap inline-flex h-5 w-5 items-center justify-center rounded text-muted hover:bg-err-soft hover:text-err-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">{children}</div>

      {/* Drop / Pick Visual Highlight Overlay when AI Probe hovers this card */}
      {isProbeHighlighted && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-chart-1/[0.08] backdrop-blur-[1.5px]">
          <div className="animate-fade-in inline-flex max-w-[90%] items-center gap-1.5 rounded-full border border-chart-1/70 bg-elevated/95 px-3.5 py-1.5 text-[12px] font-semibold text-ink shadow-lg">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-chart-1" />
            <span className="truncate">
              {probeMode === 'drag'
                ? `松手由 AI 诊断：${title}`
                : `点击由 AI 诊断：${title}`}
            </span>
          </div>
        </div>
      )}

      {/* Pick-Mode Click Capture Overlay (prevents accidental clicks on inner links/buttons) */}
      {isProbeEnabled && probeMode === 'pick' && probeTargetId && (
        <button
          type="button"
          aria-label={`选择「${title}」由 AI 诊断`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onProbePick?.(probeTargetId);
          }}
          className="absolute inset-0 z-30 cursor-crosshair bg-transparent focus:outline-none"
        />
      )}
    </div>
  );
}

/* ============================================================================
 * Responsive Single-Series Smooth Chart (scales cleanly with RGL resize)
 * ========================================================================== */
function MetricTimeSeriesCanvas({
  points,
  unit,
  severity,
  warnThreshold,
  critThreshold,
}: {
  points: PromWidgetResult['series'];
  unit: string;
  severity: ThresholdSeverity;
  warnThreshold?: number;
  critThreshold?: number;
}) {
  const uid = useId().replace(/:/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 420, h: 120 });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ w: Math.max(220, Math.round(rect.width)), h: Math.max(88, Math.round(rect.height)) });
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect ?? el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setSize({ w: Math.max(220, Math.round(r.width)), h: Math.max(88, Math.round(r.height)) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const W = size.w;
  const H = size.h;
  const padL = 42;
  const padR = 10;
  const padT = 8;
  const padB = 20;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = Math.max(40, H - padT - padB);

  const maxY = useMemo(() => {
    let peak = 0;
    for (const p of points) if (p.value > peak) peak = p.value;
    if (unit === '%' && peak <= 100) return Math.max(10, Math.min(100, Math.ceil(peak * 1.25)));
    if (peak <= 0.001) return 1;
    return peak * 1.2;
  }, [points, unit]);

  const geo = useMemo(() => {
    if (points.length === 0) {
      return { line: '', area: '', coords: [] as Array<{ x: number; y: number; pt: { ts: number; value: number } }> };
    }
    const n = points.length;
    const coords = points.map((pt, i) => {
      const x = padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
      const ratio = Math.min(1, Math.max(0, pt.value / maxY));
      const y = padT + plotH - ratio * plotH;
      return { x, y, pt };
    });
    const line = buildMonotoneSmoothPath(coords, padT, padT + plotH);
    const area =
      coords.length >= 2
        ? `${line} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
        : '';
    return { line, area, coords };
  }, [points, maxY, plotW, plotH]);

  const accentVar =
    severity === 'crit'
      ? 'var(--ks-err)'
      : severity === 'warn'
        ? 'var(--ks-warn)'
        : 'var(--ks-chart-1)';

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

  const active = hoverIdx !== null ? geo.coords[Math.min(hoverIdx, geo.coords.length - 1)] : undefined;
  const formatTime = (ts: number) => {
    const d = new Date(ts * 1000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  const yTicks = [0, maxY / 2, maxY];
  const xIndices =
    points.length >= 3
      ? [0, Math.floor((points.length - 1) / 2), points.length - 1]
      : points.length > 0
        ? [0, points.length - 1]
        : [];

  return (
    <div ref={containerRef} className="relative h-full min-h-[96px] w-full select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="block h-full w-full cursor-crosshair overflow-visible"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={`mgrad-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accentVar} stopOpacity="0.24" />
            <stop offset="100%" stopColor={accentVar} stopOpacity="0.0" />
          </linearGradient>
        </defs>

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
                x={padL - 5}
                y={y + 3}
                textAnchor="end"
                className="fill-muted font-mono text-[9px]"
              >
                {val >= 10 ? Math.round(val) : val.toFixed(1)}
              </text>
            </g>
          );
        })}

        {warnThreshold !== undefined && warnThreshold > 0 && warnThreshold < maxY && (
          <line
            x1={padL}
            x2={W - padR}
            y1={padT + plotH - (warnThreshold / maxY) * plotH}
            y2={padT + plotH - (warnThreshold / maxY) * plotH}
            stroke="var(--ks-warn)"
            strokeOpacity="0.45"
            strokeDasharray="4 3"
          />
        )}
        {critThreshold !== undefined && critThreshold > 0 && critThreshold < maxY && (
          <line
            x1={padL}
            x2={W - padR}
            y1={padT + plotH - (critThreshold / maxY) * plotH}
            y2={padT + plotH - (critThreshold / maxY) * plotH}
            stroke="var(--ks-err)"
            strokeOpacity="0.5"
            strokeDasharray="4 3"
          />
        )}

        {geo.area && <path d={geo.area} fill={`url(#mgrad-${uid})`} />}
        {geo.line && (
          <path
            d={geo.line}
            fill="none"
            stroke={accentVar}
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {Array.from(new Set(xIndices)).map((idx) => {
          const pt = points[idx];
          if (!pt) return null;
          const x = padL + (points.length === 1 ? plotW / 2 : (idx / (points.length - 1)) * plotW);
          return (
            <text
              key={idx}
              x={x}
              y={H - 4}
              textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
              className="fill-muted font-mono text-[9px]"
            >
              {formatTime(pt.ts)}
            </text>
          );
        })}

        {active ? (
          <g>
            <line
              x1={active.x}
              x2={active.x}
              y1={padT}
              y2={padT + plotH}
              stroke="var(--ks-border-strong)"
              strokeDasharray="2 2"
            />
            <circle cx={active.x} cy={active.y} r="7" fill={accentVar} opacity="0.2" />
            <circle
              cx={active.x}
              cy={active.y}
              r="3.5"
              fill={accentVar}
              stroke="var(--ks-surface)"
              strokeWidth="1.5"
            />
          </g>
        ) : geo.coords.length > 0 ? (
          <circle
            cx={geo.coords[geo.coords.length - 1].x}
            cy={geo.coords[geo.coords.length - 1].y}
            r="2.5"
            fill={accentVar}
          />
        ) : null}
      </svg>

      {active && (
        <div
          className="pointer-events-none absolute top-1 z-10 rounded-md border border-line bg-elevated/95 px-2 py-1 text-[10.5px] tabular-nums shadow-md backdrop-blur-sm transition-[left] duration-75 ease-out"
          style={{
            left: `${computeTooltipLeftPx({
              anchorX: active.x,
              containerWidth: W,
              tooltipWidth: 118,
              gap: 10,
              minLeft: padL,
              rightMargin: 4,
            })}px`,
          }}
        >
          <div className="font-mono text-[9.5px] text-muted">
            {new Date(active.pt.ts * 1000).toLocaleTimeString('zh-CN', { hour12: false })}
          </div>
          <div className="font-mono font-semibold text-ink">
            {formatMetricValue(active.pt.value, unit)}
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * Main Dynamic Metric Widget Card (Preset & Custom PromQL)
 * ========================================================================== */
interface MetricWidgetCardProps {
  widget: MetricWidgetDefinition;
  clusterId?: string;
  namespace: string;
  selectedNodeName: string;
  nodes: NodeTelemetryItem[];
  timeWindow: TimeRangeMinutes;
  refreshToken: number;
  editMode: boolean;
  onRemove: () => void;
  onEdit?: () => void;
  probeMode: AiProbeMode;
  probeHovered: boolean;
  onProbePick: (targetId: string) => void;
  onRegisterProbeTarget: (id: string, entry: ProbeTargetEntry | null) => void;
  onLocatePod?: (namespace: string, pod: string) => void;
}

export function MetricWidgetCard({
  widget,
  clusterId = 'main',
  namespace,
  selectedNodeName,
  nodes,
  timeWindow,
  refreshToken,
  editMode,
  onRemove,
  onEdit,
  probeMode,
  probeHovered,
  onProbePick,
  onRegisterProbeTarget,
  onLocatePod,
}: MetricWidgetCardProps) {
  const [result, setResult] = useState<PromWidgetResult | null>(null);
  const [localRetry, setLocalRetry] = useState(0);

  const selectedNodeObj = useMemo(
    () =>
      selectedNodeName !== 'ALL'
        ? nodes.find((n) => n.nodeName === selectedNodeName) ?? {
            nodeName: selectedNodeName,
            internalIP: '',
            instance: '',
          }
        : null,
    [nodes, selectedNodeName],
  );

  // SRE bottleneck (木桶原则) summary for node-capacity presets (e.g. Root Disk / Mem Request Ratio)
  const bottleneck = useMemo(() => {
    if (!widget.bottleneckField || nodes.length === 0) return null;
    const field = widget.bottleneckField;
    return computeBottleneckMetric(nodes, selectedNodeName, (n) => n[field], '%');
  }, [nodes, selectedNodeName, widget.bottleneckField]);

  useEffect(() => {
    const controller = new AbortController();
    void runPromWidgetQuery({
      query: widget.promql,
      queryByNode: widget.promqlByNode,
      secondaryQuery: widget.secondaryPromql,
      viz: widget.viz,
      namespace,
      timeWindow,
      scope: widget.scope,
      selectedNode: selectedNodeObj,
      zeroWhenEmpty: widget.zeroWhenEmpty,
      clusterId,
      signal: controller.signal,
    }).then((res) => {
      if (!controller.signal.aborted) {
        setResult(res);
      }
    });
    return () => controller.abort();
  }, [
    widget.promql,
    widget.promqlByNode,
    widget.secondaryPromql,
    widget.viz,
    widget.scope,
    widget.zeroWhenEmpty,
    clusterId,
    namespace,
    selectedNodeObj,
    timeWindow,
    refreshToken,
    localRetry,
  ]);

  const effectiveScalar =
    bottleneck && bottleneck.primaryValue !== null
      ? bottleneck.primaryValue
      : (result?.scalar ?? null);

  const loading = result === null && effectiveScalar === null;

  const severity: ThresholdSeverity = evaluateThreshold(effectiveScalar, widget.threshold);

  const severityBadge =
    severity === 'crit'
      ? { text: '严重', cls: 'bg-err-soft text-err-ink border-err-line' }
      : severity === 'warn'
        ? { text: '警戒', cls: 'bg-warn-soft text-warn-ink border-warn-line' }
        : widget.threshold && !result?.error && effectiveScalar !== null
          ? { text: '正常', cls: 'bg-ok-soft text-ok-ink border-ok-line' }
          : null;

  const valueColorClass =
    severity === 'crit'
      ? 'text-err-ink'
      : severity === 'warn'
        ? 'text-warn-ink'
        : 'text-ink';

  const latestPromptContextRef = useRef({
    widget,
    result,
    effectiveScalar,
    bottleneck,
    severity,
    timeWindow,
    namespace,
    nodes,
    selectedNodeName,
  });

  useEffect(() => {
    latestPromptContextRef.current = {
      widget,
      result,
      effectiveScalar,
      bottleneck,
      severity,
      timeWindow,
      namespace,
      nodes,
      selectedNodeName,
    };
  }, [
    widget,
    result,
    effectiveScalar,
    bottleneck,
    severity,
    timeWindow,
    namespace,
    nodes,
    selectedNodeName,
  ]);

  useEffect(() => {
    onRegisterProbeTarget(widget.id, {
      title: widget.title,
      getPrompt: () => {
        const ctx = latestPromptContextRef.current;
        const currentValueText = ctx.result?.error && ctx.effectiveScalar === null
          ? `查询报错 (${ctx.result.error})`
          : formatMetricValue(ctx.effectiveScalar, ctx.widget.unit);
        const topSummary =
          ctx.result?.topItems && ctx.result.topItems.length > 0
            ? ctx.result.topItems
                .slice(0, 5)
                .map((item) => {
                  const name = item.namespace ? `${item.namespace}/${item.label}` : item.label;
                  const extra =
                    ctx.widget.viz === 'kagent_pods' && item.secondaryValue !== undefined
                      ? ` / CPU ${formatMetricValue(item.secondaryValue, 'm')}`
                      : '';
                  return `${name}: ${formatMetricValue(item.value, ctx.widget.unit)}${extra}`;
                })
            : undefined;
        return {
          prompt: buildWidgetAiPrompt({
            title: ctx.widget.title,
            promql: ctx.result?.resolvedQuery || ctx.widget.promql,
            currentValueText,
            severity: ctx.severity,
            threshold: ctx.widget.threshold,
            unit: ctx.widget.unit,
            timeWindow: ctx.timeWindow,
            namespace: ctx.namespace,
            scope: ctx.widget.scope,
            topSummary,
            nodes: ctx.nodes,
            selectedNodeName: ctx.selectedNodeName,
            bottleneckHint: ctx.bottleneck?.subtitle ?? null,
          }),
        };
      },
    });
    return () => onRegisterProbeTarget(widget.id, null);
  }, [onRegisterProbeTarget, widget.id, widget.title]);

  const scopeLabel =
    selectedNodeName !== 'ALL'
      ? widget.scope === 'cluster'
        ? selectedNodeName
        : `${namespace === 'ALL' ? '全部 NS' : namespace} · ${selectedNodeName}`
      : widget.scope === 'cluster'
        ? nodes.length >= 2 && bottleneck?.isMultiNodeAggregate
          ? `最高水位 (${nodes.length} 节点)`
          : '集群全局'
        : namespace === 'ALL'
          ? '全部 NS'
          : namespace;

  const thresholdTooltip = useMemo(() => {
    const parts: string[] = [];
    if (widget.description) parts.push(widget.description);
    if (bottleneck?.subtitle) parts.push(bottleneck.subtitle);
    if (scopeLabel) parts.push(`范围: ${scopeLabel}`);
    if (widget.threshold && (widget.threshold.warn !== undefined || widget.threshold.crit !== undefined)) {
      const th = [
        widget.threshold.warn !== undefined ? `黄≥${widget.threshold.warn}${widget.unit}` : null,
        widget.threshold.crit !== undefined ? `红≥${widget.threshold.crit}${widget.unit}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      if (th) parts.push(`阈值: ${th}`);
    }
    return parts.join(' | ') || widget.title;
  }, [bottleneck, scopeLabel, widget.description, widget.threshold, widget.title, widget.unit]);

  const statDisplayParts = useMemo(() => {
    const formatted = formatMetricValue(effectiveScalar, widget.unit);
    if (formatted === '--') return { number: '--', suffix: '' };
    const spaceIdx = formatted.indexOf(' ');
    if (spaceIdx > 0) {
      return {
        number: formatted.slice(0, spaceIdx),
        suffix: formatted.slice(spaceIdx + 1),
      };
    }
    if (formatted.endsWith('%')) {
      return {
        number: formatted.slice(0, -1),
        suffix: '%',
      };
    }
    return { number: formatted, suffix: '' };
  }, [effectiveScalar, widget.unit]);

  const statContextHint = useMemo(() => {
    if (bottleneck?.bottleneckNodeName && nodes.length >= 2 && selectedNodeName === 'ALL') {
      return `峰值 ${bottleneck.bottleneckNodeName}`;
    }
    if (selectedNodeName !== 'ALL') return selectedNodeName;
    if (widget.scope === 'namespace' && namespace !== 'ALL') return namespace;
    if (widget.promql.includes('$range')) return formatWindowLabel(timeWindow);
    return null;
  }, [bottleneck, namespace, nodes.length, selectedNodeName, timeWindow, widget.promql, widget.scope]);

  return (
    <WidgetErrorBoundary title={widget.title}>
      <DashboardCardFrame
        title={widget.title}
        editMode={editMode}
        onRemove={onRemove}
        onEdit={widget.category === 'custom' ? onEdit : undefined}
        probeTargetId={widget.id}
        probeMode={probeMode}
        probeHovered={probeHovered}
        onProbePick={onProbePick}
        severity={severity}
      >
        {widget.viz === 'stat' ? (
          <div
            data-widget-viz="stat"
            data-widget-id={widget.id}
            title={thresholdTooltip}
            className="relative flex h-full flex-col justify-between px-4 py-3"
          >
            {/* Subtle left severity accent bar only when warning/critical */}
            {severity !== 'ok' && (
              <span
                aria-hidden="true"
                className={`absolute inset-y-2.5 left-0 w-[3px] rounded-r-full ${
                  severity === 'crit' ? 'bg-err' : 'bg-warn'
                }`}
              />
            )}

            {/* Row 1: Muted label + restrained status badge */}
            <div className="flex items-center justify-between gap-2">
              <h3 className="truncate text-[13px] font-medium text-muted" title={widget.title}>
                {widget.title}
              </h3>
              {severityBadge && (
                <span
                  className={`shrink-0 rounded-md border px-2 py-px text-[12px] font-medium ${severityBadge.cls}`}
                >
                  {severityBadge.text}
                </span>
              )}
            </div>

            {/* Row 2: Bold tabular primary KPI value + concise scope/window tag */}
            {loading && !result ? (
              <div className="flex items-center gap-1.5 text-[12px] text-muted">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-chart-1" />
                <span>查询中...</span>
              </div>
            ) : result?.error ? (
              <div className="flex items-center justify-between gap-2">
                <span
                  className="inline-flex min-w-0 items-center gap-1 truncate text-[12px] font-medium text-warn-ink"
                  title={result.error}
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">查询异常</span>
                </span>
                <button
                  type="button"
                  onClick={() => setLocalRetry((n) => n + 1)}
                  className="ks-tap shrink-0 rounded border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-2 hover:text-ink"
                >
                  重试
                </button>
              </div>
            ) : (
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-1.5 tabular-nums">
                  <span
                    className={`text-[24px] font-semibold tracking-tight leading-none ${valueColorClass}`}
                  >
                    {statDisplayParts.number}
                  </span>
                  {statDisplayParts.suffix && (
                    <span className="text-[13px] font-medium text-muted">
                      {statDisplayParts.suffix}
                    </span>
                  )}
                </div>
                {statContextHint && (
                  <span
                    className="max-w-[120px] truncate rounded bg-chip px-1.5 py-0.5 text-[12px] tabular-nums text-muted"
                    title={statContextHint}
                  >
                    {statContextHint}
                  </span>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col justify-between p-4">
            {/* Card Header */}
            <div className="mb-2 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-[13.5px] font-semibold text-ink" title={widget.title}>
                    {widget.title}
                  </h3>
                  {severityBadge && (
                    <span
                      className={`shrink-0 rounded border px-1.5 py-px text-[12px] font-medium ${severityBadge.cls}`}
                    >
                      {severityBadge.text}
                    </span>
                  )}
                </div>
                {widget.description && (
                  <p className="mt-0.5 truncate text-[12px] text-muted">{widget.description}</p>
                )}
              </div>
              <span className="shrink-0 rounded bg-chip px-2 py-0.5 text-[12px] text-muted">
                {scopeLabel}
              </span>
            </div>

            {/* Body: Error / Loading / Visualization */}
            {loading && !result ? (
              <div className="flex flex-1 items-center justify-center text-[12px] text-muted">
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin text-chart-1" />
                <span>查询指标中...</span>
              </div>
            ) : result?.error ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-warn-line/50 bg-well/70 px-3 py-2 text-center">
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-warn-ink">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>指标查询异常</span>
                </div>
                <p className="line-clamp-2 max-w-full text-[12px] text-muted">{result.error}</p>
                <button
                  type="button"
                  onClick={() => setLocalRetry((n) => n + 1)}
                  className="ks-tap mt-0.5 inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-2 hover:text-ink"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>重试</span>
                </button>
              </div>
            ) : widget.viz === 'timeseries' ? (
            result && result.series.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="mb-1 flex items-center justify-between text-[11px] tabular-nums">
                  <span className="text-muted">最新值</span>
                  <span className={`font-mono font-semibold ${valueColorClass}`}>
                    {formatMetricValue(result.scalar, widget.unit)}
                  </span>
                </div>
                <div className="min-h-0 flex-1">
                  <MetricTimeSeriesCanvas
                    points={result.series}
                    unit={widget.unit}
                    severity={severity}
                    warnThreshold={widget.threshold?.warn}
                    critThreshold={widget.threshold?.crit}
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg bg-well/60 text-[11.5px] text-muted">
                当前时间范围 ({formatWindowLabel(timeWindow)}) 暂无时序样本
              </div>
            )
          ) : widget.viz === 'kagent_pods' ? (
            result && result.topItems.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="mb-1.5 flex items-center justify-between text-[11px] tabular-nums">
                  <span className="text-muted">kagent 内存合计 ({result.topItems.length} Pod)</span>
                  <span className={`font-mono font-semibold ${valueColorClass}`}>
                    {formatMetricValue(result.scalar, 'MiB')}
                  </span>
                </div>
                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                  {(() => {
                    const maxMem = Math.max(...result.topItems.map((x) => x.value), 1);
                    return result.topItems.map((item) => {
                      const pct = Math.max(5, Math.min(100, (item.value / maxMem) * 100));
                      return (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => onLocatePod?.('kagent', item.label)}
                          title={`点击查看 kagent/${item.label} 详情`}
                          className="ks-tap group block w-full rounded-md px-1.5 py-1 text-left transition-colors hover:bg-chip"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-mono text-ink-2 group-hover:text-ink">
                              {item.label}
                            </span>
                            <span className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                              <span className="font-semibold text-ink">
                                {formatMetricValue(item.value, 'MiB')}
                              </span>
                              <span className="text-[10px] text-muted">
                                {formatMetricValue(item.secondaryValue ?? 0, 'm')}
                              </span>
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)]">
                            <div
                              className="h-full rounded-full bg-chart-2/85 transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </button>
                      );
                    });
                  })()}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-lg bg-well/60 text-[11.5px] text-muted">
                暂无 kagent 组件资源指标
              </div>
            )
          ) : result && result.topItems.length > 0 ? (
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
              {(() => {
                const maxVal =
                  widget.unit === '%'
                    ? 100
                    : Math.max(...result.topItems.map((x) => x.value), 1);
                return result.topItems.map((item, idx) => {
                  const rowSev = evaluateThreshold(item.value, widget.threshold);
                  const pct =
                    item.value > 0 ? Math.max(3, Math.min(100, (item.value / maxVal) * 100)) : 0;
                  const barColor =
                    rowSev === 'crit'
                      ? 'bg-err'
                      : rowSev === 'warn'
                        ? 'bg-warn'
                        : 'bg-chart-1/85';
                  const textColor =
                    rowSev === 'crit'
                      ? 'text-err-ink'
                      : rowSev === 'warn'
                        ? 'text-warn-ink'
                        : 'text-ink';
                  const canLocate = Boolean(onLocatePod && item.namespace && item.pod);
                  return (
                    <button
                      key={`${item.namespace || ''}-${item.label}-${idx}`}
                      type="button"
                      disabled={!canLocate}
                      onClick={() => {
                        if (item.namespace && item.pod) onLocatePod?.(item.namespace, item.pod);
                      }}
                      title={
                        canLocate
                          ? `点击查看 ${item.namespace}/${item.pod} 详情`
                          : `${item.label}: ${formatMetricValue(item.value, widget.unit)}`
                      }
                      className="ks-tap group block w-full rounded-md px-1.5 py-1 text-left transition-colors hover:bg-chip disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {item.namespace && (
                            <span className="shrink-0 rounded bg-chip px-1 py-px font-mono text-[9.5px] text-muted">
                              {item.namespace}
                            </span>
                          )}
                          <span className="truncate font-mono text-ink-2 group-hover:text-ink">
                            {item.label}
                          </span>
                        </div>
                        <span className={`shrink-0 font-mono font-semibold tabular-nums ${textColor}`}>
                          {formatMetricValue(item.value, widget.unit)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-lg bg-well/60 text-[12px] text-muted">
              当前筛选条件下暂无匹配指标数据
            </div>
          )}
          </div>
        )}
      </DashboardCardFrame>
    </WidgetErrorBoundary>
  );
}
