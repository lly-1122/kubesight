// KubeSight 告警中心与多渠道通知管理页（正在告警 / 静默屏蔽 / 多路径通知 / 模板与投递日志）

import {
  Activity,
  Bell,
  BellOff,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  Eye,
  FileText,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { SYSTEM_NOISE_ALERTS } from '@/config/brand';
import {
  CHANNEL_TYPE_META,
  SILENCE_PRESETS,
  createAlertChannel,
  createAmSilence,
  deleteAlertChannel,
  deleteAlertTemplate,
  expireAmSilence,
  fetchAlertChannels,
  fetchAlertTemplates,
  fetchAmAlerts,
  fetchAmSilences,
  fetchDeliveryLogs,
  formatAlertDuration,
  performAlertAction,
  renderTemplatePreview,
  saveAlertTemplate,
  testAlertChannel,
  updateAlertChannel,
  type AlertChannelInput,
  type AlertChannelItem,
  type AlertTemplateItem,
  type AmSilenceItem,
  type ChannelType,
  type DeliveryLogItem,
  type DeliveryStats24h,
  type EnrichedAmAlert,
} from '@/lib/alertsApi';
import { executePromExplorerQuery, type ExplorerSeries } from '@/lib/metricsExplorerApi';
import { AlertChannelModal } from './AlertChannelModal';
import { ExplorerChart } from './ExplorerChart';

export type AlertsSubTab = 'firing' | 'silences' | 'channels' | 'templates';

interface AlertsCenterPageProps {
  activeCluster: string;
  authUsername: string;
  onOpenCommandCenter: () => void;
  onQuickDiagnose: (agentName: string, prompt: string, title?: string) => void;
  onOpenInMetricsExplorer: (promql: string) => void;
}

const SEV_LABELS: Record<string, string> = {
  critical: '严重',
  warning: '警告',
  info: '提示',
};

function severityBadgeClass(sev: string): string {
  if (sev === 'critical') return 'border-err-line bg-err-soft text-err-ink';
  if (sev === 'warning') return 'border-warn-line bg-warn-soft text-warn-ink';
  return 'border-info-line bg-info-soft text-info-ink';
}

function formatTs(tsSec: number | null | undefined): string {
  if (!tsSec) return '--';
  return new Date(tsSec * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatIso(iso: string | undefined): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function deriveAlertTrendQuery(alert: EnrichedAmAlert): string {
  if (alert.promql) {
    // Strip comparison threshold tail (e.g. `> 0.8`) so trend shows continuous metric curve
    const stripped = alert.promql.replace(/\s*(==|!=|>=|<=|>|<)\s*-?\d+(\.\d+)?\s*$/, '').trim();
    if (stripped) return stripped;
  }
  if (alert.pod && alert.namespace) {
    return `sum(rate(container_cpu_usage_seconds_total{namespace="${alert.namespace}",pod="${alert.pod}",container!=""}[5m]))`;
  }
  return `ALERTS{alertname="${alert.alertname}"}`;
}

export function AlertsCenterPage({
  activeCluster,
  authUsername,
  onOpenCommandCenter,
  onQuickDiagnose,
  onOpenInMetricsExplorer,
}: AlertsCenterPageProps) {
  const [subTab, setSubTab] = useState<AlertsSubTab>('firing');
  const [alerts, setAlerts] = useState<EnrichedAmAlert[]>([]);
  const [silences, setSilences] = useState<AmSilenceItem[]>([]);
  const [channels, setChannels] = useState<AlertChannelItem[]>([]);
  const [envTgConfigured, setEnvTgConfigured] = useState(false);
  const [templates, setTemplates] = useState<AlertTemplateItem[]>([]);
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [stats24h, setStats24h] = useState<DeliveryStats24h>({ total: 0, ok: 0, fail: 0 });
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // Filters for firing alerts
  const [searchText, setSearchText] = useState('');
  const [sevFilter, setSevFilter] = useState<'all' | 'critical' | 'warning' | 'info'>('all');
  const [clusterFilter, setClusterFilter] = useState<'all' | 'current'>('all');
  const [showNoise, setShowNoise] = useState(false);
  const [channelTypeFilter, setChannelTypeFilter] = useState<'all' | ChannelType>('all');

  // Modals & Drawers
  const [silenceTarget, setSilenceTarget] = useState<EnrichedAmAlert | null>(null);
  const [silenceMinutes, setSilenceMinutes] = useState(60);
  const [silenceReason, setSilenceReason] = useState('');
  const [submittingSilence, setSubmittingSilence] = useState(false);

  const [detailAlert, setDetailAlert] = useState<EnrichedAmAlert | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'timeline' | 'labels' | 'silences'>('overview');

  const [trendAlert, setTrendAlert] = useState<EnrichedAmAlert | null>(null);
  const [trendSeries, setTrendSeries] = useState<ExplorerSeries[]>([]);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendQuery, setTrendQuery] = useState('');

  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<AlertChannelItem | null>(null);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);

  const [previewTpl, setPreviewTpl] = useState<AlertTemplateItem | null>(null);
  const [editingTpl, setEditingTpl] = useState<AlertTemplateItem | null>(null);
  const [tplDraft, setTplDraft] = useState<{ name: string; title: string; body: string; format: string; channelType: ChannelType }>({
    name: '',
    title: '',
    body: '',
    format: '自定义',
    channelType: 'webhook',
  });
  const [tplModalOpen, setTplModalOpen] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);

  const showNotice = useCallback((tone: 'ok' | 'err', text: string) => {
    setBanner({ tone, text });
    window.setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [amRes, silRes, chRes, tplRes, logRes] = await Promise.all([
        fetchAmAlerts(),
        fetchAmSilences(),
        fetchAlertChannels(),
        fetchAlertTemplates(),
        fetchDeliveryLogs(60),
      ]);
      if (amRes.ok) {
        setAlerts(amRes.alerts);
        setDetailAlert((prev) =>
          prev ? amRes.alerts.find((a) => a.fingerprint === prev.fingerprint) ?? prev : null,
        );
      }
      if (silRes.ok) setSilences(silRes.silences);
      if (chRes.ok) {
        setChannels(chRes.channels);
        setEnvTgConfigured(chRes.envTelegramConfigured);
      }
      if (tplRes.ok) setTemplates(tplRes.templates);
      if (logRes.ok) {
        setLogs(logRes.logs);
        setStats24h(logRes.stats24h);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      await refreshAll();
      if (!active) return;
    })();
    const id = window.setInterval(() => {
      void refreshAll();
    }, 20000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [refreshAll]);

  const filteredAlerts = useMemo(() => {
    const kw = searchText.trim().toLowerCase();
    return alerts.filter((a) => {
      if (a.state !== 'active') return false;
      if (!showNoise && SYSTEM_NOISE_ALERTS.has(a.alertname)) return false;
      if (sevFilter !== 'all' && a.severity !== sevFilter) return false;
      if (clusterFilter === 'current' && a.cluster !== activeCluster) return false;
      if (kw) {
        const hay = `${a.alertname} ${a.cluster} ${a.namespace} ${a.pod} ${a.summary} ${a.description}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [alerts, searchText, sevFilter, clusterFilter, activeCluster, showNoise]);

  const activeSilences = useMemo(
    () => silences.filter((s) => s.status?.state === 'active'),
    [silences],
  );

  const activeRealAlertCount = useMemo(
    () => alerts.filter((a) => a.state === 'active' && !SYSTEM_NOISE_ALERTS.has(a.alertname)).length,
    [alerts],
  );

  const enabledChannelsCount = useMemo(
    () => channels.filter((c) => c.enabled).length + (envTgConfigured ? 1 : 0),
    [channels, envTgConfigured],
  );

  const filteredChannels = useMemo(
    () =>
      channelTypeFilter === 'all'
        ? channels
        : channels.filter((c) => c.type === channelTypeFilter),
    [channels, channelTypeFilter],
  );

  const handleAlertOp = async (alert: EnrichedAmAlert, action: 'claim' | 'unclaim' | 'ack') => {
    const res = await performAlertAction({
      fingerprint: alert.fingerprint,
      action,
      operator: authUsername || 'admin',
    });
    if (res.ok) {
      const label = action === 'claim' ? '已认领告警' : action === 'ack' ? '已确认告警' : '已取消认领';
      showNotice('ok', `${label}：${alert.alertname}`);
      await refreshAll();
    } else {
      showNotice('err', res.error || '操作失败');
    }
  };

  const handleSubmitSilence = async () => {
    if (!silenceTarget) return;
    setSubmittingSilence(true);
    const matchers = [{ name: 'alertname', value: silenceTarget.alertname, isRegex: false, isEqual: true }];
    if (silenceTarget.namespace) {
      matchers.push({ name: 'namespace', value: silenceTarget.namespace, isRegex: false, isEqual: true });
    }
    if (silenceTarget.pod) {
      matchers.push({ name: 'pod', value: silenceTarget.pod, isRegex: false, isEqual: true });
    }
    const res = await createAmSilence({
      matchers,
      durationMinutes: silenceMinutes,
      comment: silenceReason.trim() || `KubeSight 快捷屏蔽 · ${silenceTarget.alertname}`,
      createdBy: authUsername || 'admin',
      fingerprint: silenceTarget.fingerprint,
    });
    setSubmittingSilence(false);
    if (res.ok) {
      showNotice('ok', `已屏蔽「${silenceTarget.alertname}」，到期后若仍命中将自动恢复告警`);
      setSilenceTarget(null);
      setSilenceReason('');
      await refreshAll();
    } else {
      showNotice('err', res.error || '创建屏蔽规则失败');
    }
  };

  const handleExpireSilence = async (id: string) => {
    const res = await expireAmSilence(id);
    if (res.ok) {
      showNotice('ok', '已取消屏蔽规则');
      await refreshAll();
    } else {
      showNotice('err', res.error || '取消屏蔽失败');
    }
  };

  const handleOpenTrend = async (alert: EnrichedAmAlert) => {
    const q = deriveAlertTrendQuery(alert);
    setTrendAlert(alert);
    setTrendQuery(q);
    setTrendSeries([]);
    setTrendLoading(true);
    const res = await executePromExplorerQuery({
      query: q,
      clusterId: alert.cluster || activeCluster,
      scopeToCluster: !q.includes('cluster='),
      mode: 'range',
      windowMinutes: 1440,
      stepSec: 300,
    });
    setTrendSeries(res.series);
    setTrendLoading(false);
  };

  const handleSaveChannel = async (
    input: AlertChannelInput,
    existingId?: string,
  ): Promise<string | null> => {
    const res = existingId
      ? await updateAlertChannel(existingId, input)
      : await createAlertChannel(input);
    if (!res.ok) return res.error || '保存渠道失败';
    showNotice('ok', existingId ? `已更新通知路径「${input.name}」` : `已新建通知路径「${input.name}」`);
    await refreshAll();
    return null;
  };

  const handleToggleChannel = async (ch: AlertChannelItem) => {
    const res = await updateAlertChannel(ch.id, {
      name: ch.name,
      type: ch.type,
      enabled: !ch.enabled,
      severities: ch.severities,
      clusterFilter: ch.clusterFilter,
      namespaceFilter: ch.namespaceFilter,
      notifyResolved: ch.notifyResolved,
      templateId: ch.templateId,
      config: {},
    });
    if (res.ok) {
      showNotice('ok', ch.enabled ? `已停用「${ch.name}」` : `已启用「${ch.name}」`);
      await refreshAll();
    } else {
      showNotice('err', res.error || '切换状态失败');
    }
  };

  const handleDeleteChannel = async (ch: AlertChannelItem) => {
    const res = await deleteAlertChannel(ch.id);
    if (res.ok) {
      showNotice('ok', `已删除通知路径「${ch.name}」`);
      await refreshAll();
    } else {
      showNotice('err', res.error || '删除失败');
    }
  };

  const handleTestChannel = async (ch: AlertChannelItem) => {
    setTestingChannelId(ch.id);
    const res = await testAlertChannel(ch.id);
    setTestingChannelId(null);
    if (res.ok) {
      showNotice('ok', `测试发送成功：${ch.name} (${res.latencyMs ?? 0}ms · ${res.detail || 'OK'})`);
    } else {
      showNotice('err', `测试发送失败：${res.detail || res.error || '请检查地址与鉴权'}`);
    }
    await refreshAll();
  };

  const openEditTemplate = (tpl: AlertTemplateItem | null, copyFrom?: AlertTemplateItem) => {
    const src = copyFrom ?? tpl;
    setEditingTpl(copyFrom ? null : tpl);
    setTplDraft({
      name: copyFrom ? `${copyFrom.name}（副本）` : src?.name ?? '',
      title: src?.title ?? '【{{severity_cn}}·{{status_cn}}】{{alertname}}',
      body:
        src?.body ??
        '集群：{{cluster}}\n范围：{{namespace}} / {{pod}}\n摘要：{{summary}}\n时间：{{starts_at}}',
      format: src?.format ?? '自定义',
      channelType: src?.channelType ?? 'webhook',
    });
    setTplModalOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTpl(true);
    const res = await saveAlertTemplate(tplDraft, editingTpl?.id);
    setSavingTpl(false);
    if (res.ok) {
      showNotice('ok', editingTpl ? '已更新消息模板' : '已新增消息模板');
      setTplModalOpen(false);
      await refreshAll();
    } else {
      showNotice('err', res.error || '保存模板失败');
    }
  };

  const handleDeleteTemplate = async (tpl: AlertTemplateItem) => {
    const res = await deleteAlertTemplate(tpl.id);
    if (res.ok) {
      showNotice('ok', `已删除模板「${tpl.name}」`);
      await refreshAll();
    } else {
      showNotice('err', res.error || '删除模板失败');
    }
  };

  const handleAiTriageAlert = (alert: EnrichedAmAlert) => {
    const prompt = [
      `请排查当前告警「${alert.alertname}」（级别：${SEV_LABELS[alert.severity] || alert.severity}，集群：${alert.cluster}）。`,
      alert.namespace ? `命名空间：${alert.namespace}` : '',
      alert.pod ? `目标对象：${alert.pod}` : '',
      alert.summary ? `摘要：${alert.summary}` : '',
      alert.description ? `详情：${alert.description}` : '',
      '请先结合 Prometheus 指标与 K8s 事件/状态做只读取证，给出明确根因与处置建议；若需修改集群请发起人工审批。',
    ]
      .filter(Boolean)
      .join('\n');
    onQuickDiagnose('sre-orchestrator', prompt, `排查 · ${alert.alertname}`);
  };

  const deliveryRateText =
    stats24h.total > 0 ? `${Math.round((stats24h.ok / stats24h.total) * 100)}%` : '--';

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-4 py-5 sm:px-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-line-subtle bg-surface px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-info-line bg-info-soft text-info-ink">
            <Bell className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-ink">告警中心与多路径通知</h1>
            <p className="mt-0.5 text-[13px] text-muted">
              实时处置 Alertmanager 告警（认领 / 确认 / 快捷静默 / 24h 波形 / 一键 AI 排障），并集中管理钉钉、企微、飞书、邮件、Telegram 与 Webhook 多通道投递。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenCommandCenter}
            className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-info-line bg-info-soft px-3 py-2 text-sm font-medium text-info-ink hover:opacity-90"
          >
            <Radio className="h-4 w-4" />
            监控指挥大屏
          </button>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink-2 hover:bg-chip hover:text-ink"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingChannel(null);
              setChannelModalOpen(true);
            }}
            className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-2 text-sm font-medium text-cta-fg hover:bg-cta-hover"
          >
            <Plus className="h-4 w-4" />
            新建通知路径
          </button>
        </div>
      </div>

      {/* Status Notice Banner */}
      {banner && (
        <div
          className={`animate-fade-in flex items-center justify-between rounded-xl border px-4 py-2.5 text-[13px] ${
            banner.tone === 'ok'
              ? 'border-ok-line bg-ok-soft text-ok-ink'
              : 'border-err-line bg-err-soft text-err-ink'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="p-0.5 opacity-80 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line-subtle bg-surface px-4 py-3.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>正在告警</span>
            <Bell className="h-3.5 w-3.5 text-err" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tabular-nums text-ink">{activeRealAlertCount}</span>
            <span className="text-xs text-muted">
              待认领 {alerts.filter((a) => a.state === 'active' && !a.claimedBy && !SYSTEM_NOISE_ALERTS.has(a.alertname)).length} 条
            </span>
          </div>
        </div>
        <div className="rounded-2xl border border-line-subtle bg-surface px-4 py-3.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>生效屏蔽规则</span>
            <ShieldOff className="h-3.5 w-3.5 text-warn" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tabular-nums text-ink">{activeSilences.length}</span>
            <span className="text-xs text-muted">Alertmanager 实时同步</span>
          </div>
        </div>
        <div className="rounded-2xl border border-line-subtle bg-surface px-4 py-3.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>已启用通知路径</span>
            <Send className="h-3.5 w-3.5 text-info" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tabular-nums text-ink">{enabledChannelsCount}</span>
            <span className="text-xs text-muted">共配置 {channels.length} 条自定义路径</span>
          </div>
        </div>
        <div className="rounded-2xl border border-line-subtle bg-surface px-4 py-3.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>24h 投递成功率</span>
            <CheckCircle2 className="h-3.5 w-3.5 text-ok" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tabular-nums text-ink">{deliveryRateText}</span>
            <span className="text-xs tabular-nums text-muted">
              成功 {stats24h.ok} / 失败 {stats24h.fail}
            </span>
          </div>
        </div>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line-subtle pb-2.5">
        {(
          [
            { id: 'firing', label: '正在告警', count: activeRealAlertCount, icon: Bell },
            { id: 'silences', label: '屏蔽静默', count: activeSilences.length, icon: BellOff },
            { id: 'channels', label: '多渠道告警路径', count: channels.length, icon: Send },
            { id: 'templates', label: '消息模板与投递日志', count: templates.length, icon: FileText },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`ks-tap inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'bg-cta text-cta-fg'
                  : 'text-ink-2 hover:bg-chip hover:text-ink'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-px text-xs tabular-nums ${
                  active ? 'bg-white/20 text-cta-fg' : 'bg-chip text-muted'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ==================== TAB 1: FIRING ALERTS ==================== */}
      {subTab === 'firing' && (
        <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜索告警名、集群、命名空间或 Pod..."
                className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-9 pr-3 text-sm text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={sevFilter}
                onChange={(e) => setSevFilter(e.target.value as typeof sevFilter)}
                className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink focus:outline-none"
              >
                <option value="all">全部级别</option>
                <option value="critical">严重 (Critical)</option>
                <option value="warning">警告 (Warning)</option>
                <option value="info">提示 (Info)</option>
              </select>

              <select
                value={clusterFilter}
                onChange={(e) => setClusterFilter(e.target.value as typeof clusterFilter)}
                className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink focus:outline-none"
              >
                <option value="all">全部集群</option>
                <option value="current">仅当前集群 ({activeCluster})</option>
              </select>

              <label className="flex items-center gap-1.5 rounded-lg border border-line-subtle bg-well px-2.5 py-1.5 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={showNoise}
                  onChange={(e) => setShowNoise(e.target.checked)}
                />
                显示系统自检告警
              </label>
            </div>
          </div>

          {filteredAlerts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-subtle bg-well/50 py-14 text-center">
              <ShieldCheck className="h-9 w-9 text-ok" />
              <div className="mt-2.5 text-sm font-medium text-ink">当前无匹配的活动告警</div>
              <div className="mt-1 text-xs text-muted">
                系统平稳运行中；如需测试告警流转与多渠道通知，可前往「多渠道告警路径」点击测试发送，或在左侧栏启动故障演练沙盒。
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-line-subtle text-xs text-muted">
                    <th className="whitespace-nowrap py-2.5 pr-2 font-medium">级别</th>
                    <th className="py-2.5 pr-2 font-medium">告警规则与摘要</th>
                    <th className="whitespace-nowrap py-2.5 pr-2 font-medium">集群 / 对象</th>
                    <th className="whitespace-nowrap py-2.5 pr-2 font-medium">持续</th>
                    <th className="hidden whitespace-nowrap py-2.5 pr-2 font-medium xl:table-cell">认领状态</th>
                    <th className="whitespace-nowrap py-2.5 text-right font-medium">处置操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {filteredAlerts.map((al) => (
                    <tr key={al.fingerprint || `${al.alertname}-${al.pod}`} className="hover:bg-surface-hover">
                      <td className="whitespace-nowrap py-3 pr-2 align-middle">
                        <span
                          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${severityBadgeClass(al.severity)}`}
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                          {SEV_LABELS[al.severity] || al.severity}
                        </span>
                      </td>
                      <td className="max-w-[200px] py-3 pr-2 align-middle xl:max-w-[260px]">
                        <div className="truncate font-medium text-ink">{al.alertname}</div>
                        <div className="mt-0.5 truncate text-xs text-muted">
                          {al.summary || al.description || '无附加描述'}
                        </div>
                      </td>
                      <td className="max-w-[150px] py-3 pr-2 align-middle xl:max-w-[210px]">
                        <div className="flex items-center gap-1.5">
                          <span className="shrink-0 rounded border border-line-subtle bg-well px-1.5 py-px text-xs text-ink-2">
                            {al.cluster}
                          </span>
                          <span className="truncate text-xs text-ink-2">
                            {al.namespace || 'cluster'}
                            {al.pod ? ` / ${al.pod}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap py-3 pr-2 align-middle tabular-nums text-xs text-ink-2">
                        {formatAlertDuration(al.startsAt)}
                      </td>
                      <td className="hidden whitespace-nowrap py-3 pr-2 align-middle text-xs xl:table-cell">
                        {al.ackedBy ? (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-ok-line bg-ok-soft px-2 py-0.5 text-ok-ink">
                            <Check className="h-3 w-3" />
                            {al.ackedBy} 已确认
                          </span>
                        ) : al.claimedBy ? (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-info-line bg-info-soft px-2 py-0.5 text-info-ink">
                            <UserCheck className="h-3 w-3" />
                            {al.claimedBy}
                          </span>
                        ) : (
                          <span className="text-muted">未认领</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-3 text-right align-middle">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleAlertOp(al, al.claimedBy ? 'unclaim' : 'claim')}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-info-line bg-info-soft px-2 py-1 text-xs font-medium text-info-ink hover:opacity-90"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            {al.claimedBy ? '释放' : '认领'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSilenceTarget(al);
                              setSilenceMinutes(60);
                              setSilenceReason('');
                            }}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-warn-line bg-warn-soft px-2 py-1 text-xs font-medium text-warn-ink hover:opacity-90"
                          >
                            <BellOff className="h-3.5 w-3.5" />
                            屏蔽
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleOpenTrend(al)}
                            title="查看最近 24 小时指标波形"
                            className="ks-tap inline-flex items-center justify-center rounded-lg border border-line bg-surface p-1.5 text-ink-2 hover:bg-chip hover:text-ink"
                          >
                            <Activity className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDetailAlert(al);
                              setDetailTab('overview');
                            }}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            详情
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAiTriageAlert(al)}
                            title="一键交给 AI 排障取证"
                            className="ks-tap inline-flex items-center gap-1 rounded-lg bg-cta px-2 py-1 text-xs font-medium text-cta-fg hover:bg-cta-hover"
                          >
                            <Bot className="h-3.5 w-3.5" />
                            AI 排障
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: SILENCES ==================== */}
      {subTab === 'silences' && (
        <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-ink">Alertmanager 静默屏蔽规则</h2>
              <p className="text-xs text-muted">
                屏蔽期间告警不会继续发送通知；到期后若指标依然命中，将自动恢复为活动告警。
              </p>
            </div>
          </div>

          {silences.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-subtle bg-well/50 py-12 text-center text-sm text-muted">
              当前暂无静默屏蔽规则。你可以在「正在告警」列表中对任意告警点击「屏蔽」。
            </div>
          ) : (
            <div className="space-y-2.5">
              {silences.map((s) => {
                const isActive = s.status?.state === 'active';
                return (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-subtle bg-well/60 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
                            isActive
                              ? 'border-warn-line bg-warn-soft text-warn-ink'
                              : 'border-line-subtle bg-surface text-muted'
                          }`}
                        >
                          {isActive ? '生效中' : '已过期'}
                        </span>
                        <span className="text-sm font-medium text-ink">
                          {s.comment || '未填写屏蔽原因'}
                        </span>
                        <span className="text-xs text-muted">创建人：{s.createdBy || 'admin'}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(s.matchers || []).map((m, idx) => (
                          <span
                            key={idx}
                            className="ks-code rounded-md border border-line-subtle bg-surface px-2 py-0.5 text-xs text-ink-2"
                          >
                            {m.name}
                            {m.isRegex ? '=~' : '='}
                            &quot;{m.value}&quot;
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center gap-3 text-xs tabular-nums text-muted">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5" />
                          {formatIso(s.startsAt)} → {formatIso(s.endsAt)}
                        </span>
                      </div>
                    </div>

                    {isActive && (
                      <button
                        type="button"
                        onClick={() => void handleExpireSilence(s.id)}
                        className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-err-line bg-err-soft px-3 py-1.5 text-xs font-medium text-err-ink hover:opacity-90"
                      >
                        <X className="h-3.5 w-3.5" />
                        取消屏蔽
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: MULTI-CHANNEL ROUTES ==================== */}
      {subTab === 'channels' && (
        <div className="space-y-4 rounded-2xl border border-line-subtle bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: '全部类型' },
                  { id: 'dingtalk', label: '钉钉' },
                  { id: 'wecom', label: '企业微信' },
                  { id: 'feishu', label: '飞书' },
                  { id: 'email', label: '邮件' },
                  { id: 'telegram', label: 'Telegram' },
                  { id: 'webhook', label: 'Webhook' },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setChannelTypeFilter(chip.id)}
                  className={`ks-tap rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                    channelTypeFilter === chip.id
                      ? 'border-info-line bg-info-soft text-info-ink'
                      : 'border-line-subtle bg-canvas text-ink-2 hover:border-line-strong'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {envTgConfigured && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-ok-line bg-ok-soft px-3 py-1 text-xs text-ok-ink">
                <CheckCircle2 className="h-3.5 w-3.5" />
                集群默认 Telegram Secret 已接通
              </span>
            )}
          </div>

          {filteredChannels.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-subtle bg-well/50 py-14 text-center">
              <Send className="h-8 w-8 text-muted" />
              <div className="mt-2.5 text-sm font-medium text-ink">
                {channels.length === 0 ? '尚未配置自定义多渠道告警路径' : '该分类下暂无告警路径'}
              </div>
              <div className="mt-1 max-w-md text-xs text-muted">
                支持同时向钉钉机器人、企业微信、飞书交互卡片、邮件 SMTP、Telegram 及通用 Webhook 分发告警，按级别/集群精准路由，并可一键真实测试发送。
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingChannel(null);
                  setChannelModalOpen(true);
                }}
                className="ks-tap mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-2 text-sm font-medium text-cta-fg hover:bg-cta-hover"
              >
                <Plus className="h-4 w-4" />
                添加第一条告警路径
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-line-subtle text-xs text-muted">
                    <th className="py-2.5 pr-3 font-medium">渠道名称与目标</th>
                    <th className="py-2.5 pr-3 font-medium">类型</th>
                    <th className="py-2.5 pr-3 font-medium">路由规则</th>
                    <th className="py-2.5 pr-3 font-medium">最近测试</th>
                    <th className="py-2.5 pr-3 font-medium">状态</th>
                    <th className="py-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {filteredChannels.map((ch) => {
                    const meta = CHANNEL_TYPE_META[ch.type];
                    const tplName =
                      templates.find((t) => t.id === ch.templateId)?.name || ch.templateId;
                    const testing = testingChannelId === ch.id;
                    return (
                      <tr key={ch.id} className="hover:bg-surface-hover">
                        <td className="py-3 pr-3 align-middle">
                          <div className="font-medium text-ink">{ch.name}</div>
                          <div className="mt-0.5 text-xs text-muted">
                            模板：{tplName}
                            {ch.config.webhookUrlPreview ? ` · ${ch.config.webhookUrlPreview}` : ''}
                            {ch.config.smtpHost ? ` · ${ch.config.smtpHost}:${ch.config.smtpPort}` : ''}
                            {ch.config.chatId ? ` · Chat ${ch.config.chatId}` : ''}
                          </div>
                        </td>
                        <td className="whitespace-nowrap py-3 pr-3 align-middle">
                          <span className="whitespace-nowrap rounded-full border border-info-line bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info-ink">
                            {meta.shortLabel}
                          </span>
                        </td>
                        <td className="py-3 pr-3 align-middle">
                          <div className="flex flex-wrap gap-1">
                            {ch.severities.map((s) => (
                              <span
                                key={s}
                                className={`whitespace-nowrap rounded border px-1.5 py-px text-xs ${severityBadgeClass(s)}`}
                              >
                                {SEV_LABELS[s] || s}
                              </span>
                            ))}
                            {ch.clusterFilter && (
                              <span className="rounded border border-line-subtle bg-well px-1.5 py-px text-xs text-ink-2">
                                集群:{ch.clusterFilter}
                              </span>
                            )}
                            {ch.namespaceFilter && (
                              <span className="rounded border border-line-subtle bg-well px-1.5 py-px text-xs text-ink-2">
                                NS:{ch.namespaceFilter}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="max-w-[220px] py-3 pr-3 align-middle text-xs">
                          {ch.lastTestAt ? (
                            <div>
                              <span
                                className={
                                  ch.lastTestOk ? 'font-medium text-ok-ink' : 'font-medium text-err-ink'
                                }
                              >
                                {ch.lastTestOk ? '通过' : '失败'}
                              </span>
                              <span className="ml-1.5 tabular-nums text-muted">
                                {formatTs(ch.lastTestAt)}
                              </span>
                              {!ch.lastTestOk && ch.lastTestMessage && (
                                <div
                                  title={ch.lastTestMessage}
                                  className="mt-0.5 truncate text-err-ink/90"
                                >
                                  {ch.lastTestMessage}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted">尚未测试</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap py-3 pr-3 align-middle">
                          <button
                            type="button"
                            onClick={() => void handleToggleChannel(ch)}
                            className={`ks-tap whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                              ch.enabled
                                ? 'border-ok-line bg-ok-soft text-ok-ink'
                                : 'border-line-subtle bg-well text-muted'
                            }`}
                          >
                            {ch.enabled ? '已启用' : '已停用'}
                          </button>
                        </td>
                        <td className="whitespace-nowrap py-3 text-right align-middle">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={testing}
                              onClick={() => void handleTestChannel(ch)}
                              className="ks-tap inline-flex items-center gap-1 rounded-lg border border-ok-line bg-ok-soft px-2.5 py-1 text-xs font-medium text-ok-ink hover:opacity-90 disabled:opacity-60"
                            >
                              {testing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              测试发送
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingChannel(ch);
                                setChannelModalOpen(true);
                              }}
                              className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              编辑
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteChannel(ch)}
                              className="ks-tap inline-flex items-center gap-1 rounded-lg border border-err-line bg-err-soft px-2.5 py-1 text-xs text-err-ink hover:opacity-90"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 4: TEMPLATES & DELIVERY LOGS ==================== */}
      {subTab === 'templates' && (
        <div className="space-y-5">
          {/* Templates Card */}
          <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-ink">告警消息模板</h2>
                <p className="text-xs text-muted">
                  按渠道类型与消息格式复用告警文案，支持变量替换（{'{{alertname}}'}、{'{{cluster}}'}、{'{{namespace}}'}、{'{{pod}}'}、{'{{summary}}'} 等）。
                </p>
              </div>
              <button
                type="button"
                onClick={() => openEditTemplate(null)}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-chip"
              >
                <Plus className="h-3.5 w-3.5" />
                新增模板
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-line-subtle text-xs text-muted">
                    <th className="py-2 pr-3 font-medium">模板名称</th>
                    <th className="py-2 pr-3 font-medium">适用渠道</th>
                    <th className="py-2 pr-3 font-medium">消息格式</th>
                    <th className="py-2 pr-3 font-medium">标题预览</th>
                    <th className="py-2 pr-3 font-medium">来源</th>
                    <th className="py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {templates.map((tpl) => (
                    <tr key={tpl.id} className="hover:bg-surface-hover">
                      <td className="py-2.5 pr-3 font-medium text-ink">{tpl.name}</td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded-full border border-info-line bg-info-soft px-2 py-0.5 text-xs text-info-ink">
                          {CHANNEL_TYPE_META[tpl.channelType]?.shortLabel || tpl.channelType}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-ink-2">{tpl.format}</td>
                      <td className="max-w-[260px] truncate py-2.5 pr-3 text-xs text-muted">
                        {renderTemplatePreview(tpl.title)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="rounded border border-line-subtle bg-well px-2 py-0.5 text-xs text-muted">
                          {tpl.builtin ? '内置' : '自定义'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewTpl(tpl)}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            预览
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditTemplate(null, tpl)}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            复制
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditTemplate(tpl)}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            编辑
                          </button>
                          {!tpl.builtin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteTemplate(tpl)}
                              className="ks-tap inline-flex items-center gap-1 rounded-lg border border-err-line bg-err-soft px-2 py-1 text-xs text-err-ink"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              删除
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Delivery Audit Log Card */}
          <div className="space-y-3 rounded-2xl border border-line-subtle bg-surface p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">近期告警投递审计日志</h2>
              <span className="text-xs tabular-nums text-muted">最近 {logs.length} 条记录</span>
            </div>

            {logs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line-subtle bg-well/50 py-10 text-center text-xs text-muted">
                暂无投递日志。在「多渠道告警路径」中点击「测试发送」或触发真实告警后，将在此记录每次投递结果与耗时。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line-subtle text-muted">
                      <th className="py-2 pr-3 font-medium">时间</th>
                      <th className="py-2 pr-3 font-medium">渠道</th>
                      <th className="py-2 pr-3 font-medium">告警与集群</th>
                      <th className="py-2 pr-3 font-medium">类型</th>
                      <th className="py-2 pr-3 font-medium">耗时</th>
                      <th className="py-2 font-medium">投递结果</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {logs.slice(0, 30).map((item) => (
                      <tr key={item.id} className="hover:bg-surface-hover">
                        <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-muted">
                          {formatTs(item.timestamp)}
                        </td>
                        <td className="py-2 pr-3 font-medium text-ink">
                          {item.channelName}{' '}
                          <span className="text-muted">
                            ({CHANNEL_TYPE_META[item.channelType]?.shortLabel || item.channelType})
                          </span>
                        </td>
                        <td className="py-2 pr-3 text-ink-2">
                          {item.alertname} <span className="text-muted">· {item.cluster}</span>
                        </td>
                        <td className="py-2 pr-3">
                          <span className="rounded bg-well px-1.5 py-0.5 text-ink-2">
                            {item.status === 'test'
                              ? '连通测试'
                              : item.status === 'resolved'
                                ? '恢复通知'
                                : '告警触发'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-muted">
                          {item.latencyMs}ms
                        </td>
                        <td className="max-w-[260px] truncate py-2">
                          <span
                            className={`mr-1.5 inline-flex rounded-full px-2 py-px font-medium ${
                              item.ok ? 'bg-ok-soft text-ok-ink' : 'bg-err-soft text-err-ink'
                            }`}
                          >
                            {item.ok ? '成功' : '失败'}
                          </span>
                          <span className="text-muted">{item.detail}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== QUICK SILENCE MODAL ==================== */}
      {silenceTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={() => setSilenceTarget(null)}
        >
          <div
            className="ks-pop w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-ink">屏蔽告警</h3>
                <p className="mt-0.5 text-xs text-muted">
                  屏蔽期间该告警不会再发送通知；到期后若仍然命中，会重新进入正在告警。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSilenceTarget(null)}
                className="rounded-lg p-1 text-muted hover:bg-chip hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-line-subtle bg-well px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs font-medium ${severityBadgeClass(silenceTarget.severity)}`}
                >
                  {SEV_LABELS[silenceTarget.severity] || silenceTarget.severity}
                </span>
                <span className="truncate text-sm font-medium text-ink">
                  {silenceTarget.alertname}
                </span>
              </div>
              <div className="mt-1 text-xs text-muted">
                {silenceTarget.cluster} / {silenceTarget.namespace || 'cluster'}
                {silenceTarget.pod ? ` / ${silenceTarget.pod}` : ''} · 已持续{' '}
                {formatAlertDuration(silenceTarget.startsAt)}
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-ink-2">屏蔽原因</label>
                <input
                  type="text"
                  value={silenceReason}
                  onChange={(e) => setSilenceReason(e.target.value)}
                  placeholder="例如：计划内变更 / 已知抖动，可留空"
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-2 block text-xs font-medium text-ink-2">屏蔽时长</label>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {SILENCE_PRESETS.map((preset) => {
                    const selected = silenceMinutes === preset.minutes;
                    const toneCls = selected
                      ? 'border-cta bg-cta text-cta-fg'
                      : preset.tone === 'info'
                        ? 'border-info-line bg-info-soft text-info-ink hover:opacity-90'
                        : preset.tone === 'warn'
                          ? 'border-warn-line bg-warn-soft text-warn-ink hover:opacity-90'
                          : 'border-err-line bg-err-soft text-err-ink hover:opacity-90';
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setSilenceMinutes(preset.minutes)}
                        className={`ks-tap rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${toneCls}`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSilenceTarget(null)}
                className="ks-tap rounded-lg border border-line bg-surface px-4 py-2 text-sm text-ink-2 hover:bg-chip"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingSilence}
                onClick={() => void handleSubmitSilence()}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-warn-line bg-warn-soft px-4 py-2 text-sm font-medium text-warn-ink hover:opacity-90 disabled:opacity-60"
              >
                {submittingSilence && <Loader2 className="h-4 w-4 animate-spin" />}
                确认屏蔽
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 24H TREND MODAL ==================== */}
      {trendAlert && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={() => setTrendAlert(null)}
        >
          <div
            className="ks-pop w-full max-w-3xl rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-ink">最近 24 小时指标趋势</h3>
                <p className="mt-0.5 text-xs text-muted">
                  {trendAlert.alertname} · {trendAlert.cluster} / {trendAlert.namespace || 'cluster'}
                  {trendAlert.pod ? ` / ${trendAlert.pod}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const q = trendQuery;
                    setTrendAlert(null);
                    onOpenInMetricsExplorer(q);
                  }}
                  className="ks-tap rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-2 hover:bg-chip hover:text-ink"
                >
                  在查询台打开 →
                </button>
                <button
                  type="button"
                  onClick={() => setTrendAlert(null)}
                  className="rounded-lg p-1 text-muted hover:bg-chip hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-3 rounded-lg border border-line-subtle bg-code px-3 py-2 text-xs text-ink-2">
              <code className="break-all">{trendQuery}</code>
            </div>

            <div className="mt-4">
              {trendLoading ? (
                <div className="flex h-[260px] items-center justify-center gap-2 text-sm text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在从 Prometheus 查询 24 小时序列…
                </div>
              ) : (
                <ExplorerChart
                  series={trendSeries}
                  chartType="area"
                  height={260}
                  emptyText="该规则表达式在过去 24 小时内暂无返回时序数据"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== ALERT DETAIL DRAWER ==================== */}
      {detailAlert && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
          onClick={() => setDetailAlert(null)}
        >
          <div
            className="flex h-full w-full max-w-xl flex-col border-l border-line bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="border-b border-line-subtle px-5 py-4">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-medium ${severityBadgeClass(detailAlert.severity)}`}
                    >
                      {SEV_LABELS[detailAlert.severity] || detailAlert.severity}
                    </span>
                    <span className="rounded-full border border-err-line bg-err-soft px-2 py-0.5 text-xs text-err-ink">
                      {detailAlert.state === 'active' ? '告警中' : '已抑制'}
                    </span>
                    <span className="rounded-full border border-ok-line bg-ok-soft px-2 py-0.5 text-xs text-ok-ink">
                      集群 {detailAlert.cluster}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-ink">{detailAlert.alertname}</h3>
                  <p className="text-xs text-muted">
                    {detailAlert.namespace || 'cluster'}
                    {detailAlert.pod ? ` / ${detailAlert.pod}` : ''} · 持续{' '}
                    {formatAlertDuration(detailAlert.startsAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailAlert(null)}
                  className="rounded-lg p-1.5 text-muted hover:bg-chip hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Drawer Sub-tabs */}
              <div className="mt-4 flex gap-4 border-b border-line-subtle -mb-4">
                {(
                  [
                    { id: 'overview', label: '概览' },
                    { id: 'timeline', label: '时间线' },
                    { id: 'labels', label: '标签' },
                    { id: 'silences', label: '屏蔽线' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDetailTab(t.id)}
                    className={`border-b-2 pb-2.5 text-[13px] font-medium transition-colors ${
                      detailTab === t.id
                        ? 'border-info text-info-ink'
                        : 'border-transparent text-muted hover:text-ink'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[13px]">
              {detailTab === 'overview' && (
                <>
                  <dl className="divide-y divide-line-subtle rounded-xl border border-line-subtle bg-well/40 px-3.5">
                    {[
                      ['告警规则', detailAlert.alertname],
                      ['所属集群', detailAlert.cluster],
                      ['对象范围', `${detailAlert.namespace || 'cluster'}${detailAlert.pod ? ` / ${detailAlert.pod}` : ''}`],
                      ['首次触发', formatIso(detailAlert.startsAt)],
                      ['最近更新', formatIso(detailAlert.updatedAt)],
                      ['认领人', detailAlert.claimedBy || '未认领'],
                      ['确认人', detailAlert.ackedBy || '未确认'],
                      ['告警指纹', detailAlert.fingerprint || '--'],
                    ].map(([k, v]) => (
                      <div key={k} className="grid grid-cols-3 gap-2 py-2.5">
                        <dt className="text-xs text-muted">{k}</dt>
                        <dd className="col-span-2 break-all text-[13px] text-ink">{v}</dd>
                      </div>
                    ))}
                  </dl>

                  {(detailAlert.summary || detailAlert.description) && (
                    <div className="rounded-xl border border-line-subtle bg-well/40 p-3.5">
                      <div className="mb-1 text-xs font-medium text-muted">告警描述</div>
                      <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-ink">
                        {detailAlert.description || detailAlert.summary}
                      </div>
                    </div>
                  )}

                  {detailAlert.promql && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted">PROMQL 表达式</span>
                        <button
                          type="button"
                          onClick={() => {
                            const q = detailAlert.promql;
                            setDetailAlert(null);
                            onOpenInMetricsExplorer(q);
                          }}
                          className="text-xs font-medium text-info-ink hover:underline"
                        >
                          在表达式查询台调试 →
                        </button>
                      </div>
                      <pre className="ks-code overflow-x-auto rounded-xl border border-line-subtle bg-code p-3 text-xs text-ink">
                        {detailAlert.promql}
                      </pre>
                    </div>
                  )}
                </>
              )}

              {detailTab === 'timeline' && (
                <div className="space-y-3">
                  {detailAlert.timeline.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line-subtle py-8 text-center text-xs text-muted">
                      尚无人工认领或屏蔽处置记录，首次触发于 {formatIso(detailAlert.startsAt)}。
                    </div>
                  ) : (
                    detailAlert.timeline.map((ev, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-3 rounded-xl border border-line-subtle bg-well/50 px-3.5 py-2.5"
                      >
                        <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-info" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] text-ink">{ev.detail}</div>
                          <div className="mt-0.5 text-xs tabular-nums text-muted">
                            {ev.actor} · {formatTs(ev.at)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === 'labels' && (
                <div className="space-y-3">
                  <div className="text-xs font-medium text-muted">Labels</div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(detailAlert.labels || {}).map(([k, v]) => (
                      <span
                        key={k}
                        className="ks-code rounded-lg border border-line-subtle bg-well px-2.5 py-1 text-xs text-ink"
                      >
                        <span className="text-muted">{k}=</span>
                        {v}
                      </span>
                    ))}
                  </div>
                  {Object.keys(detailAlert.annotations || {}).length > 0 && (
                    <>
                      <div className="pt-2 text-xs font-medium text-muted">Annotations</div>
                      <div className="space-y-2">
                        {Object.entries(detailAlert.annotations).map(([k, v]) => (
                          <div key={k} className="rounded-xl border border-line-subtle bg-well/50 p-3">
                            <div className="text-xs font-medium text-muted">{k}</div>
                            <div className="mt-1 whitespace-pre-wrap text-xs text-ink">{v}</div>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {detailTab === 'silences' && (
                <div className="space-y-2.5">
                  {detailAlert.silencedBy.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line-subtle py-8 text-center text-xs text-muted">
                      当前告警未被任何静默规则命中。可点击下方「屏蔽」按钮快速静默。
                    </div>
                  ) : (
                    detailAlert.silencedBy.map((sid) => {
                      const found = silences.find((s) => s.id === sid);
                      return (
                        <div key={sid} className="rounded-xl border border-warn-line bg-warn-soft p-3 text-xs text-warn-ink">
                          <div className="font-medium">静默 ID：{sid}</div>
                          {found && (
                            <div className="mt-1">
                              原因：{found.comment} · 截止：{formatIso(found.endsAt)}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Drawer Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle px-5 py-3.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAlertOp(detailAlert, detailAlert.claimedBy ? 'unclaim' : 'claim')}
                  className="ks-tap rounded-lg border border-info-line bg-info-soft px-3 py-1.5 text-xs font-medium text-info-ink"
                >
                  {detailAlert.claimedBy ? '取消认领' : '认领'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleAlertOp(detailAlert, 'ack')}
                  className="ks-tap rounded-lg border border-ok-line bg-ok-soft px-3 py-1.5 text-xs font-medium text-ok-ink"
                >
                  确认
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSilenceTarget(detailAlert);
                    setSilenceMinutes(60);
                  }}
                  className="ks-tap rounded-lg border border-warn-line bg-warn-soft px-3 py-1.5 text-xs font-medium text-warn-ink"
                >
                  屏蔽
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = detailAlert;
                  setDetailAlert(null);
                  handleAiTriageAlert(target);
                }}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-1.5 text-xs font-medium text-cta-fg hover:bg-cta-hover"
              >
                <Sparkles className="h-3.5 w-3.5" />
                一键交给 AI 排障
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TEMPLATE PREVIEW MODAL ==================== */}
      {previewTpl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={() => setPreviewTpl(null)}
        >
          <div
            className="ks-pop w-full max-w-xl rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-ink">模板渲染预览 · {previewTpl.name}</h3>
              <button
                type="button"
                onClick={() => setPreviewTpl(null)}
                className="rounded-lg p-1 text-muted hover:bg-chip hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div className="rounded-xl border border-line-subtle bg-well p-3">
                <div className="text-xs text-muted">渲染标题</div>
                <div className="mt-1 text-sm font-semibold text-ink">
                  {renderTemplatePreview(previewTpl.title)}
                </div>
              </div>
              <div className="rounded-xl border border-line-subtle bg-well p-3">
                <div className="text-xs text-muted">渲染正文</div>
                <pre className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">
                  {renderTemplatePreview(previewTpl.body)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TEMPLATE EDITOR MODAL ==================== */}
      {tplModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={() => setTplModalOpen(false)}
        >
          <form
            onSubmit={handleSaveTemplate}
            className="ks-pop w-full max-w-xl rounded-2xl border border-line bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-ink">
                {editingTpl ? `编辑模板 · ${editingTpl.name}` : '新增告警消息模板'}
              </h3>
              <button
                type="button"
                onClick={() => setTplModalOpen(false)}
                className="rounded-lg p-1 text-muted hover:bg-chip hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-2">模板名称 *</label>
                  <input
                    type="text"
                    required
                    value={tplDraft.name}
                    onChange={(e) => setTplDraft((p) => ({ ...p, name: e.target.value }))}
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-sm text-ink focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-2">适用渠道</label>
                  <select
                    value={tplDraft.channelType}
                    onChange={(e) =>
                      setTplDraft((p) => ({ ...p, channelType: e.target.value as ChannelType }))
                    }
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-sm text-ink focus:outline-none"
                  >
                    {(Object.keys(CHANNEL_TYPE_META) as ChannelType[]).map((ct) => (
                      <option key={ct} value={ct}>
                        {CHANNEL_TYPE_META[ct].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">标题模板 *</label>
                <input
                  type="text"
                  required
                  value={tplDraft.title}
                  onChange={(e) => setTplDraft((p) => ({ ...p, title: e.target.value }))}
                  className="ks-code w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">正文模板 *</label>
                <textarea
                  required
                  rows={6}
                  value={tplDraft.body}
                  onChange={(e) => setTplDraft((p) => ({ ...p, body: e.target.value }))}
                  className="ks-code w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:outline-none"
                />
                <p className="mt-1 text-xs text-muted">
                  可用变量：{'{{status_cn}} {{severity_cn}} {{alertname}} {{cluster}} {{namespace}} {{pod}} {{summary}} {{description}} {{starts_at}} {{url}}'}
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTplModalOpen(false)}
                className="ks-tap rounded-lg border border-line bg-surface px-4 py-2 text-sm text-ink-2 hover:bg-chip"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingTpl}
                className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-4 py-2 text-sm font-medium text-cta-fg hover:bg-cta-hover disabled:opacity-60"
              >
                {savingTpl && <Loader2 className="h-4 w-4 animate-spin" />}
                保存模板
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== CHANNEL EDITOR MODAL ==================== */}
      <AlertChannelModal
        open={channelModalOpen}
        editing={editingChannel}
        templates={templates}
        onClose={() => {
          setChannelModalOpen(false);
          setEditingChannel(null);
        }}
        onSave={handleSaveChannel}
      />
    </div>
  );
}
