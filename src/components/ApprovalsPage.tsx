import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { getAgentProfile } from '@/config/brand';
import type { ApprovalPayload } from '@/lib/kagentApi';
import {
  extractAgentRef,
  extractResourceTarget,
  formatRelativeTime,
  prettyFormatValue,
} from '@/lib/taskParser';
import type {
  AgentResponse,
  ApprovalReceipt,
  PendingApproval,
  Session,
} from '@/types/kagent';
import { ApprovalDiffPanel } from './ApprovalDiffPanel';
import { MarkdownView } from './MarkdownView';

export interface PendingInboxItem {
  session: Session;
  agent?: AgentResponse;
  approval: PendingApproval;
  rcaSummary?: string;
}

export interface ReceiptHistoryItem {
  session: Session;
  agent?: AgentResponse;
  receipt: ApprovalReceipt;
  updatedAt: string;
}

interface ApprovalsPageProps {
  pendingItems: PendingInboxItem[];
  receiptItems: ReceiptHistoryItem[];
  loading?: boolean;
  submittingSessionIds: Set<string>;
  getSessionTitle: (session: Session) => string;
  onOpenSession: (session: Session) => void;
  onInspectSubagent: (subagentSessionId: string) => void;
  onDecide: (
    item: PendingInboxItem,
    payload: ApprovalPayload,
    label: string,
  ) => Promise<void>;
}

