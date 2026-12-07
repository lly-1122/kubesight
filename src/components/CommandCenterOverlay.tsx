// KubeSight 监控指挥中心全屏大屏视图（综合健康度仪表盘 + 实时告警流 + 24h 趋势 + 渠道统计）

import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Maximize2,
  Minimize2,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { SYSTEM_NOISE_ALERTS } from '@/config/brand';
import {
  CHANNEL_TYPE_META,
  formatAlertDuration,
  type DeliveryLogItem,
  type DeliveryStats24h,
  type EnrichedAmAlert,
} from '@/lib/alertsApi';
import type { ClusterInfo } from '@/lib/clusterRegistry';
import { computeClusterHealthScore } from '@/lib/healthScore';
import { useAnimatedNumber } from '@/lib/useAnimatedNumber';
import type { ClusterTelemetry, TelemetryRangeSeries } from '@/types/kagent';
import { ExplorerChart } from './ExplorerChart';

interface CommandCenterOverlayProps {
  open: boolean;
  onClose: () => void;
  activeCluster: string;
  clusters: ClusterInfo[];
  onChangeCluster: (clusterId: string) => void;
  telemetry: ClusterTelemetry;
  rangeSeries: TelemetryRangeSeries;
  alerts: EnrichedAmAlert[];
  silencesActiveCount: number;
  deliveryLogs: DeliveryLogItem[];
  deliveryStats24h: DeliveryStats24h;
  refreshing: boolean;
  onRefresh: () => void;
  onInspectAlert: (alert: EnrichedAmAlert) => void;
}

