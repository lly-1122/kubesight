import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Code2,
  Gauge,
  Hash,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  BUILTIN_WIDGET_CATALOG,
  PRESET_METRIC_CATALOG,
  type MetricWidgetDefinition,
} from '@/lib/dashboardConfig';
import {
  evaluateThreshold,
  formatMetricValue,
  runPromWidgetQuery,
  type MetricScope,
  type MetricVizType,
  type PromWidgetResult,
} from '@/lib/promCustomApi';
import type { NodeTelemetryItem, TimeRangeMinutes } from '@/types/kagent';

interface WidgetLibraryDrawerProps {
  open: boolean;
  onClose: () => void;
  activeWidgetIds: Set<string>;
  customWidgets: MetricWidgetDefinition[];
  editingWidget: MetricWidgetDefinition | null;
  namespace: string;
  selectedNode?: Pick<NodeTelemetryItem, 'nodeName' | 'internalIP' | 'instance'> | null;
  timeWindow: TimeRangeMinutes;
  onAddWidget: (widgetId: string) => void;
  onRemoveWidget: (widgetId: string) => void;
  onSaveCustomWidget: (widget: MetricWidgetDefinition, addToCurrentView: boolean) => void;
  onDeleteCustomWidget: (widgetId: string) => void;
}

type DrawerTab = 'builtin' | 'preset' | 'custom';

const VIZ_LABELS: Record<MetricVizType, string> = {
  stat: '大字数值',
  timeseries: '时序折线',
  top: 'Top 排行',
  kagent_pods: '组件双指标',
};

const QUICK_UNITS = ['', '%', '个', '次', 'm', 'MiB', 'GiB', 'KB/s', 'bytes'];

