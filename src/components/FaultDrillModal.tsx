import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  FlaskConical,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchDrillStatus,
  triggerDrillScenario,
  type DrillScenario,
  type DrillWorkloadStatus,
} from '@/lib/drillApi';

interface FaultDrillModalProps {
  open: boolean;
  onClose: () => void;
  onLaunchAutoOps: (prompt: string, title: string) => void;
}

export function FaultDrillModal({
  open,
  onClose,
  onLaunchAutoOps,
}: FaultDrillModalProps) {
  const [status, setStatus] = useState<DrillWorkloadStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [scenario, setScenario] = useState<'bad_image' | 'crash_loop'>('bad_image');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'info' | 'err'; text: string } | null>(
    null,
  );

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const s = await fetchDrillStatus();
      setStatus(s);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '读取 biz-test 沙盒状态失败',
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetchDrillStatus()
      .then((s) => {
        if (active) setStatus(s);
      })
      .catch(() => {
        // handled on manual retry
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isHealthy =
    status &&
    status.readyReplicas >= 1 &&
    status.unavailableReplicas === 0 &&
    status.pods.every((p) => !p.waitingReason);

  const handleRunDrill = async (mode: 'instant' | 'prometheus') => {
    setRunningAction(`${scenario}-${mode}`);
    setNotice(null);
    try {
      const res = await triggerDrillScenario(scenario);
      if (res.status) setStatus(res.status);
      // 注入后延迟 ~1.5s 再补拉一次，避免注入瞬间新 Pod 尚未生成、面板读到旧健康态
      window.setTimeout(() => {
        void refreshStatus();
      }, 1500);

      if (mode === 'instant') {
        const scenarioTitle =
          scenario === 'bad_image'
            ? '演练 · demo-biz 镜像异常 (ImagePullBackOff)'
            : '演练 · demo-biz 启动崩溃 (CrashLoopBackOff)';
        const prompt =
          scenario === 'bad_image'
            ? '收到故障告警：命名空间 biz-test 下的 deployment/demo-biz 出现新 Pod 卡在 ErrImagePull / ImagePullBackOff。请立即做只读取证定位根因，输出精简结论，并发起将镜像回退为稳定版本 nginx:1.27-alpine 的修复操作（进入人工审批门控）。'
            : '收到故障告警：命名空间 biz-test 下的 deployment/demo-biz 容器反复异常退出（CrashLoopBackOff）。请立即抓取事件、日志与配置定位根因，输出精简结论，并发起修复配置使其恢复正常运行的写操作（进入人工审批门控）。';

        onClose();
        onLaunchAutoOps(prompt, scenarioTitle);
      } else {
        setNotice({
          tone: 'info',
          text: '故障已注入 biz-test/demo-biz！Prometheus 将在约 30～45 秒内捕获异常并通过 Alertmanager 自动唤醒 auto-ops-agent，届时左侧「审批中心」会自动亮起待审批角标。',
        });
      }
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '注入演练故障失败',
      });
    } finally {
      setRunningAction(null);
    }
  };

  const handleReset = async () => {
    setRunningAction('reset');
    setNotice(null);
    try {
      const res = await triggerDrillScenario('reset' as DrillScenario);
      if (res.status) setStatus(res.status);
      setNotice({
        tone: 'ok',
        text: '已将 biz-test/demo-biz 恢复为健康基准镜像 nginx:1.27-alpine。',
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : '恢复基准状态失败',
      });
    } finally {
      setRunningAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ks-modal-panel flex max-h-[90vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line bg-elevated">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-warn-line bg-warn-soft text-warn-ink">
              <FlaskConical className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold text-ink">
                闭环故障演练沙盒（安全隔离：biz-test / demo-biz）
              </h2>
              <p className="text-[11.5px] text-muted">
                一键体验「真实故障注入 → AI 自动取证出简报 → 人工审批门控 → 自动修复回滚」全流程
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭演练沙盒"
            className="ks-tap rounded-md p-1.5 text-muted hover:bg-chip-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Live Target Workload Card */}
          <div className="rounded-xl border border-line-subtle bg-surface p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    isHealthy
                      ? 'bg-ok-soft text-ok-ink'
                      : 'bg-warn-soft text-warn-ink'
                  }`}
                >
                  {isHealthy ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <AlertTriangle className="h-3 w-3" />
                  )}
                  <span>{isHealthy ? '沙盒健康运行中' : '存在异常副本 / 演练中'}</span>
                </span>
                <span className="font-mono text-[12px] font-medium text-ink">
                  biz-test / deployment/demo-biz
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void refreshStatus()}
                  disabled={loadingStatus || runningAction !== null}
                  className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-well px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingStatus ? 'animate-spin' : ''}`} />
                  <span>刷新状态</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleReset()}
                  disabled={runningAction !== null}
                  title="立即将 demo-biz 重置回健康的 nginx:1.27-alpine"
                  className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50"
                >
                  <RotateCcw
                    className={`h-3 w-3 ${runningAction === 'reset' ? 'animate-spin' : ''}`}
                  />
                  <span>一键恢复健康</span>
                </button>
              </div>
            </div>

            {status && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
                <span>
                  当前镜像：<code className="rounded bg-chip px-1.5 py-0.5 font-mono text-ink">{status.image}</code>
                </span>
                <span>·</span>
                <span>
                  就绪副本：<strong className="font-mono text-ink">{status.readyReplicas}/{status.replicas}</strong>
                </span>
                {[...status.pods].sort((a, b) => Number(!!(b.waitingReason) || !b.ready) - Number(!!(a.waitingReason) || !a.ready)).map((p) => (
                  <span
                    key={p.name}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] ${
                      p.waitingReason
                        ? 'bg-err-soft text-err-ink'
                        : 'bg-chip text-ink-2'
                    }`}
                  >
                    {p.name.slice(-11)}: {p.waitingReason || p.phase}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Step 1: Choose Fault Scenario */}
          <div>
            <div className="mb-2 text-[12px] font-semibold text-ink">
              1. 选择要注入 <code className="rounded bg-chip px-1 py-px font-mono text-[11px]">biz-test/demo-biz</code> 的真实 K8s 故障场景
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setScenario('bad_image')}
                className={`ks-tap flex flex-col items-start rounded-xl border p-3 text-left transition-colors ${
                  scenario === 'bad_image'
                    ? 'border-chart-1 bg-info-soft/45'
                    : 'border-line-subtle bg-surface hover:border-line-strong'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-ink">
                    镜像拉取失败 (ImagePullBackOff)
                  </span>
                  <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    推荐
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  模拟上线写了不存在的镜像标签{' '}
                  <code className="rounded bg-chip px-1 py-px font-mono text-[10.5px] text-ink-2">
                    nginx:drill-broken-tag-999
                  </code>
                  ，Agent 会自动查 Event 定位错误并申请回滚镜像。
                </p>
              </button>

              <button
                type="button"
                onClick={() => setScenario('crash_loop')}
                className={`ks-tap flex flex-col items-start rounded-xl border p-3 text-left transition-colors ${
                  scenario === 'crash_loop'
                    ? 'border-chart-1 bg-info-soft/45'
                    : 'border-line-subtle bg-surface hover:border-line-strong'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-ink">
                    启动进程崩溃 (CrashLoopBackOff)
                  </span>
                  <span className="shrink-0 rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    日志取证
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  模拟容器启动脚本抛出异常退出码并产生报错日志，Agent 会自动抓日志与配置并申请清除故障命令。
                </p>
              </button>
            </div>
          </div>

          {/* Step 2: Choose Trigger Mode */}
          <div>
            <div className="mb-2 text-[12px] font-semibold text-ink">
              2. 选择触发排障与人工审批的方式
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                disabled={runningAction !== null}
                onClick={() => void handleRunDrill('instant')}
                className="ks-tap flex flex-col justify-between rounded-xl bg-cta p-3.5 text-left text-cta-fg hover:bg-cta-hover disabled:opacity-50"
              >
                <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                  {runningAction === `${scenario}-instant` ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  <span>注入故障并立即拉起 AI 审批</span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed opacity-85">
                  无需等待监控轮询，注入后立即跳入对话页，实时观看耗时读秒、精简诊断卡与底部「批准执行」修复闭环（约 10 秒）。
                </p>
              </button>

              <button
                type="button"
                disabled={runningAction !== null}
                onClick={() => void handleRunDrill('prometheus')}
                className="ks-tap flex flex-col justify-between rounded-xl border border-line bg-surface p-3.5 text-left text-ink hover:border-line-strong disabled:opacity-50"
              >
                <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                  {runningAction === `${scenario}-prometheus` ? (
                    <Loader2 className="h-4 w-4 animate-spin text-chart-1" />
                  ) : (
                    <BellRing className="h-4 w-4 text-warn" />
                  )}
                  <span>仅注入故障 · 测全自动监控告警</span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                  验证 Prometheus → Alertmanager → Dispatcher → Agent 全链路无人值守取证，约 45 秒后自动推送至审批中心。
                </p>
              </button>
            </div>
          </div>

          {notice && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-[12px] leading-relaxed ${
                notice.tone === 'ok'
                  ? 'border-ok-line bg-ok-soft text-ok-ink'
                  : notice.tone === 'info'
                    ? 'border-info-line bg-info-soft text-info-ink'
                    : 'border-err-line bg-err-soft text-err-ink'
              }`}
            >
              {notice.text}
            </div>
          )}
        </div>

        {/* Footer Safety Note */}
        <div className="flex items-center justify-between gap-2 border-t border-line-subtle bg-well/45 px-5 py-2.5 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-ok" />
            <span>RBAC 严格锁定仅允许操作 biz-test/demo-biz，绝不影响系统与其他组件</span>
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-ink-2">
            <Zap className="h-3 w-3 text-warn" />
            修复完成后可点右上角「导出简报」
          </span>
        </div>
      </div>
    </div>
  );
}