function CommandCenterContent({
  onClose,
  activeCluster,
  clusters,
  onChangeCluster,
  telemetry,
  rangeSeries,
  alerts,
  silencesActiveCount,
  deliveryLogs,
  deliveryStats24h,
  refreshing,
  onRefresh,
  onInspectAlert,
}: Omit<CommandCenterOverlayProps, 'open'>) {
  const [clock, setClock] = useState(() => new Date());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [streamPaused, setStreamPaused] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, [onClose]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  // Filter out built-in Watchdog / system noise
  const realAlerts = useMemo(
    () => alerts.filter((a) => !SYSTEM_NOISE_ALERTS.has(a.alertname)),
    [alerts],
  );
  const activeAlerts = useMemo(
    () => realAlerts.filter((a) => a.state === 'active'),
    [realAlerts],
  );
  const criticalCount = useMemo(
    () => activeAlerts.filter((a) => a.severity === 'critical').length,
    [activeAlerts],
  );
  const warningCount = useMemo(
    () => activeAlerts.filter((a) => a.severity === 'warning').length,
    [activeAlerts],
  );
  const infoCount = useMemo(
    () => activeAlerts.filter((a) => a.severity === 'info').length,
    [activeAlerts],
  );
  const unclaimedCount = useMemo(
    () => activeAlerts.filter((a) => !a.claimedBy).length,
    [activeAlerts],
  );
  const silencedAlertsCount = useMemo(
    () => realAlerts.filter((a) => a.state === 'suppressed').length,
    [realAlerts],
  );

  const health = useMemo(
    () =>
      computeClusterHealthScore({
        telemetry,
        activeCriticalCount: criticalCount,
        activeWarningCount: warningCount,
        deliveryFailCount24h: deliveryStats24h.fail,
      }),
    [telemetry, criticalCount, warningCount, deliveryStats24h.fail],
  );

  const animScore = useAnimatedNumber(health.score, 600) ?? health.score;

  // Big arc gauge math
  const r = 82;
  const cx = 110;
  const cy = 104;
  const circumference = 2 * Math.PI * r;
  const arcSpan = (250 / 360) * circumference;
  const filledArc = (Math.max(0, Math.min(100, animScore)) / 100) * arcSpan;
  const gaugeStroke =
    health.tone === 'ok'
      ? 'var(--ks-ok)'
      : health.tone === 'info'
        ? 'var(--ks-info)'
        : health.tone === 'warn'
          ? 'var(--ks-warn)'
          : 'var(--ks-err)';

  // Severity donut math
  const sevSegments = useMemo(() => {
    const items = [
      { key: 'critical', label: '严重', count: criticalCount, color: 'var(--ks-err)' },
      { key: 'warning', label: '警告', count: warningCount, color: 'var(--ks-warn)' },
      { key: 'info', label: '提示', count: infoCount, color: 'var(--ks-info)' },
      { key: 'silenced', label: '已静默', count: silencedAlertsCount, color: 'var(--ks-muted)' },
    ];
    const total = items.reduce((acc, it) => acc + it.count, 0);
    return { items, total };
  }, [criticalCount, warningCount, infoCount, silencedAlertsCount]);

  // Cluster / Namespace breakdown
  const nsDistribution = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of activeAlerts) {
      const k = `${a.cluster} / ${a.namespace || 'cluster'}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (entries.length > 0) {
      return { mode: 'alerts' as const, items: entries };
    }
    const nsPods = telemetry.namespacePods.slice(0, 6).map((n) => [n.namespace, n.count] as [string, number]);
    return { mode: 'pods' as const, items: nsPods };
  }, [activeAlerts, telemetry.namespacePods]);

  // 24h / Window Telemetry trend series for center-bottom panel
  const trendSeries = useMemo(() => {
    const out = [];
    if (rangeSeries.cpuSeries.length > 0) {
      out.push({
        id: 'cpu',
        label: 'CPU 使用率 (%)',
        labels: {},
        points: rangeSeries.cpuSeries,
        latest: rangeSeries.cpuSeries[rangeSeries.cpuSeries.length - 1]?.value ?? null,
      });
    }
    if (rangeSeries.memSeries.length > 0) {
      out.push({
        id: 'mem',
        label: '内存使用率 (%)',
        labels: {},
        points: rangeSeries.memSeries,
        latest: rangeSeries.memSeries[rangeSeries.memSeries.length - 1]?.value ?? null,
      });
    }
    return out;
  }, [rangeSeries]);

  // 24h Channel delivery ranking
  const clockSec = Math.floor(clock.getTime() / 1000);
  const channelSummary = useMemo(() => {
    const map = new Map<string, { name: string; type: string; ok: number; fail: number }>();
    const cutoff = clockSec - 86400;
    for (const log of deliveryLogs) {
      if (log.timestamp < cutoff) continue;
      const key = log.channelId || log.channelName || log.channelType;
      const prev = map.get(key) || {
        name: log.channelName || CHANNEL_TYPE_META[log.channelType]?.shortLabel || log.channelType,
        type: CHANNEL_TYPE_META[log.channelType]?.shortLabel || log.channelType,
        ok: 0,
        fail: 0,
      };
      if (log.ok) prev.ok += 1;
      else prev.fail += 1;
      map.set(key, prev);
    }
    return [...map.values()].sort((a, b) => b.ok + b.fail - (a.ok + a.fail)).slice(0, 5);
  }, [deliveryLogs, clockSec]);

  const statusToneCls =
    health.tone === 'ok'
      ? 'border-ok-line bg-ok-soft text-ok-ink'
      : health.tone === 'info'
        ? 'border-info-line bg-info-soft text-info-ink'
        : health.tone === 'warn'
          ? 'border-warn-line bg-warn-soft text-warn-ink'
          : 'border-err-line bg-err-soft text-err-ink';

  const donutR = 50;
  const donutC = 2 * Math.PI * donutR;

  return (
    <div
      data-theme="dark"
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-canvas text-ink"
    >
      {/* Top Command Header */}
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-nav px-5 py-3 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface">
            <Radio className="h-4 w-4 text-info" />
          </div>
          <div>
            <div className="text-base font-semibold tracking-tight text-ink">
              KubeSight 监控指挥中心
            </div>
            <div className="text-xs text-muted">
              多集群实时态势 · 告警健康度评分 · 通知投递闭环
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {clusters.length > 1 && (
            <select
              value={activeCluster}
              onChange={(e) => onChangeCluster(e.target.value)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink focus:outline-none"
            >
              {clusters.map((c) => (
                <option key={c.id} value={c.id}>
                  集群：{c.label}
                </option>
              ))}
            </select>
          )}

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${statusToneCls}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {health.statusLabel}
          </span>

          <div className="hidden text-right sm:block">
            <div className="text-sm font-semibold tabular-nums text-ink">
              {clock.toLocaleTimeString('zh-CN', { hour12: false })}
            </div>
            <div className="text-xs tabular-nums text-muted">
              {clock.toLocaleDateString('zh-CN', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                weekday: 'short',
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            title="立即刷新"
            className="ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:text-ink"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? '退出浏览器全屏' : '浏览器全屏'}
            className="ks-tap inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:text-ink"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="退出指挥中心 (ESC)"
            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink-2 hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
            退出
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col gap-4 p-4 sm:p-5">
        {/* Top 6 KPI Strip */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {[
            {
              label: '活跃告警',
              value: activeAlerts.length,
              unit: '条',
              icon: Bell,
              tone: activeAlerts.length > 0 ? 'text-err-ink bg-err-soft border-err-line' : 'text-ok-ink bg-ok-soft border-ok-line',
            },
            {
              label: '严重告警',
              value: criticalCount,
              unit: '条',
              icon: ShieldAlert,
              tone: criticalCount > 0 ? 'text-err-ink bg-err-soft border-err-line' : 'text-muted bg-chip border-line-subtle',
            },
            {
              label: '待认领',
              value: unclaimedCount,
              unit: '条',
              icon: AlertTriangle,
              tone: unclaimedCount > 0 ? 'text-warn-ink bg-warn-soft border-warn-line' : 'text-muted bg-chip border-line-subtle',
            },
            {
              label: '已静默屏蔽',
              value: silencesActiveCount,
              unit: '条',
              icon: ShieldOff,
              tone: 'text-info-ink bg-info-soft border-info-line',
            },
            {
              label: '24h 投递成功',
              value: deliveryStats24h.ok,
              unit: '次',
              icon: CheckCircle2,
              tone: 'text-ok-ink bg-ok-soft border-ok-line',
            },
            {
              label: '24h 投递失败',
              value: deliveryStats24h.fail,
              unit: '次',
              icon: Send,
              tone: deliveryStats24h.fail > 0 ? 'text-err-ink bg-err-soft border-err-line' : 'text-muted bg-chip border-line-subtle',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="flex items-center gap-3 rounded-xl border border-line-subtle bg-surface px-4 py-3"
              >
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${item.tone}`}>
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs text-muted">{item.label}</div>
                  <div className="mt-0.5 flex items-baseline gap-1">
                    <span className="text-xl font-semibold tabular-nums text-ink">{item.value}</span>
                    <span className="text-xs text-muted">{item.unit}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Middle 3-Column Hero Section */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Severity Donut */}
          <div className="flex flex-col justify-between rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">告警级别分布</h3>
              <Activity className="h-4 w-4 text-muted" />
            </div>

            <div className="my-4 flex items-center justify-around gap-4">
              <div className="relative h-40 w-40 shrink-0">
                <svg viewBox="0 0 128 128" className="h-full w-full -rotate-90">
                  <circle
                    cx="64"
                    cy="64"
                    r={donutR}
                    fill="none"
                    stroke="var(--ks-track)"
                    strokeWidth="12"
                  />
                  {sevSegments.total > 0 &&
                    (() => {
                      let offset = 0;
                      return sevSegments.items.map((seg) => {
                        if (seg.count <= 0) return null;
                        const len = (seg.count / sevSegments.total) * donutC;
                        const el = (
                          <circle
                            key={seg.key}
                            cx="64"
                            cy="64"
                            r={donutR}
                            fill="none"
                            stroke={seg.color}
                            strokeWidth="12"
                            strokeDasharray={`${len} ${donutC}`}
                            strokeDashoffset={-offset}
                          />
                        );
                        offset += len;
                        return el;
                      });
                    })()}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <div className="text-3xl font-semibold tabular-nums text-ink">
                    {activeAlerts.length}
                  </div>
                  <div className="text-xs text-muted">活跃告警</div>
                </div>
              </div>

              <div className="space-y-2.5 text-[13px]">
                {sevSegments.items.map((seg) => (
                  <div key={seg.key} className="flex items-center justify-between gap-6">
                    <span className="flex items-center gap-2 text-ink-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: seg.color }}
                      />
                      {seg.label}
                    </span>
                    <span className="font-semibold tabular-nums text-ink">{seg.count}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-line-subtle bg-well px-3 py-2 text-xs text-muted">
              当前视角：<span className="font-medium text-ink">{activeCluster}</span> · 已自动屏蔽系统噪声告警（Watchdog 等）
            </div>
          </div>

          {/* Center: Composite Health Score Arc Gauge */}
          <div className="flex flex-col justify-between rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4">
            <div className="relative flex flex-1 flex-col items-center justify-center py-2">
              {/* Four corner satellite chips */}
              <div className="mb-2 flex w-full items-center justify-between px-1">
                <div className="rounded-xl border border-line-subtle bg-well px-3 py-1.5 text-center">
                  <div className="text-sm font-semibold tabular-nums text-ink">{activeAlerts.length}</div>
                  <div className="text-xs text-muted">未恢复</div>
                </div>
                <div className="rounded-xl border border-line-subtle bg-well px-3 py-1.5 text-center">
                  <div className="text-sm font-semibold tabular-nums text-ink">{unclaimedCount}</div>
                  <div className="text-xs text-muted">待认领</div>
                </div>
              </div>

              <div className="relative h-48 w-56">
                <svg viewBox="0 0 220 200" className="h-full w-full">
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill="none"
                    stroke="var(--ks-track)"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray={`${arcSpan} ${circumference}`}
                    transform={`rotate(145 ${cx} ${cy})`}
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill="none"
                    stroke={gaugeStroke}
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray={`${filledArc} ${circumference}`}
                    transform={`rotate(145 ${cx} ${cy})`}
                    style={{ transition: 'stroke-dasharray 300ms ease, stroke 260ms ease' }}
                  />
                  <text x={cx} y={cy - 18} textAnchor="middle" className="fill-muted text-[11px]">
                    综合健康度
                  </text>
                  <text
                    x={cx}
                    y={cy + 20}
                    textAnchor="middle"
                    className="fill-ink text-[42px] font-semibold tabular-nums"
                  >
                    {Math.round(animScore)}
                  </text>
                  <text
                    x={cx}
                    y={cy + 42}
                    textAnchor="middle"
                    fill={gaugeStroke}
                    className="text-[12px] font-medium"
                  >
                    {health.statusLabel}
                  </text>
                </svg>
              </div>

              {health.deductions.length > 0 && (
                <div className="mt-1 flex flex-wrap justify-center gap-1.5">
                  {health.deductions.slice(0, 3).map((d) => (
                    <span
                      key={d.reason}
                      className="rounded-full border border-line-subtle bg-well px-2.5 py-0.5 text-xs text-muted"
                    >
                      {d.reason} (-{d.points})
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Bottom 4 Telemetry Cells */}
            <div className="mt-3 grid grid-cols-4 gap-2">
              {[
                {
                  label: '在线节点',
                  val:
                    telemetry.nodesReady !== null && telemetry.nodesTotal !== null
                      ? `${telemetry.nodesReady}/${telemetry.nodesTotal}`
                      : '--',
                },
                {
                  label: '运行 Pod',
                  val: telemetry.podsRunning !== null ? String(telemetry.podsRunning) : '--',
                },
                {
                  label: '通知成功',
                  val: String(deliveryStats24h.ok),
                },
                {
                  label: '接入集群',
                  val: `${clusters.length}/${clusters.length}`,
                },
              ].map((cell) => (
                <div
                  key={cell.label}
                  className="rounded-xl border border-line-subtle bg-well px-2 py-2 text-center"
                >
                  <div className="text-xs text-muted">{cell.label}</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-ink">{cell.val}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Live Alert Stream */}
          <div
            className="flex flex-col rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4"
            onMouseEnter={() => setStreamPaused(true)}
            onMouseLeave={() => setStreamPaused(false)}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">实时告警流</h3>
              <span className="text-xs text-muted">
                {streamPaused ? '已暂停悬停查看' : '实时同步 · 点击处置'}
              </span>
            </div>

            {activeAlerts.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-subtle bg-well/50 py-10 text-center">
                <CheckCircle2 className="h-7 w-7 text-ok" />
                <div className="text-sm font-medium text-ink">当前无活跃业务告警</div>
                <div className="text-xs text-muted">集群监控指标与节点状态平稳运行中</div>
              </div>
            ) : (
              <div className="max-h-[300px] flex-1 space-y-2 overflow-y-auto pr-1">
                {activeAlerts.slice(0, 12).map((al) => (
                  <button
                    key={al.fingerprint || `${al.alertname}-${al.pod}`}
                    type="button"
                    onClick={() => onInspectAlert(al)}
                    className="ks-tap flex w-full items-center justify-between gap-2.5 rounded-xl border border-line-subtle bg-well px-3 py-2.5 text-left transition-colors hover:border-line-strong"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            al.severity === 'critical'
                              ? 'bg-err'
                              : al.severity === 'warning'
                                ? 'bg-warn'
                                : 'bg-info'
                          }`}
                        />
                        <span className="truncate text-[13px] font-medium text-ink">
                          {al.alertname}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-xs text-muted">
                        {al.cluster} / {al.namespace || 'cluster'}
                        {al.pod ? ` · ${al.pod}` : ''} · 持续 {formatAlertDuration(al.startsAt)}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-medium ${
                        al.severity === 'critical'
                          ? 'border-err-line bg-err-soft text-err-ink'
                          : 'border-warn-line bg-warn-soft text-warn-ink'
                      }`}
                    >
                      {al.claimedBy ? `已认领` : '告警中'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Bottom 3-Column Telemetry & Delivery Row */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Bottom Left: Distribution Bars */}
          <div className="rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">
                {nsDistribution.mode === 'alerts' ? '集群与命名空间 · 正在告警' : '命名空间 Pod 负载分布'}
              </h3>
              <span className="text-xs text-muted">Top 6</span>
            </div>
            {nsDistribution.items.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted">暂无分布数据</div>
            ) : (
              <div className="space-y-3">
                {(() => {
                  const maxVal = Math.max(1, ...nsDistribution.items.map(([, v]) => v));
                  return nsDistribution.items.map(([label, val]) => (
                    <div key={label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="truncate text-ink-2">{label}</span>
                        <span className="font-semibold tabular-nums text-ink">{val}</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-well">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${Math.max(6, (val / maxVal) * 100)}%`,
                            backgroundColor:
                              nsDistribution.mode === 'alerts'
                                ? 'var(--ks-warn)'
                                : 'var(--ks-chart-1)',
                          }}
                        />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            )}
          </div>

          {/* Bottom Center: Resource Trend */}
          <div className="rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">集群核心水位趋势</h3>
              <span className="text-xs text-muted">CPU / 内存</span>
            </div>
            <ExplorerChart
              series={trendSeries}
              chartType="area"
              height={176}
              emptyText="等待 Prometheus 区间指标..."
            />
          </div>

          {/* Bottom Right: 24h Notification Channels */}
          <div className="rounded-2xl border border-line-subtle bg-surface p-4 lg:col-span-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">通知路径投递 · 24 小时</h3>
              <span className="text-xs tabular-nums text-muted">
                共 {deliveryStats24h.total} 次
              </span>
            </div>
            {channelSummary.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-subtle bg-well/50 py-10 text-center">
                <Send className="h-5 w-5 text-muted" />
                <div className="mt-2 text-xs text-muted">近 24 小时暂无多渠道投递记录</div>
                <div className="mt-1 text-xs text-muted">可在「告警中心 → 通知渠道」配置并测试发送</div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {channelSummary.map((ch) => (
                  <div
                    key={ch.name}
                    className="flex items-center justify-between rounded-xl border border-line-subtle bg-well px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-ink">{ch.name}</div>
                      <div className="text-xs text-muted">{ch.type}</div>
                    </div>
                    <div className="flex items-center gap-2 text-xs tabular-nums">
                      <span className="rounded-md bg-ok-soft px-2 py-0.5 font-medium text-ok-ink">
                        成功 {ch.ok}
                      </span>
                      {ch.fail > 0 && (
                        <span className="rounded-md bg-err-soft px-2 py-0.5 font-medium text-err-ink">
                          失败 {ch.fail}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CommandCenterOverlay(props: CommandCenterOverlayProps) {
  if (!props.open) return null;
  return <CommandCenterContent {...props} />;
}
