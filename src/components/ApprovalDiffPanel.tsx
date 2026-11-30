import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  GitCompareArrows,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  computeApprovalDiff,
  extractApprovalDiffTarget,
  type ComputedApprovalDiff,
} from '@/lib/approvalDiff';
import { fetchK8sSingleResource } from '@/lib/k8sProxyApi';
import type { ApprovalCallItem } from '@/types/kagent';

interface ApprovalDiffPanelProps {
  call: ApprovalCallItem;
  defaultExpanded?: boolean;
  compact?: boolean;
}

export function ApprovalDiffPanel({
  call,
  defaultExpanded = true,
  compact = false,
}: ApprovalDiffPanelProps) {
  const argsSig = JSON.stringify(call.args ?? {});
  const callKey = `${call.id}|${call.name}|${argsSig}`;
  // Stabilize target across parent polling renders that create fresh `call` object identities
  const target = useMemo(() => {
    const parsedArgs = JSON.parse(argsSig) as Record<string, unknown>;
    return extractApprovalDiffTarget({ id: call.id, name: call.name, args: parsedArgs });
  }, [call.id, call.name, argsSig]);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestKey = target ? `${callKey}#${refreshNonce}` : '';
  const [loadedKey, setLoadedKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<ComputedApprovalDiff | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);

  const loading = Boolean(target) && loadedKey !== requestKey;

  useEffect(() => {
    if (!target) return;
    const ctrl = new AbortController();
    const curKey = `${callKey}#${refreshNonce}`;
    void fetchK8sSingleResource(target.apiPath, ctrl.signal).then((res) => {
      if (ctrl.signal.aborted) return;
      if (res.error && res.error !== 'aborted') {
        setError(res.error);
        setDiff(null);
      } else {
        setError(null);
        setDiff(computeApprovalDiff(target, res.resource, res.notFound));
      }
      setLoadedKey(curKey);
    });
    return () => ctrl.abort();
  }, [target, callKey, refreshNonce]);

  if (!target) return null;

  const badgeClass =
    diff?.status === 'delete'
      ? 'border-err-line bg-err-soft text-err-ink'
      : diff?.status === 'create'
        ? 'border-ok-line bg-ok-soft text-ok-ink'
        : diff?.status === 'changed'
          ? 'border-warn-line bg-warn-soft text-warn-ink'
          : 'border-line-subtle bg-chip text-muted';

  return (
    <div className="mt-2.5 overflow-hidden rounded-lg border border-line-subtle bg-surface">
      {/* Diff Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-well/65 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 text-left text-[11.5px] font-medium text-ink hover:opacity-85"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <GitCompareArrows className="h-3.5 w-3.5 shrink-0 text-chart-1" />
          <span>改前 vs 改后 Diff 对比</span>
          {loading ? (
            <span className="inline-flex items-center gap-1 rounded border border-line-subtle bg-surface px-1.5 py-px text-[10.5px] font-normal text-muted">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              拉取线上基准...
            </span>
          ) : error ? (
            <span className="rounded border border-line-subtle bg-chip px-1.5 py-px text-[10.5px] font-normal text-muted">
              线上基准暂不可达
            </span>
          ) : diff ? (
            <span className={`rounded border px-1.5 py-px text-[10.5px] font-medium ${badgeClass}`}>
              {diff.summary}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => setRefreshNonce((n) => n + 1)}
          disabled={loading}
          title="重新拉取线上当前状态进行对比"
          className="ks-tap inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted hover:bg-chip hover:text-ink disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          <span>重拉线上状态</span>
        </button>
      </div>

      {expanded && (
        <div className="space-y-2 p-2.5">
          {loading && !diff ? (
            <div className="flex items-center gap-2 py-2 text-[11.5px] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
              <span>正在从集群读取 {target.namespace ? `${target.namespace}/` : ''}{target.resourceName} 当前线上状态...</span>
            </div>
          ) : error ? (
            <div className="rounded-md border border-line-subtle bg-well px-2.5 py-2 text-[11.5px] text-muted">
              无法读取线上基准状态（{error}），请参考上方原始调用参数审阅变更。
            </div>
          ) : diff ? (
            <>
              {/* Key Field Before -> After Summary */}
              {diff.fieldChanges.length > 0 && (
                <div className="space-y-1">
                  {diff.fieldChanges.map((fc) => (
                    <div
                      key={fc.path}
                      className="flex flex-wrap items-center gap-1.5 rounded-md border border-line-subtle bg-well/60 px-2 py-1 font-mono text-[11px]"
                    >
                      <span className="font-semibold text-ink-2">{fc.path}</span>
                      <span className="rounded bg-err-soft px-1.5 py-0.5 text-err-ink line-through decoration-err/60">
                        {fc.before}
                      </span>
                      <ArrowRight className="h-3 w-3 shrink-0 text-muted" />
                      <span className="rounded bg-ok-soft px-1.5 py-0.5 font-semibold text-ok-ink">
                        {fc.after}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Unified Line-by-Line Diff Block */}
              {diff.diffLines.length > 0 && (
                <div
                  className={`${
                    compact ? 'max-h-36' : 'max-h-56'
                  } overflow-auto rounded-lg border border-line-subtle bg-code font-mono text-[11px] leading-[1.55]`}
                >
                  <div className="min-w-max py-1.5">
                    {diff.diffLines.map((line, idx) => {
                      const rowClass =
                        line.kind === 'removed'
                          ? 'bg-err-soft/70 text-err-ink'
                          : line.kind === 'added'
                            ? 'bg-ok-soft/75 text-ok-ink'
                            : 'text-ink-2';
                      const marker =
                        line.kind === 'removed' ? '-' : line.kind === 'added' ? '+' : ' ';
                      return (
                        <div key={idx} className={`flex px-2.5 ${rowClass}`}>
                          <span className="mr-2 inline-block w-3 shrink-0 select-none font-bold">
                            {marker}
                          </span>
                          <span className="whitespace-pre">{line.text}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
