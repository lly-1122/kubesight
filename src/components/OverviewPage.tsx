import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  Bell,
  Bot,
  Boxes,
  CheckCircle2,
  Flame,
  FlaskConical,
  Gauge,
  Layers,
  MessageSquarePlus,
  RefreshCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  BRAND,
  QUICK_DIAGNOSTICS,
  SYSTEM_NOISE_ALERTS,
  getAgentProfile,
} from '@/config/brand';
import { extractAgentRef, formatRelativeTime } from '@/lib/taskParser';
import { useAnimatedNumber } from '@/lib/useAnimatedNumber';
import type {
  AgentResponse,
  ClusterTelemetry,
  PromAlert,
  Session,
  TelemetryRangeSeries,
  TimeRangeMinutes,
} from '@/types/kagent';
import {
  InteractiveTrendChart,
  PodDonutChart,
  PodHotspotBars,
  RadialGauge,
} from './DashboardCharts';

interface OverviewPageProps {
  agents: AgentResponse[];
  sessions: Session[];
  telemetry: ClusterTelemetry;
  rangeSeries: TelemetryRangeSeries;
  timeWindow: TimeRangeMinutes;
  refreshing: boolean;
  onRefresh: () => void;
  onChangeTimeWindow: (win: TimeRangeMinutes) => void;
  pendingSessionIds: Set<string>;
  getSessionTitle: (session: Session) => string;
  onOpenAgentChat: (agent: AgentResponse) => void;
  onQuickDiagnose: (agentName: string, prompt: string, title?: string) => void;
  onOpenSession: (session: Session) => void;
  onGoToApprovals: () => void;
  onOpenHeadlamp: (path?: string) => void;
  onOpenFaultDrill: () => void;
}

function formatSyncAge(fetchedAt: number, nowMs: number): string {
  if (!fetchedAt) return '同步中...';
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec <= 3) return '刚刚同步';
  if (diffSec < 60) return `${diffSec}s 前同步`;
  return `${Math.floor(diffSec / 60)}m 前同步`;
}

function formatRateFromKB(kbPerSec: number): string {
  if (kbPerSec >= 1024) return `${(kbPerSec / 1024).toFixed(2)} MB/s`;
  if (kbPerSec >= 10) return `${kbPerSec.toFixed(1)} KB/s`;
  return `${kbPerSec.toFixed(2)} KB/s`;
}

function formatBytesRate(bytesPerSec: number | null): string {
  if (bytesPerSec === null) return '--';
  return formatRateFromKB(bytesPerSec / 1024);
}

function formatMillicores(cores: number): string {
  const m = cores * 1000;
  return m >= 100 ? `${Math.round(m)}m` : `${m.toFixed(1)}m`;
}

