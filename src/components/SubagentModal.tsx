import { AlertCircle, Bot, CheckCircle2, Cpu, Loader2, X, XCircle } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { extractResourceTarget, parseSessionTasks } from '@/lib/taskParser';
import type { A2ATask } from '@/types/kagent';
import { ExecutionSteps } from './ExecutionSteps';
import { MarkdownView } from './MarkdownView';

interface SubagentModalProps {
  sessionId: string | null;
  tasks: A2ATask[];
  loading: boolean;
  onClose: () => void;
}

export function SubagentModal({ sessionId, tasks, loading, onClose }: SubagentModalProps) {
  const parsedSubagent = useMemo(() => parseSessionTasks(tasks), [tasks]);

  useEffect(() => {
    if (!sessionId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sessionId, onClose]);

  if (!sessionId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ks-modal-panel flex max-h-[85vh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-line bg-elevated">
        <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-ink-2" />
            <span className="text-[13.5px] font-semibold text-ink">
              子智能体执行详情
            </span>
            <span className="truncate font-mono text-[11px] text-muted">{sessionId}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {parsedSubagent.tokenTotals.total > 0 && (
              <span className="hidden items-center gap-1 rounded border border-line-subtle bg-chip px-2 py-0.5 text-[11px] tabular-nums text-muted sm:inline-flex">
                <Cpu className="h-3 w-3" />
                {parsedSubagent.tokenTotals.total.toLocaleString()} tokens
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭子智能体详情"
              className="ks-tap rounded-md p-1 text-ink-2 hover:bg-chip-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-info" />
              <span>正在加载子智能体取证轨迹...</span>
            </div>
          ) : parsedSubagent.turns.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-muted">
              暂无子智能体执行记录。
            </div>
          ) : (
            parsedSubagent.turns.map((t) => (
              <div key={t.taskId} className="space-y-3">
                {t.userText && (
                  <details className="rounded-lg border border-line-subtle bg-well">
                    <summary className="cursor-pointer px-3.5 py-2 text-[12px] font-medium text-ink-2 hover:text-ink">
                      查看总控委派工单内容
                    </summary>
                    <div className="border-t border-line-subtle bg-surface px-3.5 py-3">
                      <MarkdownView content={t.userText} compact />
                    </div>
                  </details>
                )}
                {t.steps.length > 0 && <ExecutionSteps steps={t.steps} defaultExpanded />}
                {t.intermediateReports.map((r, i) => (
                  <div
                    key={i}
                    className="rounded-lg border border-line-subtle bg-surface p-4"
                  >
                    <MarkdownView content={r} compact />
                  </div>
                ))}
                {t.approvalReceipts.map((rec) => {
                  const isRejected = rec.decision === 'reject';
                  return (
                    <div
                      key={rec.id}
                      className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[12px] ${
                        isRejected
                          ? 'border-err-line bg-err-soft text-err-ink'
                          : 'border-ok-line bg-ok-soft text-ok-ink'
                      }`}
                    >
                      {isRejected ? (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-err" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                      )}
                      <span className="font-medium">
                        {isRejected ? '已拒绝执行' : '已批准执行'}
                      </span>
                      <span className="font-mono text-[11px] opacity-85">
                        {rec.calls
                          .map((c) => {
                            const tgt = extractResourceTarget(c.name, c.args);
                            return tgt ? `${c.name} (${tgt})` : c.name;
                          })
                          .join(' · ')}
                      </span>
                    </div>
                  );
                })}
                {t.finalReport && (
                  <div className="rounded-lg border border-line-subtle bg-surface p-4">
                    <MarkdownView content={t.finalReport} compact />
                  </div>
                )}
                {t.errorMessage && (
                  <div className="flex items-start gap-2 rounded-lg border border-err-line bg-err-soft px-3.5 py-2.5 text-[12.5px] text-err-ink">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-err" />
                    <span className="font-mono">{t.errorMessage}</span>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