export function WidgetLibraryDrawer({
  open,
  onClose,
  activeWidgetIds,
  customWidgets,
  editingWidget,
  namespace,
  selectedNode = null,
  timeWindow,
  onAddWidget,
  onRemoveWidget,
  onSaveCustomWidget,
  onDeleteCustomWidget,
}: WidgetLibraryDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>(() => (editingWidget ? 'custom' : 'preset'));
  const [editingId, setEditingId] = useState<string | null>(() => editingWidget?.id ?? null);
  const [title, setTitle] = useState(() => editingWidget?.title ?? '');
  const [description, setDescription] = useState(() => editingWidget?.description ?? '');
  const [promql, setPromql] = useState(() => editingWidget?.promql ?? '');
  const [viz, setViz] = useState<'stat' | 'timeseries' | 'top'>(() =>
    editingWidget && (editingWidget.viz === 'timeseries' || editingWidget.viz === 'top')
      ? editingWidget.viz
      : 'stat',
  );
  const [unit, setUnit] = useState(() => editingWidget?.unit ?? '');
  const [scope, setScope] = useState<MetricScope>(() => editingWidget?.scope ?? 'namespace');
  const [warnStr, setWarnStr] = useState(() =>
    editingWidget?.threshold?.warn !== undefined ? String(editingWidget.threshold.warn) : '',
  );
  const [critStr, setCritStr] = useState(() =>
    editingWidget?.threshold?.crit !== undefined ? String(editingWidget.threshold.crit) : '',
  );
  const [zeroWhenEmpty, setZeroWhenEmpty] = useState(() =>
    Boolean(editingWidget?.zeroWhenEmpty),
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<PromWidgetResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setPromql('');
    setViz('stat');
    setUnit('');
    setScope('namespace');
    setWarnStr('');
    setCritStr('');
    setZeroWhenEmpty(false);
    setTestResult(null);
    setFormError(null);
  };

  const loadWidgetIntoForm = (w: MetricWidgetDefinition) => {
    setTab('custom');
    setEditingId(w.id);
    setTitle(w.title);
    setDescription(w.description || '');
    setPromql(w.promql);
    setViz(w.viz === 'timeseries' || w.viz === 'top' ? w.viz : 'stat');
    setUnit(w.unit || '');
    setScope(w.scope);
    setWarnStr(w.threshold?.warn !== undefined ? String(w.threshold.warn) : '');
    setCritStr(w.threshold?.crit !== undefined ? String(w.threshold.crit) : '');
    setZeroWhenEmpty(Boolean(w.zeroWhenEmpty));
    setTestResult(null);
    setFormError(null);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const parseThreshold = () => {
    const warn = warnStr.trim() !== '' ? Number(warnStr.trim()) : undefined;
    const crit = critStr.trim() !== '' ? Number(critStr.trim()) : undefined;
    if (warn !== undefined && !Number.isFinite(warn)) return { error: '黄线阈值必须为数字' };
    if (crit !== undefined && !Number.isFinite(crit)) return { error: '红线阈值必须为数字' };
    if (warn !== undefined && crit !== undefined && crit < warn) {
      return { error: '红线阈值应大于等于黄线阈值' };
    }
    return {
      threshold:
        warn !== undefined || crit !== undefined ? { warn, crit } : undefined,
    };
  };

  const handleTestQuery = async () => {
    setFormError(null);
    if (!promql.trim()) {
      setFormError('请先输入 PromQL 表达式');
      return;
    }
    setTesting(true);
    setTestResult(null);
    const res = await runPromWidgetQuery({
      query: promql,
      viz,
      namespace,
      selectedNode,
      timeWindow,
      scope,
      zeroWhenEmpty,
    });
    setTestResult(res);
    setTesting(false);
  };

  const handleSave = () => {
    setFormError(null);
    const cleanTitle = title.trim();
    const cleanPromql = promql.trim();
    if (!cleanTitle) {
      setFormError('请填写卡片标题');
      return;
    }
    if (!cleanPromql) {
      setFormError('请填写 PromQL 表达式');
      return;
    }
    const { threshold, error } = parseThreshold();
    if (error) {
      setFormError(error);
      return;
    }
    const defaultSize =
      viz === 'stat'
        ? { w: 3, h: 2, minW: 2, minH: 2 }
        : viz === 'timeseries'
          ? { w: 6, h: 4, minW: 4, minH: 3 }
          : { w: 6, h: 5, minW: 4, minH: 4 };
    const id = editingId || `custom:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const def: MetricWidgetDefinition = {
      id,
      category: 'custom',
      title: cleanTitle.slice(0, 48),
      description: description.trim() ? description.trim().slice(0, 120) : undefined,
      promql: cleanPromql,
      viz,
      unit: unit.trim().slice(0, 16),
      scope,
      threshold,
      zeroWhenEmpty,
      defaultSize,
    };
    onSaveCustomWidget(def, !editingId);
    resetForm();
  };

  const parsedTestThreshold = parseThreshold().threshold;
  const testSeverity = testResult ? evaluateThreshold(testResult.scalar, parsedTestThreshold) : 'ok';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ks-modal-panel flex h-full w-full max-w-[540px] flex-col border-l border-line bg-elevated">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle px-4 py-3">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">卡片库与自由指标</h2>
            <p className="text-[11px] text-muted">积木式拼装仪表盘 · 仅查询当前视图内的卡片</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭卡片库"
            className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-chip hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Category Tabs */}
        <div className="shrink-0 border-b border-line-subtle px-4 py-2.5">
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => setTab('builtin')}
              className={`ks-tap inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-medium ${
                tab === 'builtin'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>内置卡 ({BUILTIN_WIDGET_CATALOG.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('preset')}
              className={`ks-tap inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-medium ${
                tab === 'preset'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>生产预设 ({PRESET_METRIC_CATALOG.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('custom')}
              className={`ks-tap inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 font-medium ${
                tab === 'custom'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>自由指标 ({customWidgets.length})</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
          {tab === 'builtin' && (
            <div className="space-y-2">
              {BUILTIN_WIDGET_CATALOG.map((w) => {
                const mounted = activeWidgetIds.has(w.id);
                return (
                  <div
                    key={w.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-line-subtle bg-surface p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[12.5px] font-semibold text-ink">{w.title}</span>
                        <span className="rounded bg-chip px-1.5 py-px font-mono text-[9.5px] text-muted">
                          {w.defaultSize.w}×{w.defaultSize.h}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted">{w.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => (mounted ? onRemoveWidget(w.id) : onAddWidget(w.id))}
                      className={`ks-tap inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium ${
                        mounted
                          ? 'border-ok-line bg-ok-soft text-ok-ink hover:border-err-line hover:bg-err-soft hover:text-err-ink'
                          : 'border-line bg-well text-ink hover:border-line-strong hover:bg-surface'
                      }`}
                    >
                      {mounted ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>已添加</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5" />
                          <span>添加</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'preset' && (
            <div className="space-y-2">
              {PRESET_METRIC_CATALOG.map((w) => {
                const mounted = activeWidgetIds.has(w.id);
                return (
                  <div
                    key={w.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-line-subtle bg-surface p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-semibold text-ink">{w.title}</span>
                        <span className="rounded bg-chip px-1.5 py-px text-[9.5px] font-medium text-ink-2">
                          {VIZ_LABELS[w.viz]}
                        </span>
                        <span className="rounded bg-well px-1.5 py-px font-mono text-[9.5px] text-muted">
                          {w.scope === 'cluster' ? '集群全局' : '支持 NS 筛选'}
                        </span>
                      </div>
                      {w.description && (
                        <p className="mt-1 text-[11px] leading-relaxed text-muted">
                          {w.description}
                        </p>
                      )}
                      {w.threshold && (
                        <div className="mt-1 font-mono text-[10px] text-muted">
                          警戒阈值：
                          {w.threshold.warn !== undefined ? `黄 ≥ ${w.threshold.warn}${w.unit}` : ''}
                          {w.threshold.warn !== undefined && w.threshold.crit !== undefined ? ' · ' : ''}
                          {w.threshold.crit !== undefined ? `红 ≥ ${w.threshold.crit}${w.unit}` : ''}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => (mounted ? onRemoveWidget(w.id) : onAddWidget(w.id))}
                      className={`ks-tap inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium ${
                        mounted
                          ? 'border-ok-line bg-ok-soft text-ok-ink hover:border-err-line hover:bg-err-soft hover:text-err-ink'
                          : 'border-line bg-well text-ink hover:border-line-strong hover:bg-surface'
                      }`}
                    >
                      {mounted ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>已添加</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3.5 w-3.5" />
                          <span>添加</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'custom' && (
            <div className="space-y-4">
              {/* Custom Widget Builder Form */}
              <div className="rounded-xl border border-line bg-surface p-3.5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold text-ink">
                    {editingId ? '编辑自由指标卡' : '新建自由 PromQL 指标卡'}
                  </h3>
                  {editingId && (
                    <button
                      type="button"
                      onClick={resetForm}
                      className="text-[11px] text-muted hover:text-ink"
                    >
                      取消编辑
                    </button>
                  )}
                </div>

                <div className="space-y-2.5 text-[12px]">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-2">
                      卡片标题 <span className="text-err-ink">*</span>
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="例如：Traefik 5xx 请求数 / 节点 Load5"
                      className="h-8 w-full rounded-lg border border-line bg-well px-2.5 text-[12px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-2">
                      PromQL 表达式 <span className="text-err-ink">*</span>
                    </label>
                    <textarea
                      rows={3}
                      value={promql}
                      onChange={(e) => setPromql(e.target.value)}
                      placeholder='例如：sum(kube_pod_status_phase{phase="Running",namespace=~"$namespace"}) 或 node_load5'
                      className="w-full rounded-lg border border-line bg-well px-2.5 py-2 font-mono text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                    />
                    <p className="mt-1 text-[10.5px] text-muted">
                      可选占位符：<code className="rounded bg-chip px-1">$namespace</code>、
                      <code className="rounded bg-chip px-1">$node</code>（kube/container）、
                      <code className="rounded bg-chip px-1">$instance</code>（node_exporter）与{' '}
                      <code className="rounded bg-chip px-1">$range</code>；不含占位符时将原样执行。
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-2">展示形态</label>
                      <div className="grid grid-cols-1 gap-1">
                        {(
                          [
                            { id: 'stat', label: '大字数值', icon: Hash },
                            { id: 'timeseries', label: '折线图', icon: Activity },
                            { id: 'top', label: 'Top 排行', icon: BarChart3 },
                          ] as const
                        ).map((opt) => {
                          const Icon = opt.icon;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setViz(opt.id)}
                              className={`ks-tap inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium ${
                                viz === opt.id
                                  ? 'border-line-strong bg-chip-active text-ink'
                                  : 'border-line-subtle bg-well text-muted hover:text-ink'
                              }`}
                            >
                              <Icon className="h-3 w-3" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-2">单位</label>
                      <input
                        type="text"
                        value={unit}
                        onChange={(e) => setUnit(e.target.value)}
                        placeholder="如 % / MiB / 次"
                        className="h-8 w-full rounded-lg border border-line bg-well px-2 font-mono text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                      />
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {QUICK_UNITS.slice(0, 6).map((u) => (
                          <button
                            key={u || 'none'}
                            type="button"
                            onClick={() => setUnit(u)}
                            className="rounded bg-chip px-1.5 py-0.5 font-mono text-[9.5px] text-muted hover:text-ink"
                          >
                            {u || '无'}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-2">
                        警戒阈值 (黄 / 红)
                      </label>
                      <div className="space-y-1.5">
                        <input
                          type="number"
                          step="any"
                          value={warnStr}
                          onChange={(e) => setWarnStr(e.target.value)}
                          placeholder="黄线 >= (选填)"
                          className="h-8 w-full rounded-lg border border-line bg-well px-2 font-mono text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                        />
                        <input
                          type="number"
                          step="any"
                          value={critStr}
                          onChange={(e) => setCritStr(e.target.value)}
                          placeholder="红线 >= (选填)"
                          className="h-8 w-full rounded-lg border border-line bg-well px-2 font-mono text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-2">简要说明 (选填)</label>
                      <input
                        type="text"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="指标含义说明"
                        className="h-8 w-full rounded-lg border border-line bg-well px-2.5 text-[11.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-2">作用域标签</label>
                      <select
                        value={scope}
                        onChange={(e) => setScope(e.target.value as MetricScope)}
                        className="h-8 w-full rounded-lg border border-line bg-well px-2 text-[11.5px] text-ink focus:border-line-strong focus:outline-none"
                      >
                        <option value="namespace">命名空间级 (支持 $namespace)</option>
                        <option value="cluster">集群全局 (忽略命名空间筛选)</option>
                      </select>
                    </div>
                  </div>

                  {viz === 'stat' && (
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-muted">
                      <input
                        type="checkbox"
                        checked={zeroWhenEmpty}
                        onChange={(e) => setZeroWhenEmpty(e.target.checked)}
                        className="rounded border-line"
                      />
                      <span>无返回序列时按 0 显示（适用于异常计数类指标）</span>
                    </label>
                  )}

                  {formError && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-err-line bg-err-soft px-2.5 py-1.5 text-[11px] text-err-ink">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {/* Test Query Result Preview */}
                  {testResult && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-[11px] ${
                        testResult.error
                          ? 'border-err-line bg-err-soft text-err-ink'
                          : 'border-ok-line bg-well text-ink'
                      }`}
                    >
                      {testResult.error ? (
                        <div className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <div className="min-w-0">
                            <div className="font-medium">查询失败</div>
                            <div className="mt-0.5 break-all font-mono text-[10.5px]">
                              {testResult.error}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 font-medium text-ok-ink">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              测试查询成功
                            </span>
                            <span
                              className={`font-mono font-semibold ${
                                testSeverity === 'crit'
                                  ? 'text-err-ink'
                                  : testSeverity === 'warn'
                                    ? 'text-warn-ink'
                                    : 'text-ink'
                              }`}
                            >
                              {viz === 'timeseries'
                                ? `${testResult.series.length} 个点 · 最新 ${formatMetricValue(testResult.scalar, unit)}`
                                : viz === 'top'
                                  ? `命中 ${testResult.topItems.length} 项`
                                  : formatMetricValue(testResult.scalar, unit)}
                            </span>
                          </div>
                          {viz === 'top' && testResult.topItems.length > 0 && (
                            <div className="space-y-0.5 border-t border-line-subtle pt-1 font-mono text-[10.5px] text-ink-2">
                              {testResult.topItems.slice(0, 3).map((item, i) => (
                                <div key={i} className="flex justify-between gap-2">
                                  <span className="truncate">
                                    {item.namespace ? `${item.namespace}/${item.label}` : item.label}
                                  </span>
                                  <span className="shrink-0 font-semibold text-ink">
                                    {formatMetricValue(item.value, unit)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="truncate font-mono text-[9.5px] text-muted">
                            实际查询：{testResult.resolvedQuery}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Form Actions */}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleTestQuery()}
                      disabled={testing}
                      className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-well px-3 py-1.5 text-[11.5px] font-medium text-ink hover:border-line-strong hover:bg-surface disabled:opacity-50"
                    >
                      {testing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
                      ) : (
                        <Play className="h-3.5 w-3.5 text-chart-1" />
                      )}
                      <span>测试查询</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleSave}
                      className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-1.5 text-[11.5px] font-semibold text-cta-fg hover:bg-cta-hover"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{editingId ? '保存修改' : '保存并上屏'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Saved Custom Widgets List */}
              {customWidgets.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-muted">已创建的自由指标卡</div>
                  {customWidgets.map((w) => {
                    const mounted = activeWidgetIds.has(w.id);
                    return (
                      <div
                        key={w.id}
                        className="flex items-start justify-between gap-2.5 rounded-xl border border-line-subtle bg-surface p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-semibold text-ink">
                              {w.title}
                            </span>
                            <span className="shrink-0 rounded bg-chip px-1.5 py-px text-[9.5px] text-ink-2">
                              {VIZ_LABELS[w.viz]}
                            </span>
                          </div>
                          <div className="mt-1 truncate font-mono text-[10px] text-muted">
                            {w.promql}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => loadWidgetIntoForm(w)}
                            title="编辑"
                            className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-md border border-line-subtle bg-well text-muted hover:text-ink"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => (mounted ? onRemoveWidget(w.id) : onAddWidget(w.id))}
                            className={`ks-tap inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium ${
                              mounted
                                ? 'border-ok-line bg-ok-soft text-ok-ink'
                                : 'border-line bg-well text-ink hover:bg-surface'
                            }`}
                          >
                            {mounted ? '已添加' : '添加'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteCustomWidget(w.id)}
                            title="删除此自由指标卡"
                            className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-md border border-line-subtle bg-well text-muted hover:border-err-line hover:bg-err-soft hover:text-err-ink"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