export function ApprovalsPage({
  pendingItems,
  receiptItems,
  loading = false,
  submittingSessionIds,
  getSessionTitle,
  onOpenSession,
  onInspectSubagent,
  onDecide,
}: ApprovalsPageProps) {
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [partialReasons, setPartialReasons] = useState<Record<string, string>>({});
  const [expandedRcaIds, setExpandedRcaIds] = useState<Record<string, boolean>>({});
  const [perSessionCallDecisions, setPerSessionCallDecisions] = useState<
    Record<string, Record<string, 'approve' | 'reject'>>
  >({});

  const getCallDecision = (sessionId: string, callId: string): 'approve' | 'reject' =>
    perSessionCallDecisions[sessionId]?.[callId] ?? 'approve';

  const setCallDecision = (sessionId: string, callId: string, value: 'approve' | 'reject') => {
    setPerSessionCallDecisions((prev) => ({
      ...prev,
      [sessionId]: {
        ...(prev[sessionId] || {}),
        [callId]: value,
      },
    }));
  };

  const handleSubmitApprove = async (item: PendingInboxItem) => {
    const { session, approval } = item;
    if (approval.calls.length > 1) {
      const map: Record<string, 'approve' | 'reject'> = {};
      for (const c of approval.calls) {
        map[c.id] = getCallDecision(session.id, c.id);
      }
      const approvedCount = Object.values(map).filter((v) => v === 'approve').length;
      const rejectedCount = approval.calls.length - approvedCount;
      if (rejectedCount > 0) {
        const trimmed = (partialReasons[session.id] || '').trim();
        const reasons: Record<string, string> = {};
        if (trimmed) {
          for (const [id, d] of Object.entries(map)) {
            if (d === 'reject') reasons[id] = trimmed;
          }
        }
        if (approvedCount === 0 && !trimmed) {
          await onDecide(item, { decision_type: 'reject' }, 'Rejected');
          return;
        }
        await onDecide(
          item,
          {
            decision_type: 'batch',
            decisions: map,
            ...(Object.keys(reasons).length > 0 ? { rejection_reasons: reasons } : {}),
          },
          approvedCount === 0
            ? `Rejected: ${trimmed}`
            : `Batch decision: ${approvedCount} approved, ${rejectedCount} rejected`,
        );
        return;
      }
    }
    await onDecide(item, { decision_type: 'approve' }, 'Approved');
  };

  const handleSubmitReject = async (item: PendingInboxItem) => {
    const { approval } = item;
    const trimmed = rejectReason.trim();
    if (trimmed) {
      const decisions: Record<string, 'approve' | 'reject'> = {};
      const reasons: Record<string, string> = {};
      for (const c of approval.calls) {
        decisions[c.id] = 'reject';
        reasons[c.id] = trimmed;
      }
      await onDecide(
        item,
        {
          decision_type: 'batch',
          decisions,
          rejection_reasons: reasons,
        },
        `Rejected: ${trimmed}`,
      );
    } else {
      await onDecide(item, { decision_type: 'reject' }, 'Rejected');
    }
    setRejectingId(null);
    setRejectReason('');
  };

  return (
    <div className="flex-1">
      <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-5 sm:px-6">
        {/* Compact Header */}
        <div className="border-b border-line-subtle pb-4">
          <div className="flex items-center gap-2 text-[11.5px] text-ink-2">
            <ShieldCheck className="h-3.5 w-3.5 text-warn" />
            <span>Human-in-the-Loop 变更门控</span>
          </div>
          <h1 className="mt-1 text-[20px] font-semibold tracking-tight text-ink">
            审批中心
          </h1>
          <p className="mt-0.5 text-[13px] text-muted">
            集中处理来自自动告警与排障会话的集群变更审批请求，审阅依据后再安全放行。
          </p>
        </div>

        {/* Pending Queue */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
              <span>待处理审批</span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] tabular-nums ${
                  pendingItems.length > 0
                    ? 'border-warn-line bg-warn-soft text-warn-ink'
                    : 'border-line-subtle bg-chip text-muted'
                }`}
              >
                {pendingItems.length}
              </span>
            </h2>
          </div>

          {pendingItems.length === 0 && loading ? (
            <div className="ks-card flex items-center gap-3 rounded-xl px-5 py-7 text-[13px] text-ink-2">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-info" />
              <div>
                <div className="font-medium text-ink">正在同步集群审批队列...</div>
                <div className="mt-0.5 text-[12px] text-muted">
                  正在扫描最新告警与排障会话中的待确认写操作。
                </div>
              </div>
            </div>
          ) : pendingItems.length === 0 ? (
            <div className="ks-card flex items-center gap-3 rounded-xl px-5 py-7 text-[13px] text-ink-2">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-ok" />
              <div>
                <div className="font-medium text-ink">当前没有待确认的变更审批</div>
                <div className="mt-0.5 text-[12px] text-muted">
                  当智能体诊断出故障并准备执行回滚、修改或重启等写操作时，工单会自动汇总到这里。
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {pendingItems.map((item) => {
                const { session, agent, approval, rcaSummary } = item;
                const agentName = agent ? extractAgentRef(agent).name : 'auto-ops-agent';
                const prof = getAgentProfile(agentName);
                const isBusy = submittingSessionIds.has(session.id);
                const isRejecting = rejectingId === session.id;
                const isRcaOpen = Boolean(expandedRcaIds[session.id]);
                const isMulti = approval.calls.length > 1;
                const approvedCount = approval.calls.filter(
                  (c) => getCallDecision(session.id, c.id) === 'approve',
                ).length;
                const rejectedCount = approval.calls.length - approvedCount;
                const hasPartialReject = isMulti && rejectedCount > 0;
                const subagentShort = approval.subagentName
                  ? approval.subagentName.split('__NS__').pop()?.replace(/_/g, '-')
                  : undefined;

                return (
                  <div key={session.id} className="ks-card overflow-hidden rounded-xl">
                    <div className="h-[2px] w-full bg-gradient-to-r from-warn via-warn/40 to-transparent" />

                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-well/60 px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1 rounded border border-warn-line bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
                            <Clock className="h-3 w-3" />
                            待审批
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-line-subtle bg-surface px-2 py-0.5 text-[11px] text-ink-2">
                            <Bot className="h-3 w-3 text-muted" />
                            {prof.displayName}
                          </span>
                          {subagentShort && (
                            <span className="rounded border border-line-subtle bg-surface px-2 py-0.5 text-[11px] text-muted">
                              子体: {subagentShort}
                            </span>
                          )}
                          <span className="text-[11.5px] text-muted">
                            {formatRelativeTime(session.updated_at)}
                          </span>
                        </div>
                        <h3 className="mt-1.5 truncate text-[14px] font-semibold text-ink">
                          {getSessionTitle(session)}
                        </h3>
                      </div>

                      <div className="flex items-center gap-2">
                        {approval.subagentSessionId && (
                          <button
                            type="button"
                            onClick={() => onInspectSubagent(approval.subagentSessionId!)}
                            className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
                          >
                            查看子任务
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenSession(session)}
                          className="ks-tap inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink hover:border-line-strong"
                        >
                          <span>进入对话看完整取证</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-3 p-4">
                      {rcaSummary && (
                        <div className="rounded-lg border border-line-subtle bg-well/50">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRcaIds((prev) => ({
                                ...prev,
                                [session.id]: !prev[session.id],
                              }))
                            }
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] text-ink-2 transition-colors hover:text-ink"
                          >
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <FileText className="h-3.5 w-3.5 text-muted" />
                              <span>查看智能体根因分析与变更依据</span>
                            </span>
                            {isRcaOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 text-muted" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-muted" />
                            )}
                          </button>
                          {isRcaOpen && (
                            <div className="max-h-72 overflow-y-auto border-t border-line-subtle bg-surface px-3.5 py-3">
                              <MarkdownView content={rcaSummary} compact />
                            </div>
                          )}
                        </div>
                      )}

                      {approval.calls.map((c) => {
                        const target = extractResourceTarget(c.name, c.args);
                        const callDec = getCallDecision(session.id, c.id);
                        return (
                          <div
                            key={c.id}
                            className="rounded-lg border border-line-subtle bg-well/40 p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded border border-warn-line bg-warn-soft px-2 py-0.5 font-mono text-[12px] font-medium text-warn-ink">
                                  {c.name}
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
                                    onClick={() => setCallDecision(session.id, c.id, 'approve')}
                                    className={`ks-tap rounded px-2 py-0.5 ${
                                      callDec === 'approve'
                                        ? 'bg-ok-soft font-medium text-ok-ink'
                                        : 'text-muted hover:text-ink'
                                    }`}
                                  >
                                    批准
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCallDecision(session.id, c.id, 'reject')}
                                    className={`ks-tap rounded px-2 py-0.5 ${
                                      callDec === 'reject'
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
                              {Object.entries(c.args).map(([k, v]) => {
                                const formatted = prettyFormatValue(v);
                                const multi = formatted.includes('\n');
                                return (
                                  <div key={k} className="text-[12px]">
                                    <span className="font-mono text-[11px] text-muted">
                                      {k}:{' '}
                                    </span>
                                    {multi ? (
                                      <pre className="mt-1 max-h-40 overflow-auto rounded border border-line-subtle bg-code p-2 font-mono text-[11.5px] text-ink">
                                        {formatted}
                                      </pre>
                                    ) : (
                                      <span className="font-mono text-ink">{formatted}</span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            <ApprovalDiffPanel call={c} defaultExpanded />
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-line-subtle bg-well/40 px-4 py-3">
                      {isRejecting ? (
                        <input
                          type="text"
                          autoFocus
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Escape') {
                              setRejectingId(null);
                              setRejectReason('');
                            } else if (e.key === 'Enter' && !isBusy) {
                              e.preventDefault();
                              void handleSubmitReject(item);
                            }
                          }}
                          placeholder="可选：填写拒绝原因（Enter 确认，Esc 取消）..."
                          className="w-full max-w-md rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                        />
                      ) : hasPartialReject ? (
                        <input
                          type="text"
                          value={partialReasons[session.id] || ''}
                          onChange={(e) =>
                            setPartialReasons((prev) => ({
                              ...prev,
                              [session.id]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Enter' && !isBusy) {
                              e.preventDefault();
                              void handleSubmitApprove(item);
                            }
                          }}
                          placeholder={`可选：为已标记拒绝的 ${rejectedCount} 项填写说明...`}
                          className="w-full max-w-md rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                        />
                      ) : (
                        <span className="text-[12px] text-muted">
                          批准后将立即触发执行，并在对话中自动复查集群恢复状态
                        </span>
                      )}

                      <div className="flex items-center gap-2">
                        {!isRejecting ? (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setRejectingId(session.id);
                                setRejectReason('');
                              }}
                              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink-2 hover:border-err-line hover:bg-err-soft hover:text-err-ink disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>{isMulti ? '全部拒绝' : '拒绝'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSubmitApprove(item)}
                              className={`ks-tap inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-50 ${
                                isMulti && approvedCount === 0
                                  ? 'border border-err-line bg-err-soft text-err-ink'
                                  : 'bg-ok-solid text-white hover:bg-ok-solid-hover'
                              }`}
                            >
                              {isBusy ? (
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
                              disabled={isBusy}
                              onClick={() => {
                                setRejectingId(null);
                                setRejectReason('');
                              }}
                              className="ks-tap px-2.5 py-1.5 text-[12px] text-ink-2 hover:text-ink"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSubmitReject(item)}
                              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-err-line bg-err-soft px-3.5 py-1.5 text-[12.5px] font-medium text-err-ink disabled:opacity-50"
                            >
                              {isBusy ? (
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
                );
              })}
            </div>
          )}
        </section>

        {/* Historical Audit Receipts */}
        <section className="space-y-3">
          <h2 className="text-[13.5px] font-semibold text-ink">
            已处理审批记录 ({receiptItems.length})
          </h2>

          {receiptItems.length === 0 ? (
            <div className="ks-card rounded-xl p-4 text-[12.5px] text-muted">
              {loading ? '正在加载历史审批回执...' : '暂无历史审批回执。'}
            </div>
          ) : (
            <div className="ks-card divide-y divide-line-subtle overflow-hidden rounded-xl">
              {receiptItems.map(({ session, agent, receipt, updatedAt }) => {
                const isReject = receipt.decision === 'reject';
                const isMixedBatch = receipt.decision === 'batch';
                const agentName = agent ? extractAgentRef(agent).name : 'agent';
                const reasons = receipt.rejectionReasons
                  ? Array.from(new Set(Object.values(receipt.rejectionReasons).filter(Boolean)))
                  : [];

                return (
                  <div
                    key={`${session.id}-${receipt.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-chip"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {isReject ? (
                          <span className="inline-flex items-center gap-1 rounded bg-err-soft px-2 py-0.5 text-[11px] font-medium text-err-ink">
                            <XCircle className="h-3 w-3" />
                            已拒绝
                          </span>
                        ) : isMixedBatch ? (
                          <span className="inline-flex items-center gap-1 rounded bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
                            <CheckCircle2 className="h-3 w-3" />
                            批量审批 ({receipt.approvedCount ?? 0} 批准 / {receipt.rejectedCount ?? 0} 拒绝)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-ok-soft px-2 py-0.5 text-[11px] font-medium text-ok-ink">
                            <CheckCircle2 className="h-3 w-3" />
                            已批准执行
                          </span>
                        )}
                        <span className="font-mono text-[12px] text-ink">
                          {receipt.calls
                            .map((c) => {
                              const tgt = extractResourceTarget(c.name, c.args);
                              return tgt ? `${c.name} (${tgt})` : c.name;
                            })
                            .join(' · ')}
                        </span>
                      </div>
                      {reasons.length > 0 && (
                        <div className="text-[11.5px] text-err-ink">
                          拒绝说明：{reasons.join('；')}
                        </div>
                      )}
                      <div className="flex items-center gap-2 text-[11.5px] text-muted">
                        <span>{getAgentProfile(agentName).displayName}</span>
                        <span>·</span>
                        <span className="truncate">{getSessionTitle(session)}</span>
                        <span>·</span>
                        <span>{formatRelativeTime(updatedAt)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenSession(session)}
                      className="ks-tap shrink-0 rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink"
                    >
                      查看会话
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