function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${Math.round(mib)} MiB`;
}

export function OverviewPage({
  agents,
  sessions,
  telemetry,
  rangeSeries,
  timeWindow,
  refreshing,
  onRefresh,
  onChangeTimeWindow,
  pendingSessionIds,
  getSessionTitle,
  onOpenAgentChat,
  onQuickDiagnose,
  onOpenSession,
  onGoToApprovals,
  onOpenHeadlamp,
  onOpenFaultDrill,
}: OverviewPageProps) {
  const [showSystemNoise, setShowSystemNoise] = useState(false);
  const [feedTab, setFeedTab] = useState<'alerts' | 'history'>('alerts');
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Tick every 4s so "刚刚同步 / 12s 前同步" feels alive without heavy re-renders
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 4000);
    return () => window.clearInterval(id);
  }, []);

  const animNetRx = useAnimatedNumber(telemetry.netRxBytesPerSec, 480);
  const animNetTx = useAnimatedNumber(telemetry.netTxBytesPerSec, 480);

  const activeAlerts = telemetry.promAlerts.filter(
    (a) => a.state === 'firing' || a.state === 'pending',
  );
  const businessAlerts = activeAlerts.filter(
    (a) => !SYSTEM_NOISE_ALERTS.has(a.labels?.alertname || ''),
  );
  const businessFiringCount = businessAlerts.filter((a) => a.state === 'firing').length;
  const hiddenNoiseCount = activeAlerts.length - businessAlerts.length;
  const visiblePromAlerts = showSystemNoise ? activeAlerts : businessAlerts;

  const recentAlertSessions = sessions
    .filter(
      (s) =>
        s.source !== 'agent' &&
        (s.name.includes('Prometheus') ||
          s.name.includes('告警') ||
          getSessionTitle(s).startsWith('告警')),
    )
    .slice(0, 5);

  const handleDiagnosePromAlert = (alert: PromAlert) => {
    const labels = alert.labels || {};
    const ann = alert.annotations || {};
    const alertName = labels.alertname || '未知告警';
    const scope =
      labels.namespace && labels.pod
        ? `${labels.namespace}/${labels.pod}`
        : labels.namespace && labels.namespace !== 'cluster'
          ? labels.namespace
          : '';
    const title = scope ? `告警 · ${alertName} (${scope})` : `告警 · ${alertName}`;
    const prompt = [
      '请分析以下 Prometheus 实时告警，结合集群当前状态做只读取证与根因定位；如需变更请发起人工审批：',
      `- 告警名称: ${alertName}`,
      `- 状态: ${alert.state || 'firing'}`,
      `- 级别: ${labels.severity || 'unknown'}`,
      `- 命名空间: ${labels.namespace || 'cluster'}`,
      labels.pod ? `- Pod: ${labels.pod}` : null,
      labels.job ? `- Job: ${labels.job}` : null,
      ann.summary ? `- 摘要: ${ann.summary}` : null,
      ann.description ? `- 详情: ${ann.description}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    onQuickDiagnose('auto-ops-agent', prompt, title);
  };

  const handleInspectPod = (namespace: string, pod: string) => {
    const prompt = `请排查命名空间 ${namespace} 下 Pod ${pod} 的资源使用情况、容器状态、近期事件与日志摘要，评估是否存在性能瓶颈或异常风险。`;
    onQuickDiagnose('my-first-k8s-agent', prompt, `排查 · ${namespace}/${pod}`);
  };

  const isLoadingTelemetry = telemetry.fetchedAt === 0;
  const nodesKnown = telemetry.nodesReady !== null && telemetry.nodesTotal !== null;
  const nodesHealthy =
    nodesKnown && telemetry.nodesTotal! > 0 && telemetry.nodesReady === telemetry.nodesTotal;
  const pendingCount = pendingSessionIds.size;

  const maxNsCount =
    telemetry.namespacePods.length > 0
      ? Math.max(...telemetry.namespacePods.map((n) => n.count), 1)
      : 1;

  const timeOptions: Array<{ value: TimeRangeMinutes; label: string }> = [
    { value: 15, label: '15m' },
    { value: 60, label: '1h' },
    { value: 360, label: '6h' },
  ];

  return (
    <div className="flex-1">
      <div className="mx-auto w-full max-w-[1480px] space-y-4 px-3.5 py-4 sm:px-5 sm:py-5">
        {/* Compact Status, Dynamic Refresh Shimmer & Time-Range Bar */}
        <div className="relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-xl border border-line-subtle bg-surface px-3.5 py-2.5 shadow-2xs">
          {refreshing && (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden bg-transparent">
              <div className="ks-refresh-bar h-full w-1/3 bg-gradient-to-r from-transparent via-chart-1 to-transparent" />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
            <span className="inline-flex items-center gap-2 font-semibold text-ink">
              <span className="relative flex h-2 w-2">
                {telemetry.promAvailable && nodesHealthy && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    !telemetry.promAvailable
                      ? 'bg-warn'
                      : nodesHealthy
                        ? 'bg-ok'
                        : 'bg-err'
                  }`}
                />
              </span>
              <span>集群实时监控</span>
            </span>

            <span className="h-3.5 w-px bg-line-subtle" />

            <button
              type="button"
              onClick={() => onOpenHeadlamp('/c/main/nodes')}
              title="在 Headlamp 中查看节点详情"
              className="ks-tap rounded-md px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2 transition-colors hover:bg-chip hover:text-ink"
            >
              节点{' '}
              <strong className="font-semibold text-ink">
                {nodesKnown ? `${telemetry.nodesReady}/${telemetry.nodesTotal}` : '--'}
              </strong>{' '}
              Ready
            </button>

            {telemetry.nodeLoad1 !== null && (
              <span className="hidden rounded bg-chip px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-2 sm:inline">
                Load1 {telemetry.nodeLoad1.toFixed(2)}
              </span>
            )}

            {/* Dynamic Live Sync Button */}
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              title="点击立即刷新 Prometheus 实时遥测与趋势曲线"
              className="ks-tap inline-flex items-center gap-1.5 rounded-md border border-line-subtle bg-well/80 px-2 py-0.5 text-[11px] tabular-nums text-muted transition-colors hover:border-line-strong hover:bg-surface hover:text-ink disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3 w-3 ${refreshing ? 'animate-spin text-chart-1' : ''}`}
              />
              <span>
                {refreshing ? '正在同步遥测...' : formatSyncAge(telemetry.fetchedAt, nowTick)}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* Time Window Selector */}
            <div
              role="group"
              aria-label="趋势时间范围"
              className="inline-flex items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]"
            >
              {timeOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeTimeWindow(opt.value)}
                  className={`ks-tap rounded-md px-2.5 py-1 font-mono font-medium ${
                    timeWindow === opt.value
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onOpenFaultDrill}
              title="注入安全演练故障，验证 AI 自动排查与人工审批回滚全流程"
              className="ks-tap hidden items-center gap-1.5 rounded-lg border border-warn-line bg-warn-soft/75 px-2.5 py-1.5 text-[12px] font-medium text-warn-ink hover:bg-warn-soft md:inline-flex"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>故障演练</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenHeadlamp('/c/main/workloads')}
              className="ks-tap hidden items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink sm:inline-flex"
            >
              <Boxes className="h-3.5 w-3.5 text-chart-1" />
              <span>资源控制台</span>
            </button>

            {pendingCount > 0 && (
              <button
                type="button"
                onClick={onGoToApprovals}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-warn-line bg-warn-soft px-2.5 py-1.5 text-[12px] font-medium text-warn-ink"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span className="tabular-nums">{pendingCount} 待审批</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const target =
                  agents.find((a) => extractAgentRef(a).name === BRAND.defaultAgentName) ||
                  agents[0];
                if (target) onOpenAgentChat(target);
              }}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3 py-1.5 text-[12px] font-semibold text-cta-fg hover:bg-cta-hover"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>排障对话</span>
            </button>
          </div>
        </div>

        {/* Row 1: 3 Interactive Visual Gauge & Distribution Cards */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Card 1: Radial Resource Gauges (CPU / Memory / Disk) */}
          <div className="ks-dash-card flex flex-col justify-between rounded-xl p-4 lg:col-span-5">
            <div className="mb-1 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Gauge className="h-3.5 w-3.5 text-muted" />
                <span>节点核心水位</span>
              </div>
              <span className="font-mono text-[11px] text-muted">
                {telemetry.promAvailable
                  ? BRAND.clusterLabel
                  : isLoadingTelemetry
                    ? '同步中...'
                    : 'Prometheus 暂不可达'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5 py-0.5">
              <RadialGauge
                label="CPU 使用率"
                percent={telemetry.cpuPercent}
                sublabel={
                  telemetry.nodeLoad1 !== null ? `Load ${telemetry.nodeLoad1.toFixed(2)}` : undefined
                }
                accentVar="var(--ks-chart-1)"
                onAction={() =>
                  onQuickDiagnose(
                    'my-first-k8s-agent',
                    '请检查当前集群节点的 CPU 负载水位与消耗最高的 Pod，判断是否存在计算瓶颈。',
                    '排查 · 节点 CPU 水位',
                  )
                }
              />
              <RadialGauge
                label="内存占用"
                percent={telemetry.memoryPercent}
                sublabel="WorkingSet"
                accentVar="var(--ks-chart-2)"
                onAction={() =>
                  onQuickDiagnose(
                    'my-first-k8s-agent',
                    '请检查当前集群节点内存水位以及各命名空间 Pod 内存占用与 OOMKilled 风险。',
                    '排查 · 节点内存水位',
                  )
                }
              />
              <RadialGauge
                label="根分区磁盘"
                percent={telemetry.diskPercent}
                sublabel="mount /"
                accentVar="var(--ks-chart-3)"
                onAction={() =>
                  onQuickDiagnose(
                    'my-first-k8s-agent',
                    '请检查集群节点磁盘空间状态、镜像存储与是否存在 DiskPressure 风险事件。',
                    '排查 · 节点磁盘健康',
                  )
                }
              />
            </div>

            <div className="mt-2 flex items-center justify-between border-t border-line-subtle pt-2.5 text-[11px] tabular-nums text-muted">
              <span className="inline-flex items-center gap-1">
                <ArrowDownUp className="h-3 w-3" />
                实时网络吞吐
              </span>
              <span className="font-mono text-ink-2">
                ↓ {formatBytesRate(animNetRx)} · ↑ {formatBytesRate(animNetTx)}
              </span>
            </div>
          </div>

          {/* Card 2: Workload Donut Ring & Deployment Status */}
          <div className="ks-dash-card flex flex-col justify-between rounded-xl p-4 lg:col-span-4">
            <div className="mb-1.5 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                <Activity className="h-3.5 w-3.5 text-muted" />
                <span>工作负载健康分布</span>
              </div>
              {telemetry.namespacesCount !== null && (
                <button
                  type="button"
                  onClick={() => onOpenHeadlamp('/c/main/namespaces')}
                  className="ks-tap rounded bg-chip px-1.5 py-0.5 text-[10.5px] tabular-nums text-muted hover:bg-chip-hover hover:text-ink"
                >
                  {telemetry.namespacesCount} 命名空间 →
                </button>
              )}
            </div>

            <div className="py-1">
              <PodDonutChart
                phases={telemetry.podPhases}
                abnormalCount={telemetry.podsAbnormal}
                available={telemetry.promAvailable && telemetry.podsRunning !== null}
                onOpenPodsView={() => onOpenHeadlamp('/c/main/pods')}
              />
            </div>

            <div className="mt-2 flex items-center justify-between border-t border-line-subtle pt-2.5 text-[11px] tabular-nums">
              <button
                type="button"
                onClick={() => onOpenHeadlamp('/c/main/deployments')}
                className="ks-tap text-muted transition-colors hover:text-ink"
              >
                Deployments:{' '}
                <strong className="font-mono font-semibold text-ink">
                  {telemetry.deploymentsTotal !== null
                    ? `${Math.max(
                        0,
                        telemetry.deploymentsTotal - (telemetry.deploymentsUnavailable ?? 0),
                      )}/${telemetry.deploymentsTotal}`
                    : '--'}
                </strong>{' '}
                可用
              </button>
              <span
                className={
                  telemetry.restarts1h && telemetry.restarts1h > 0
                    ? 'font-medium text-warn-ink'
                    : 'text-muted'
                }
              >
                近 1h 重启: {telemetry.restarts1h ?? '--'}
              </span>
            </div>
          </div>

          {/* Card 3: Namespace Pod Density Bars + Quick Alert/Approval Counters */}
          <div className="ks-dash-card flex flex-col justify-between rounded-xl p-4 lg:col-span-3">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                  <Layers className="h-3.5 w-3.5 text-muted" />
                  <span>命名空间负载分布</span>
                </div>
                <span className="text-[10px] text-muted">点击查看</span>
              </div>

              {telemetry.namespacePods.length === 0 ? (
                <div className="py-5 text-center text-[12px] text-muted">
                  {isLoadingTelemetry ? '加载分布中...' : '暂无命名空间数据'}
                </div>
              ) : (
                <div className="space-y-1">
                  {telemetry.namespacePods.slice(0, 4).map((ns) => {
                    const w = Math.max(6, (ns.count / maxNsCount) * 100);
                    return (
                      <button
                        key={ns.namespace}
                        type="button"
                        onClick={() =>
                          onOpenHeadlamp(`/c/main/pods?namespaces=${encodeURIComponent(ns.namespace)}`)
                        }
                        title={`在 Headlamp 中查看 ${ns.namespace} 命名空间`}
                        className="ks-tap group block w-full space-y-1 rounded-lg px-2 py-1 text-left transition-colors hover:bg-chip"
                      >
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span className="truncate font-mono text-ink-2 transition-colors group-hover:text-ink">
                            {ns.namespace}
                          </span>
                          <span className="flex items-center gap-1 font-mono font-semibold tabular-nums text-ink">
                            <span className="hidden text-[10px] font-normal text-chart-1 group-hover:inline">
                              进入 →
                            </span>
                            {ns.count}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)] transition-all duration-150 group-hover:h-2">
                          <div
                            className="h-full rounded-full bg-chart-1/85 group-hover:bg-chart-1"
                            style={{
                              width: `${w}%`,
                              transition: 'width 460ms cubic-bezier(0.22, 1, 0.36, 1)',
                            }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-line-subtle pt-2.5 text-[11px]">
              <div className="rounded-lg bg-well px-2.5 py-1.5 transition-colors hover:bg-chip">
                <div className="text-muted">业务告警</div>
                <div
                  className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                    businessFiringCount > 0 ? 'text-err-ink' : 'text-ok-ink'
                  }`}
                >
                  {telemetry.promAvailable
                    ? businessFiringCount > 0
                      ? `${businessFiringCount} 触发`
                      : '0 正常'
                    : '--'}
                </div>
              </div>

              <button
                type="button"
                onClick={onGoToApprovals}
                className="ks-tap rounded-lg bg-well px-2.5 py-1.5 text-left transition-colors hover:bg-chip-hover"
              >
                <div className="flex items-center justify-between text-muted">
                  <span>待办审批</span>
                  <ArrowRight className="h-3 w-3" />
                </div>
                <div
                  className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                    pendingCount > 0 ? 'text-warn-ink' : 'text-ink'
                  }`}
                >
                  {pendingCount > 0 ? `${pendingCount} 待处理` : '0 已清零'}
                </div>
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: 2 Interactive Time-Series Trend Charts */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <InteractiveTrendChart
            title={`CPU 与内存趋势 (${timeWindow >= 60 ? `${timeWindow / 60}h` : `${timeWindow}m`})`}
            subtitle="悬停曲线联动读数 · 点击右上角图例可开关曲线"
            fixedMaxY={100}
            refreshing={refreshing}
            formatValue={(v) => `${v.toFixed(1)}%`}
            seriesA={{
              label: 'CPU',
              colorVar: 'var(--ks-chart-1)',
              points: rangeSeries.cpuSeries,
              unit: '%',
            }}
            seriesB={{
              label: '内存',
              colorVar: 'var(--ks-chart-2)',
              points: rangeSeries.memSeries,
              unit: '%',
            }}
          />

          <InteractiveTrendChart
            title={`节点网络吞吐速率 (${timeWindow >= 60 ? `${timeWindow / 60}h` : `${timeWindow}m`})`}
            subtitle="物理网卡入站与出站实时流量 · 点击右上角图例可开关曲线"
            refreshing={refreshing}
            formatValue={formatRateFromKB}
            seriesA={{
              label: '入站',
              colorVar: 'var(--ks-ok)',
              points: rangeSeries.netRxSeries,
              unit: 'KB/s',
            }}
            seriesB={{
              label: '出站',
              colorVar: 'var(--ks-chart-3)',
              points: rangeSeries.netTxSeries,
              unit: 'KB/s',
            }}
          />
        </div>

        {/* Row 3: Pod Resource Hotspots Top 5 + Compact Alerts & AI Quick Strip */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Top 5 CPU & Memory Pods */}
          <section className="ks-dash-card rounded-xl p-4 lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-warn" />
                <h2 className="text-[13px] font-semibold text-ink">Pod 资源消耗热点排行</h2>
              </div>
              <span className="text-[11px] text-muted">
                点击行可定位资源详情，悬停图标可拉起 AI 诊断
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <PodHotspotBars
                title="CPU 使用排行 (毫核)"
                items={telemetry.topCpuPods}
                barColorVar="var(--ks-chart-1)"
                formatValue={formatMillicores}
                onInspectPod={handleInspectPod}
                onLocateInHeadlamp={(ns, pod) =>
                  onOpenHeadlamp(
                    `/c/main/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}`,
                  )
                }
              />
              <PodHotspotBars
                title="内存工作集排行"
                items={telemetry.topMemPods}
                barColorVar="var(--ks-chart-2)"
                formatValue={formatMiB}
                onInspectPod={handleInspectPod}
                onLocateInHeadlamp={(ns, pod) =>
                  onOpenHeadlamp(
                    `/c/main/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}`,
                  )
                }
              />
            </div>
          </section>

          {/* Right: Compact Alerts Feed + Lightweight Agent Strip */}
          <div className="space-y-4 lg:col-span-5">
            {/* Compact Tabbed Alert & Auto-Ops Card */}
            <section className="ks-dash-card rounded-xl p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setFeedTab('alerts')}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                      feedTab === 'alerts'
                        ? 'bg-surface text-ink shadow-2xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Bell className="h-3 w-3" />
                    <span>实时告警</span>
                    {businessFiringCount > 0 && (
                      <span className="rounded-full bg-err-soft px-1.5 text-[10px] font-semibold text-err-ink">
                        {businessFiringCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeedTab('history')}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium ${
                      feedTab === 'history'
                        ? 'bg-surface text-ink shadow-2xs'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Activity className="h-3 w-3" />
                    <span>自动排障记录</span>
                  </button>
                </div>

                {feedTab === 'alerts' &&
                telemetry.promAvailable &&
                (hiddenNoiseCount > 0 || showSystemNoise) ? (
                  <button
                    type="button"
                    onClick={() => setShowSystemNoise((v) => !v)}
                    className="ks-tap rounded border border-line-subtle bg-well px-2 py-0.5 text-[10.5px] text-muted hover:text-ink"
                  >
                    {showSystemNoise ? '隐藏探针噪音' : `显示系统噪音 (${hiddenNoiseCount})`}
                  </button>
                ) : null}
              </div>

              {feedTab === 'alerts' ? (
                !telemetry.promAvailable ? (
                  <div className="flex items-center gap-2 rounded-lg border border-line-subtle bg-well px-3 py-3.5 text-[12px] text-muted">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
                    <span>
                      {isLoadingTelemetry
                        ? '正在连接 Prometheus 拉取告警...'
                        : 'Prometheus 告警接口暂不可达。'}
                    </span>
                  </div>
                ) : visiblePromAlerts.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-line-subtle bg-well px-3 py-3.5 text-[12px] text-ink-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                    <span>
                      当前无异常业务告警触发
                      {hiddenNoiseCount > 0 && (
                        <span className="ml-1 text-muted">
                          （已折叠 {hiddenNoiseCount} 条探针项）
                        </span>
                      )}
                    </span>
                  </div>
                ) : (
                  <div className="max-h-[210px] space-y-2 overflow-y-auto pr-0.5">
                    {visiblePromAlerts.slice(0, 6).map((alert, idx) => {
                      const name = alert.labels?.alertname || 'Alert';
                      const severity = alert.labels?.severity || 'warning';
                      const isNoise = SYSTEM_NOISE_ALERTS.has(name);
                      const isCrit = severity === 'critical' && !isNoise;
                      return (
                        <div
                          key={`${name}-${alert.labels?.pod || idx}`}
                          className="flex items-start justify-between gap-2.5 rounded-lg border border-line-subtle bg-well/60 p-2.5 transition-colors hover:border-line"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                                  isNoise
                                    ? 'bg-chip text-muted'
                                    : isCrit
                                      ? 'bg-err-soft text-err-ink'
                                      : 'bg-warn-soft text-warn-ink'
                                }`}
                              >
                                {isNoise ? '探针' : severity}
                              </span>
                              <span className="truncate font-mono text-[12px] font-medium text-ink">
                                {name}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-1 text-[11.5px] text-muted">
                              {alert.annotations?.summary ||
                                alert.annotations?.description ||
                                '触发告警规则'}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDiagnosePromAlert(alert)}
                            className="ks-tap shrink-0 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink hover:border-line-strong"
                          >
                            AI 诊断
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : telemetry.dispatchedAlerts.length > 0 ? (
                <div className="max-h-[210px] space-y-2 overflow-y-auto pr-0.5">
                  {telemetry.dispatchedAlerts.slice(0, 5).map((item) => {
                    const linkedSession = item.session_id
                      ? sessions.find((s) => s.id === item.session_id)
                      : undefined;
                    const isPending = item.session_id
                      ? pendingSessionIds.has(item.session_id)
                      : false;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-line-subtle bg-well/60 p-2.5 transition-colors hover:border-line"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-mono text-[12px] font-medium text-ink">
                              {item.alertname}
                            </span>
                            {isPending && (
                              <span className="rounded bg-warn-soft px-1.5 py-px text-[10px] text-warn-ink">
                                待审批
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-muted">
                            {item.namespace ? `${item.namespace}/${item.pod || '*'} · ` : ''}
                            {formatRelativeTime(item.timestamp)}
                          </p>
                        </div>
                        {linkedSession && (
                          <button
                            type="button"
                            onClick={() => onOpenSession(linkedSession)}
                            className="ks-tap shrink-0 rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink hover:border-line-strong"
                          >
                            {isPending ? '去审批' : '查看'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : recentAlertSessions.length > 0 ? (
                <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
                  {recentAlertSessions.map((sess) => {
                    const isPending = pendingSessionIds.has(sess.id);
                    return (
                      <button
                        key={sess.id}
                        type="button"
                        onClick={() => onOpenSession(sess)}
                        className="ks-tap flex w-full items-center justify-between gap-2 rounded-lg border border-line-subtle bg-well/60 px-2.5 py-2 text-left transition-colors hover:border-line hover:bg-surface"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {isPending && <span className="h-1.5 w-1.5 rounded-full bg-warn" />}
                            <span className="truncate text-[12px] font-medium text-ink">
                              {getSessionTitle(sess)}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-muted">
                            {formatRelativeTime(sess.updated_at)}
                            {isPending ? ' · 待人工审批' : ''}
                          </span>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg border border-line-subtle bg-well px-3 py-3.5 text-[12px] text-muted">
                  暂无自动派发记录。
                </div>
              )}
            </section>

            {/* Lightweight AI Agents & Quick Check Bar */}
            <section className="ks-dash-card space-y-3 rounded-xl p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Bot className="h-3.5 w-3.5 text-muted" />
                  <h2 className="text-[13px] font-semibold text-ink">智能体与一键巡检</h2>
                </div>
                <span className="text-[11px] text-muted">{agents.length} 在线</span>
              </div>

              {/* Compact Agent Pills */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {agents.map((ag) => {
                  const { name } = extractAgentRef(ag);
                  const prof = getAgentProfile(name);
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => onOpenAgentChat(ag)}
                      className="ks-card-interactive flex flex-col justify-between rounded-lg p-2.5 text-left"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="rounded bg-chip px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                          {prof.roleTag}
                        </span>
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            ag.deploymentReady ? 'bg-ok' : 'bg-warn'
                          }`}
                        />
                      </div>
                      <div className="mt-1.5 truncate text-[12.5px] font-semibold text-ink">
                        {prof.displayName}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Quick Check Chips */}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {QUICK_DIAGNOSTICS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      onQuickDiagnose(preset.agentName, preset.prompt, preset.title)
                    }
                    className="ks-tap inline-flex items-center gap-1 rounded-md border border-line-subtle bg-well px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:border-line-strong hover:bg-surface hover:text-ink"
                  >
                    <Zap className="h-3 w-3 text-warn" />
                    <span>{preset.title}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
