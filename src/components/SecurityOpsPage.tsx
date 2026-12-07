/**
 * 安全研判工作区（#/security）：融合御枢·AegisOps 一键启停省电管理、集群网关攻击线索捕获、
 * AI 自动研判与 KubeSight HITL 协同止损闭环。
 */

import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FlaskConical,
  Loader2,
  Power,
  PowerOff,
  Radar,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildKubeSightMitigationPrompt,
  clearSimulatedEvents,
  deleteSecurityEvent,
  fetchAegisCases,
  fetchAegisStatus,
  fetchSecurityEvents,
  getAegisWorkbenchUrl,
  scanSecurityEvents,
  simulateSecurityEvent,
  startAegisEngine,
  stopAegisEngine,
  triageSecurityEvent,
  type AegisEngineStatus,
  type AegisIncidentCase,
  type SecurityEventItem,
  type SecuritySeverity,
} from '@/lib/aegisApi';
import { formatRelativeTime } from '@/lib/taskParser';

interface SecurityOpsPageProps {
  onSendToKubeSightAi: (prompt: string, title: string, agentName?: string) => void;
  onStatsChange?: (pendingHighCount: number) => void;
}

const SEVERITY_META: Record<
  SecuritySeverity,
  { label: string; badgeCls: string; barCls: string }
> = {
  critical: {
    label: '严重',
    badgeCls: 'border-err-line bg-err-soft text-err-ink',
    barCls: 'bg-err',
  },
  high: {
    label: '高危',
    badgeCls: 'border-err-line bg-err-soft text-err-ink',
    barCls: 'bg-err',
  },
  medium: {
    label: '中危',
    badgeCls: 'border-warn-line bg-warn-soft text-warn-ink',
    barCls: 'bg-warn',
  },
  low: {
    label: '低危',
    badgeCls: 'border-line bg-chip text-muted',
    barCls: 'bg-muted',
  },
};

const ATTACK_TYPE_LABELS: Record<string, string> = {
  all: '全部类型',
  sqli: 'SQL 注入',
  bruteforce: '暴力破解',
  path_traversal: '路径穿越',
  k8s_probe: 'K8s 探针',
  xss: 'XSS 注入',
  scanner: '扫描探测',
};

function verdictBadgeClass(verdict: string): string {
  if (verdict === '确认攻击') return 'border-err-line bg-err-soft text-err-ink';
  if (verdict === '疑似扫描') return 'border-warn-line bg-warn-soft text-warn-ink';
  return 'border-ok-line bg-ok-soft text-ok-ink';
}

