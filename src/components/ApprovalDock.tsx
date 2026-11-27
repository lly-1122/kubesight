import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { ApprovalPayload } from '@/lib/kagentApi';
import { extractResourceTarget, prettyFormatValue } from '@/lib/taskParser';
import type { PendingApproval } from '@/types/kagent';
import { ApprovalDiffPanel } from './ApprovalDiffPanel';

interface ApprovalDockProps {
  approval: PendingApproval;
  submitting: boolean;
  onSubmitDecision: (payload: ApprovalPayload, label: string) => Promise<void>;
  onInspectSubagent?: (subagentSessionId: string) => void;
}

export function ApprovalDock({
  approval,
  submitting,
  onSubmitDecision,
  onInspectSubagent,
}: ApprovalDockProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [perCallDecisions, setPerCallDecisions] = useState<Record<string, 'approve' | 'reject'>>(
    () => {
      const init: Record<string, 'approve' | 'reject'> = {};
      for (const c of approval.calls) init[c.id] = 'approve';
      return init;
    },
  );

  const subagentDisplay = approval.subagentName
    ? approval.subagentName.split('__NS__').pop()?.replace(/_/g, '-')
    : undefined;

  const isMulti = approval.calls.length > 1;
  const approvedCount = approval.calls.filter(
    (c) => (perCallDecisions[c.id] ?? 'approve') === 'approve',
  ).length;
  const rejectedCount = approval.calls.length - approvedCount;
  const hasPartialReject = isMulti && rejectedCount > 0;

  const handleApproveAll = async () => {
    if (isMulti && rejectedCount > 0) {
      const trimmed = rejectReason.trim();
      const reasons: Record<string, string> = {};
      if (trimmed) {
        for (const c of approval.calls) {
          if ((perCallDecisions[c.id] ?? 'approve') === 'reject') {
            reasons[c.id] = trimmed;
          }
        }
      }
      if (approvedCount === 0 && !trimmed) {
        await onSubmitDecision({ decision_type: 'reject' }, 'Rejected');
        return;
      }
      await onSubmitDecision(
        {
          decision_type: 'batch',
          decisions: perCallDecisions,
          ...(Object.keys(reasons).length > 0 ? { rejection_reasons: reasons } : {}),
        },
        approvedCount === 0
          ? `Rejected: ${trimmed}`
          : `Batch decision: ${approvedCount} approved, ${rejectedCount} rejected`,
      );
      return;
    }
    await onSubmitDecision({ decision_type: 'approve' }, 'Approved');
  };

  const handleRejectAll = async () => {
    if (rejectReason.trim()) {
      const decisions: Record<string, 'approve' | 'reject'> = {};
      const reasons: Record<string, string> = {};
      for (const c of approval.calls) {
        decisions[c.id] = 'reject';
        reasons[c.id] = rejectReason.trim();
      }
      await onSubmitDecision(
        {
          decision_type: 'batch',
          decisions,
          rejection_reasons: reasons,
        },
        `Rejected: ${rejectReason.trim()}`,
      );
      return;
    }
    await onSubmitDecision({ decision_type: 'reject' }, 'Rejected');
  };

  return (
    <div className="mx-auto w-full max-w-[820px] px-4 pb-2.5 animate-fade-in">
      <div className="ks-card overflow-hidden rounded-xl border-line">
        <div className="h-[2px] w-full bg-gradient-to-r from-warn via-warn/45 to-transparent" />

        {/* Dock Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-well/70 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-warn-line bg-warn-soft text-warn-ink">
              <AlertTriangle className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-ink">
                  等待人工审批确认（{approval.calls.length} 项变更）
                </span>
                {subagentDisplay && (
                  <span className="inline-flex items-center gap-1 rounded border border-line-subtle bg-surface px-2 py-0.5 text-[11px] text-ink-2">
                    <Bot className="h-3 w-3 text-muted" />
                    由子智能体 {subagentDisplay} 发起
                  </span>
                )}
                {approval.subagentSessionId && onInspectSubagent && (
                  <button
                    type="button"
                    onClick={() => onInspectSubagent(approval.subagentSessionId!)}
                    className="text-[11px] text-info-ink underline decoration-info-line underline-offset-2 hover:opacity-80"
                  >
                    查看子任务证据
                  </button>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="ks-tap inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-ink-2 hover:bg-chip-hover hover:text-ink"
          >
            <span>{collapsed ? '展开变更详情' : '收起详情'}</span>
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Collapsible Details */}
        {!collapsed && (
          <div className="max-h-80 space-y-2.5 overflow-y-auto px-3.5 py-3">
            {approval.calls.map((call) => {
              const target = extractResourceTarget(call.name, call.args);
              const decision = perCallDecisions[call.id] ?? 'approve';
              return (
                <div
                  key={call.id}
                  className="rounded-lg border border-line-subtle bg-well/50 p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-warn-line bg-warn-soft px-2 py-0.5 font-mono text-[12px] font-medium text-warn-ink">
                        {call.name}
                      </span>
                      {target && (
                        <span className="rounded border border-line-subtle bg-surface px-2 py-0.5 font-mono text-[11.5px] text-ink">
                          {target}
                        </span>
                      )}
                    </div>

                    {isMulti && (
                      <div className="flex items-center gap-1 rounded-md border border-line-subtle bg-surface p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            setPerCallDecisions((prev) => ({ ...prev, [call.id]: 'approve' }))
                          }
                          className={`ks-tap rounded px-2 py-0.5 ${
                            decision === 'approve'
                              ? 'bg-ok-soft font-medium text-ok-ink'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPerCallDecisions((prev) => ({ ...prev, [call.id]: 'reject' }))
                          }
                          className={`ks-tap rounded px-2 py-0.5 ${
                            decision === 'reject'
                              ? 'bg-err-soft font-medium text-err-ink'
                              : 'text-muted hover:text-ink'
                          }`}
                        >
                          拒绝
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {Object.entries(call.args).map(([k, v]) => {
                      const formatted = prettyFormatValue(v);
                      const isMultiline = formatted.includes('\n');
                      return (
                        <div key={k} className="text-[12px]">
                          <span className="font-mono text-[11px] text-muted">{k}: </span>
                          {isMultiline ? (
                            <pre className="mt-1 max-h-36 overflow-auto rounded border border-line-subtle bg-code p-2 font-mono text-[11.5px] leading-relaxed text-ink">
                              {formatted}
                            </pre>
                          ) : (
                            <span className="font-mono text-[12px] text-ink">
                              {formatted}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <ApprovalDiffPanel call={call} defaultExpanded compact />
                </div>
              );
            })}
          </div>
        )}

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line-subtle bg-well/40 px-3.5 py-2.5">
          <div className="flex min-w-[200px] flex-1 items-center gap-2">
            {showRejectBox || hasPartialReject ? (
              <input
                type="text"
                autoFocus={showRejectBox}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape' && showRejectBox) {
                    setShowRejectBox(false);
                    setRejectReason('');
                  } else if (e.key === 'Enter' && !submitting) {
                    e.preventDefault();
                    if (showRejectBox) {
                      void handleRejectAll();
                    } else {
                      void handleApproveAll();
                    }
                  }
                }}
                placeholder={
                  showRejectBox
                    ? '可选：填写拒绝原因或给 Agent 的修正建议（Enter 确认，Esc 取消）...'
                    : `可选：为已标记拒绝的 ${rejectedCount} 项填写说明...`
                }
                disabled={submitting}
                className="w-full max-w-md rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
              />
            ) : (
              <span className="flex items-center gap-1.5 text-[12px] text-ink-2">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" />
                <span>审批栏始终固定在此处，无需翻页即可确认执行</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!showRejectBox ? (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setShowRejectBox(true)}
                  className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-2 hover:border-err-line hover:bg-err-soft hover:text-err-ink disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{isMulti ? '全部拒绝' : '拒绝'}</span>
                </button>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleApproveAll()}
                  className={`ks-tap inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-50 ${
                    isMulti && approvedCount === 0
                      ? 'border border-err-line bg-err-soft text-err-ink'
                      : 'bg-ok-solid text-white hover:bg-ok-solid-hover'
                  }`}
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : isMulti && approvedCount === 0 ? (
                    <X className="h-3.5 w-3.5" />
                  ) : (
                    <Check className="h-3.5 w-3.5 stroke-[2.4]" />
                  )}
                  <span>
                    {!isMulti
                      ? '批准并执行'
                      : approvedCount === 0
                        ? `确认拒绝 (${rejectedCount})`
                        : rejectedCount > 0
                          ? `提交决定 (${approvedCount} 批 / ${rejectedCount} 拒)`
                          : `全部批准 (${approvedCount})`}
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setShowRejectBox(false);
                    setRejectReason('');
                  }}
                  className="ks-tap rounded-lg px-2.5 py-1.5 text-[12px] text-ink-2 hover:text-ink"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleRejectAll()}
                  className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-err-line bg-err-soft px-3.5 py-1.5 text-[12.5px] font-medium text-err-ink disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                  <span>确认拒绝</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