export function SecurityOpsPage({
  onSendToKubeSightAi,
  onStatsChange,
}: SecurityOpsPageProps) {
  const [status, setStatus] = useState<AegisEngineStatus | null>(null);
  const [events, setEvents] = useState<SecurityEventItem[]>([]);
  const [cases, setCases] = useState<AegisIncidentCase[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [rightTab, setRightTab] = useState<'detail' | 'cases'>('detail');

  const [loading, setLoading] = useState(true);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [triagingId, setTriagingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [simScenario, setSimScenario] = useState<'sqli' | 'bruteforce' | 'traversal'>('sqli');

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [st, evRes] = await Promise.all([fetchAegisStatus(), fetchSecurityEvents()]);
      setStatus(st);
      setEvents(evRes.events || []);
      setBridgeError(null);
      if (st.running && st.healthy) {
        const cRes = await fetchAegisCases().catch(() => ({
          ok: false,
          engineRunning: true,
          cases: [] as AegisIncidentCase[],
        }));
        setCases(cRes.cases || []);
      } else {
        setCases([]);
      }
      if (onStatsChange) {
        const pendingHigh = (evRes.events || []).filter(
          (e) =>
            e.status === 'pending' && (e.severity === 'high' || e.severity === 'critical'),
        ).length;
        onStatsChange(pendingHigh);
      }
    } catch (err) {
      setBridgeError(
        err instanceof Error
          ? err.message
          : '无法连接 KubeSight × AegisOps 安全联动桥接服务',
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onStatsChange]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      await loadAll(true);
      if (active) setLoading(false);
    };
    void init();
    return () => {
      active = false;
    };
  }, [loadAll]);

  // Fast polling while starting/stopping AegisOps, gentle 15s polling when idle
  const isTransitioning = Boolean(
    status?.transition || (status?.running && !status?.healthy),
  );
  useEffect(() => {
    const intervalMs = isTransitioning ? 2500 : 15000;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void loadAll(true);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [isTransitioning, loadAll]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const filteredEvents = useMemo(() => {
    if (typeFilter === 'all') return events;
    return events.filter((e) => e.attackType === typeFilter);
  }, [events, typeFilter]);

  const selectedEvent = useMemo(() => {
    if (selectedId) {
      const hit = events.find((e) => e.id === selectedId);
      if (hit) return hit;
    }
    return filteredEvents[0] || events[0] || null;
  }, [events, filteredEvents, selectedId]);

  const hasSimulated = useMemo(() => events.some((e) => e.simulated), [events]);

  const handleToggleEngine = async () => {
    if (!status || actionBusy) return;
    const isUp = status.running || status.transition === 'starting';
    setActionBusy(isUp ? 'stop' : 'start');
    setNotice(null);
    try {
      const res = isUp ? await stopAegisEngine() : await startAegisEngine();
      setStatus(res.status);
      setNotice({ tone: res.ok ? 'ok' : 'err', text: res.message });
      window.setTimeout(() => void loadAll(true), 1200);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '操作 AegisOps 引擎失败',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleScanLogs = async () => {
    if (actionBusy) return;
    setActionBusy('scan');
    setNotice(null);
    try {
      const res = await scanSecurityEvents('30m');
      await loadAll(true);
      setNotice({
        tone: 'ok',
        text:
          res.detected > 0
            ? `已完成近 30 分钟网关日志扫描，捕获 / 更新 ${res.detected} 条安全线索`
            : '已完成近 30 分钟网关日志扫描，未发现新增异常攻击特征',
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '扫描网关日志失败',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleSimulate = async () => {
    if (actionBusy) return;
    setActionBusy('simulate');
    setNotice(null);
    try {
      const res = await simulateSecurityEvent(simScenario);
      await loadAll(true);
      if (res.event) {
        setSelectedId(res.event.id);
        setRightTab('detail');
      }
      setNotice({
        tone: 'ok',
        text: '已生成模拟攻击演练线索（带演练标记），可立即测试 AegisOps AI 自动研判与 KubeSight 协同处置',
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '生成模拟事件失败',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleClearSimulated = async () => {
    if (actionBusy) return;
    setActionBusy('clear');
    try {
      const res = await clearSimulatedEvents();
      await loadAll(true);
      setNotice({ tone: 'ok', text: `已清理 ${res.removed} 条模拟演练样本` });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '清理模拟样本失败',
      });
    } finally {
      setActionBusy(null);
    }
  };

  const handleTriage = async (ev: SecurityEventItem) => {
    if (triagingId) return;
    setTriagingId(ev.id);
    setNotice(null);
    try {
      const res = await triageSecurityEvent(ev.id);
      if (res.ok && res.event) {
        setEvents((prev) => prev.map((it) => (it.id === res.event!.id ? res.event! : it)));
        setSelectedId(res.event.id);
        setNotice({
          tone: 'ok',
          text: `AegisOps AI 研判完成：${res.event.triage?.verdict || '已生成结论'}`,
        });
      } else {
        setNotice({ tone: 'err', text: res.error || 'AI 研判未能完成' });
      }
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '调用 AegisOps 研判失败',
      });
    } finally {
      setTriagingId(null);
    }
  };

  const handleDeleteEvent = async (ev: SecurityEventItem) => {
    try {
      await deleteSecurityEvent(ev.id);
      setEvents((prev) => prev.filter((it) => it.id !== ev.id));
      if (selectedId === ev.id) setSelectedId(null);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '删除事件失败',
      });
    }
  };

  const engineStateLabel = !status
    ? '检测中...'
    : status.transition === 'starting' || (status.running && !status.healthy)
      ? '正在拉起 AegisOps...'
      : status.transition === 'stopping'
        ? '正在关闭释放内存...'
        : status.healthy
          ? '运行中（已就绪）'
          : status.installed
            ? '已休眠关闭 · 省电模式'
            : '镜像尚未构建';

  const engineDotClass = !status
    ? 'bg-muted'
    : status.healthy
      ? 'bg-ok'
      : isTransitioning
        ? 'bg-warn animate-pulse'
        : 'bg-muted';

  const workbenchUrl = getAegisWorkbenchUrl(status?.port || 5200, '/');
  const stats = status?.eventStats;

  return (
    <div className="flex-1">
      <div className="w-full space-y-4 px-4 py-4 sm:px-5 xl:px-6">
        {/* Top Engine Control Bar (Notebook-Friendly 1-Click Start / Stop) */}
        <div className="ks-card rounded-xl px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-subtle bg-well text-chart-1">
                <Shield className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[15px] font-semibold text-ink">
                    安全研判 · 御枢 AegisOps 联动
                  </h1>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium ${
                      status?.healthy
                        ? 'border-ok-line bg-ok-soft text-ok-ink'
                        : isTransitioning
                          ? 'border-warn-line bg-warn-soft text-warn-ink'
                          : 'border-line-subtle bg-well text-muted'
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${engineDotClass}`} />
                    <span>{engineStateLabel}</span>
                  </span>
                  {status?.version && status.healthy && (
                    <span className="rounded bg-chip px-2 py-0.5 text-[12px] tabular-nums text-muted">
                      v{status.version}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[12.5px] text-muted">
                  {status?.healthy ? (
                    <span className="tabular-nums">
                      实时资源：内存 <strong className="text-ink">{status.memoryMiB.toFixed(0)} MiB</strong> · CPU{' '}
                      <strong className="text-ink">{status.cpuPercent.toFixed(1)}%</strong> · 端口{' '}
                      <strong className="text-ink">:{status.port}</strong>（开机不自启，出差前可随时一键关闭）
                    </span>
                  ) : (
                    <span>
                      当前 AegisOps 处于按需休眠态（宿主机 0 MB 占用），网关被动捕获仍默默留存证据，随时可一键唤醒进行 AI 自动研判。
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {status?.healthy && (
                <a
                  href={workbenchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ks-tap inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-ink hover:border-line-strong hover:bg-chip"
                >
                  <span>打开 AegisOps 工作台</span>
                  <ExternalLink className="h-3.5 w-3.5 text-muted" />
                </a>
              )}

              <button
                type="button"
                disabled={!status || !status.installed || isTransitioning || Boolean(actionBusy)}
                onClick={() => void handleToggleEngine()}
                className={`ks-tap inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold transition-colors disabled:opacity-55 ${
                  status?.running
                    ? 'border border-err-line bg-err-soft text-err-ink hover:opacity-90'
                    : 'bg-cta text-cta-fg hover:bg-cta-hover'
                }`}
              >
                {actionBusy === 'start' || actionBusy === 'stop' || isTransitioning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : status?.running ? (
                  <PowerOff className="h-4 w-4" />
                ) : (
                  <Power className="h-4 w-4" />
                )}
                <span>
                  {isTransitioning
                    ? status?.transition === 'stopping'
                      ? '正在关闭...'
                      : '正在启动...'
                    : status?.running
                      ? '一键关闭（释放内存）'
                      : '一键启动 AegisOps'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void loadAll(false)}
                disabled={loading}
                title="刷新引擎状态与安全事件"
                className="ks-tap inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line-subtle bg-well text-muted hover:border-line-strong hover:bg-surface hover:text-ink disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-chart-1' : ''}`} />
              </button>
            </div>
          </div>

          {status?.healthy && status.bootstrapped === false && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn-line bg-warn-soft/75 px-3 py-2 text-[12.5px] text-warn-ink">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  首次启用 AegisOps：请先点击「打开 AegisOps 工作台」完成管理员初始化并在「模型清单」配置默认 AI 模型，随后即可一键自动研判。
                </span>
              </div>
              <a
                href={workbenchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ks-tap inline-flex items-center gap-1 rounded-md border border-warn-line bg-surface px-2.5 py-1 text-[12px] font-medium text-ink"
              >
                <span>去初始化</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          )}

          {status?.lastError && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-err-line bg-err-soft px-3 py-2 text-[12.5px] text-err-ink">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>最近一次启停提示：{status.lastError}</span>
            </div>
          )}

          {bridgeError && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[12.5px] text-warn-ink">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{bridgeError}（请确认宿主机已运行 kubesight-aegis-bridge.service）</span>
            </div>
          )}

          {notice && (
            <div
              className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px] font-medium ${
                notice.tone === 'err'
                  ? 'border-err-line bg-err-soft text-err-ink'
                  : 'border-ok-line bg-ok-soft text-ok-ink'
              }`}
            >
              {notice.tone === 'err' ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{notice.text}</span>
            </div>
          )}
        </div>

        {/* 4 Restrained SecOps KPI Cards (same visual system as OverviewPage) */}
        <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <div className="ks-card flex flex-col justify-between rounded-xl px-4 py-3">
            <div className="flex items-center justify-between text-[13px] font-medium text-muted">
              <span>待研判攻击线索</span>
              <Radar className="h-4 w-4 text-chart-1" />
            </div>
            <div className="mt-2 flex items-baseline justify-between tabular-nums">
              <span className="text-[24px] font-semibold leading-none text-ink">
                {stats?.pending ?? 0}
              </span>
              <span className="text-[12px] text-muted">共 {stats?.total ?? events.length} 条</span>
            </div>
          </div>

          <div className="ks-card flex flex-col justify-between rounded-xl px-4 py-3">
            <div className="flex items-center justify-between text-[13px] font-medium text-muted">
              <span>高危 / 确认攻击</span>
              <ShieldAlert
                className={`h-4 w-4 ${(stats?.highOrCritical ?? 0) > 0 ? 'text-err' : 'text-ok'}`}
              />
            </div>
            <div className="mt-2 flex items-baseline justify-between tabular-nums">
              <span
                className={`text-[24px] font-semibold leading-none ${
                  (stats?.highOrCritical ?? 0) > 0 ? 'text-err-ink' : 'text-ink'
                }`}
              >
                {stats?.highOrCritical ?? 0}
              </span>
              <span className="text-[12px] text-muted">
                确认 {stats?.confirmedAttacks ?? 0}
              </span>
            </div>
          </div>

          <div className="ks-card flex flex-col justify-between rounded-xl px-4 py-3">
            <div className="flex items-center justify-between text-[13px] font-medium text-muted">
              <span>已完成 AI 研判</span>
              <Sparkles className="h-4 w-4 text-chart-2" />
            </div>
            <div className="mt-2 flex items-baseline justify-between tabular-nums">
              <span className="text-[24px] font-semibold leading-none text-ink">
                {stats?.triaged ?? 0}
              </span>
              <span className="text-[12px] text-muted">AegisOps Atlas</span>
            </div>
          </div>

          <div className="ks-card flex flex-col justify-between rounded-xl px-4 py-3">
            <div className="flex items-center justify-between text-[13px] font-medium text-muted">
              <span>引擎内存占用</span>
              <Cpu className="h-4 w-4 text-chart-3" />
            </div>
            <div className="mt-2 flex items-baseline justify-between tabular-nums">
              <div className="flex items-baseline gap-1">
                <span className="text-[24px] font-semibold leading-none text-ink">
                  {status?.running ? status.memoryMiB.toFixed(0) : '0'}
                </span>
                <span className="text-[12.5px] text-muted">MiB</span>
              </div>
              <span className="text-[12px] text-muted">
                {status?.running ? `案件 ${cases.length}` : '休眠 0 占用'}
              </span>
            </div>
          </div>
        </div>

        {/* Main Split Workspace: Left Attack Feed | Right AI Triage & Linkage */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Left Panel: Captured Network Attack Clues */}
          <div className="ks-card flex flex-col overflow-hidden rounded-xl xl:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line-subtle px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[14px] font-semibold text-ink">集群网关攻击线索流</h2>
                <select
                  aria-label="按攻击类型筛选"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="h-8 rounded-lg border border-line bg-well px-2.5 text-[12px] text-ink focus:border-line-strong focus:outline-none"
                >
                  {Object.entries(ATTACK_TYPE_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(actionBusy)}
                  onClick={() => void handleScanLogs()}
                  className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] font-medium text-ink hover:border-line-strong disabled:opacity-50"
                >
                  {actionBusy === 'scan' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
                  ) : (
                    <Radar className="h-3.5 w-3.5 text-chart-1" />
                  )}
                  <span>扫描网关日志</span>
                </button>

                <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-warn-line bg-warn-soft/50">
                  <select
                    aria-label="选择安全演练场景"
                    value={simScenario}
                    onChange={(e) =>
                      setSimScenario(e.target.value as 'sqli' | 'bruteforce' | 'traversal')
                    }
                    className="h-full bg-transparent px-2 text-[12px] font-medium text-warn-ink focus:outline-none"
                  >
                    <option value="sqli">SQL 注入演练</option>
                    <option value="bruteforce">暴力破解演练</option>
                    <option value="traversal">路径穿越演练</option>
                  </select>
                  <button
                    type="button"
                    disabled={Boolean(actionBusy)}
                    onClick={() => void handleSimulate()}
                    className="ks-tap inline-flex h-full items-center gap-1 border-l border-warn-line bg-warn-soft px-2.5 text-[12px] font-semibold text-warn-ink hover:opacity-90 disabled:opacity-50"
                  >
                    <FlaskConical className="h-3.5 w-3.5" />
                    <span>注入演练</span>
                  </button>
                </div>

                {hasSimulated && (
                  <button
                    type="button"
                    disabled={Boolean(actionBusy)}
                    onClick={() => void handleClearSimulated()}
                    className="ks-tap inline-flex h-8 items-center gap-1 rounded-lg border border-line-subtle bg-well px-2.5 text-[12px] text-muted hover:border-line-strong hover:text-ink"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>清演练</span>
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-[540px] min-h-[340px] flex-1 overflow-y-auto p-3">
              {filteredEvents.length === 0 ? (
                <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-subtle bg-well/50 px-6 py-10 text-center">
                  <ShieldCheck className="h-8 w-8 text-ok" />
                  <div className="text-[14px] font-semibold text-ink">
                    当前暂无待处置的网络攻击线索
                  </div>
                  <p className="max-w-md text-[12.5px] leading-relaxed text-muted">
                    桥接器会自动从 KubeSight 网关与鉴权 Pod 日志识别爆破、SQL 注入、路径穿越与扫描探针。你也可以点击右上角「注入演练」立即验证 AegisOps AI 自动研判闭环。
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredEvents.map((ev) => {
                    const active = selectedEvent?.id === ev.id;
                    const sev = SEVERITY_META[ev.triage?.riskLevel || ev.severity] || SEVERITY_META.medium;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(ev.id);
                          setRightTab('detail');
                        }}
                        className={`ks-tap relative flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-colors ${
                          active
                            ? 'border-chart-1/70 bg-info-soft/40'
                            : 'border-line-subtle bg-well/50 hover:border-line-strong hover:bg-surface'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute inset-y-2.5 left-0 w-[3px] rounded-r-full ${sev.barCls}`}
                        />
                        <div className="min-w-0 flex-1 pl-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded border px-1.5 py-px text-[12px] font-medium ${sev.badgeCls}`}
                            >
                              {sev.label}
                            </span>
                            <span className="truncate text-[13.5px] font-semibold text-ink">
                              {ev.title}
                            </span>
                            {ev.simulated && (
                              <span className="rounded bg-chip px-1.5 py-px text-[12px] text-muted">
                                演练样本
                              </span>
                            )}
                            {ev.triage && (
                              <span
                                className={`rounded border px-1.5 py-px text-[12px] font-medium ${verdictBadgeClass(ev.triage.verdict)}`}
                              >
                                AI: {ev.triage.verdict} ({ev.triage.confidence}%)
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums text-muted">
                            <span>
                              源 IP <strong className="font-medium text-ink-2">{ev.srcIp}</strong>
                            </span>
                            <span>命中 {ev.hits} 次</span>
                            <span className="max-w-[260px] truncate" title={ev.target}>
                              目标 {ev.target}
                            </span>
                            <span>{formatRelativeTime(ev.lastSeen)}</span>
                          </div>
                        </div>

                        <span className="shrink-0 rounded-md bg-chip px-2 py-0.5 text-[12px] text-ink-2">
                          {ev.status === 'triaged' ? '已研判' : '待研判'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Panel: AI Triage Verdict / AegisOps Cases */}
          <div className="ks-card flex flex-col overflow-hidden rounded-xl xl:col-span-5">
            <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-4 py-2.5">
              <div className="inline-flex items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[12.5px]">
                <button
                  type="button"
                  onClick={() => setRightTab('detail')}
                  className={`ks-tap rounded-md px-2.5 py-1 font-medium ${
                    rightTab === 'detail'
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  AI 研判与协同处置
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('cases')}
                  className={`ks-tap rounded-md px-2.5 py-1 font-medium tabular-nums ${
                    rightTab === 'cases'
                      ? 'bg-surface text-ink shadow-2xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  AegisOps 案件 ({cases.length})
                </button>
              </div>

              {selectedEvent && rightTab === 'detail' && (
                <button
                  type="button"
                  onClick={() => void handleDeleteEvent(selectedEvent)}
                  title="移除此条线索"
                  className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-err-soft hover:text-err-ink"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="max-h-[540px] min-h-[340px] flex-1 overflow-y-auto p-4">
              {rightTab === 'cases' ? (
                !status?.healthy ? (
                  <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-center">
                    <PowerOff className="h-7 w-7 text-muted" />
                    <div className="text-[13.5px] font-semibold text-ink">
                      AegisOps 引擎当前处于休眠状态
                    </div>
                    <p className="max-w-xs text-[12.5px] text-muted">
                      点击上方「一键启动 AegisOps」后，将自动同步御枢平台的应急响应案件台账。
                    </p>
                  </div>
                ) : cases.length === 0 ? (
                  <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-center">
                    <ShieldCheck className="h-7 w-7 text-ok" />
                    <div className="text-[13.5px] font-semibold text-ink">暂无应急响应案件</div>
                    <p className="max-w-xs text-[12.5px] text-muted">
                      你可以在 AegisOps 完整工作台登记应急事件或从确认攻击转入应急响应。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {cases.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-xl border border-line-subtle bg-well/60 p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-[13.5px] font-semibold text-ink">
                              {c.title}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-2 text-[12px] text-muted">
                              {c.target && <span>目标: {c.target}</span>}
                              {c.status && <span>状态: {c.status}</span>}
                            </div>
                          </div>
                          <a
                            href={getAegisWorkbenchUrl(
                              status.port,
                              `/contracts/webui/workspaces/incident_response/incident?case=${encodeURIComponent(c.id)}`,
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ks-tap shrink-0 inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-medium text-ink hover:border-line-strong"
                          >
                            <span>查看</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : !selectedEvent ? (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 text-center text-[13px] text-muted">
                  <Sparkles className="h-7 w-7 opacity-60" />
                  <span>从左侧选择一条攻击线索，查看原始证据或发起 AI 自动研判。</span>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Selected Event Header */}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded border px-2 py-0.5 text-[12px] font-medium ${
                          SEVERITY_META[selectedEvent.triage?.riskLevel || selectedEvent.severity]
                            .badgeCls
                        }`}
                      >
                        {
                          SEVERITY_META[selectedEvent.triage?.riskLevel || selectedEvent.severity]
                            .label
                        }
                      </span>
                      <h3 className="text-[14.5px] font-semibold text-ink">
                        {selectedEvent.title}
                      </h3>
                    </div>
                    {selectedEvent.mitreTactic && (
                      <div className="mt-1 text-[12px] text-muted">
                        MITRE ATT&amp;CK：{selectedEvent.mitreTactic}
                      </div>
                    )}
                  </div>

                  {/* Action Buttons: 1) Triage via AegisOps  2) Escalate to KubeSight HITL */}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={Boolean(triagingId)}
                      onClick={() => void handleTriage(selectedEvent)}
                      className="ks-tap inline-flex h-9 items-center gap-1.5 rounded-lg bg-cta px-3.5 text-[13px] font-semibold text-cta-fg hover:bg-cta-hover disabled:opacity-55"
                    >
                      {triagingId === selectedEvent.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                      <span>
                        {triagingId === selectedEvent.id
                          ? 'AegisOps AI 研判中...'
                          : selectedEvent.triage
                            ? '重新调用 AegisOps 研判'
                            : '送入 AegisOps AI 自动研判'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onSendToKubeSightAi(
                          buildKubeSightMitigationPrompt(selectedEvent),
                          `安全协同 · ${selectedEvent.title} (${selectedEvent.srcIp})`,
                          'sre-orchestrator',
                        )
                      }
                      className="ks-tap inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-ink hover:border-line-strong hover:bg-chip"
                    >
                      <Bot className="h-4 w-4 text-chart-1" />
                      <span>交由 KubeSight AI 排查 / HITL 止损</span>
                    </button>
                  </div>

                  {/* AI Triage Result Card */}
                  {selectedEvent.triage ? (
                    <div className="space-y-2.5 rounded-xl border border-line bg-well/70 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[12px] font-semibold ${verdictBadgeClass(selectedEvent.triage.verdict)}`}
                          >
                            {selectedEvent.triage.verdict}
                          </span>
                          <span className="text-[12.5px] font-medium tabular-nums text-ink-2">
                            置信度 {selectedEvent.triage.confidence}%
                          </span>
                        </div>
                        <span className="text-[12px] text-muted">
                          {selectedEvent.triage.engine || 'AegisOps Atlas'} ·{' '}
                          {formatRelativeTime(selectedEvent.triage.triagedAt)}
                        </span>
                      </div>

                      <p className="text-[13px] leading-relaxed text-ink">
                        {selectedEvent.triage.summary}
                      </p>

                      {selectedEvent.triage.attackIntent && (
                        <div className="text-[12.5px] text-ink-2">
                          <span className="font-medium text-muted">攻击意图：</span>
                          {selectedEvent.triage.attackIntent}
                        </div>
                      )}

                      {selectedEvent.triage.recommendedActions.length > 0 && (
                        <div>
                          <div className="mb-1 text-[12px] font-medium text-muted">处置建议</div>
                          <ul className="list-disc space-y-1 pl-4 text-[12.5px] text-ink-2">
                            {selectedEvent.triage.recommendedActions.map((act, idx) => (
                              <li key={idx}>{act}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {selectedEvent.triage.k8sMitigationHint && (
                        <div className="rounded-lg border border-info-line/60 bg-info-soft/50 px-3 py-2 text-[12.5px] text-info-ink">
                          <strong>K8s 协同建议（经人工审批）：</strong>
                          {selectedEvent.triage.k8sMitigationHint}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-line-subtle bg-well/50 p-3 text-[12.5px] leading-relaxed text-muted">
                      <div className="font-medium text-ink-2">初步规则研判建议</div>
                      <p className="mt-1">{selectedEvent.suggestion}</p>
                    </div>
                  )}

                  {/* Raw Evidence Samples */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[12px] text-muted">
                      <span>原始取证样本（已隔离不可信数据）</span>
                      <span className="tabular-nums">
                        来源 Pod: {selectedEvent.sourcePod}
                      </span>
                    </div>
                    <pre className="ks-code max-h-[180px] overflow-auto rounded-lg border border-line-subtle bg-code p-3 font-mono text-[12px] leading-relaxed text-ink-2">
                      {(selectedEvent.samples || []).join('\n') || '暂无日志样本'}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
