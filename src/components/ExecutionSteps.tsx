import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { copyToClipboard } from '@/lib/clipboard';
import {
  extractResourceTarget,
  formatDurationMs,
  prettyFormatValue,
} from '@/lib/taskParser';
import type { ToolCallItem, TraceStep } from '@/types/kagent';
import { TRUNC } from '@/lib/truncation';

interface ExecutionStepsProps {
  steps: TraceStep[];
  isRunning?: boolean;
  defaultExpanded?: boolean;
  onInspectSubagent?: (subagentSessionId: string) => void;
}

export function ExecutionSteps({
  steps,
  isRunning = false,
  defaultExpanded = false,
  onInspectSubagent,
}: ExecutionStepsProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (steps.length === 0) return null;

  const toolSteps = steps.filter((s) => s.kind === 'tool' && s.tool);
  const runningTools = toolSteps.filter((s) => s.tool?.status === 'running');
  const errorCount = toolSteps.filter((s) => s.tool?.status === 'error').length;
  const latestTool = toolSteps[toolSteps.length - 1]?.tool;
  const latestThought = [...steps].reverse().find((s) => s.kind === 'thought')?.text;
  const totalToolMs = toolSteps.reduce(
    (acc, s) => acc + (!s.tool?.subagentSessionId && s.tool?.durationMs ? s.tool.durationMs : 0),
    0,
  );

  const summaryText = (() => {
    if (isRunning && runningTools.length > 0) {
      const t = runningTools[runningTools.length - 1].tool!;
      const target = extractResourceTarget(t.name, t.args);
      return `正在执行 ${t.name}${target ? ` (${target})` : ''}...`;
    }
    if (isRunning && latestThought) {
      return latestThought.slice(0, 72) + (latestThought.length > 72 ? '…' : '');
    }
    if (toolSteps.length > 0) {
      const timeHint = totalToolMs > 0 ? ` · 工具I/O ${formatDurationMs(totalToolMs)}` : '';
      return `已完成 ${toolSteps.length} 次取证调用${timeHint}${errorCount > 0 ? ` · ${errorCount} 次调用异常` : ''}`;
    }
    return `思考与分析过程 (${steps.length} 步)`;
  })();

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-line-subtle bg-surface">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-chip"
      >
        <div className="flex min-w-0 items-center gap-2">
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-info" />
          ) : errorCount > 0 ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-warn" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
          )}
          <span className="truncate text-[12.5px] font-medium text-ink">
            {summaryText}
          </span>
          {latestTool && !isRunning && (
            <span className="hidden rounded bg-chip px-1.5 py-0.5 font-mono text-[10.5px] text-muted sm:inline">
              {steps.length} 步轨迹
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted">
          <span>{expanded ? '收起' : '查看过程'}</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </div>
      </button>

      {expanded && (
        <div className="divide-y divide-line-subtle border-t border-line-subtle bg-well/40 px-3 py-1.5 animate-fade-in">
          {steps.map((step) =>
            step.kind === 'thought' ? (
              <div key={step.id} className="flex items-start gap-2.5 py-2 text-[12.5px] text-ink-2">
                <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                <p className="leading-relaxed">{step.text}</p>
              </div>
            ) : step.tool ? (
              <ToolRow
                key={step.id}
                tool={step.tool}
                onInspectSubagent={onInspectSubagent}
              />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

function ToolRow({
  tool,
  onInspectSubagent,
}: {
  tool: ToolCallItem;
  onInspectSubagent?: (subagentSessionId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const target = extractResourceTarget(tool.name, tool.args);

  const statusBadge = (() => {
    switch (tool.status) {
      case 'running':
        return (
          <span className="inline-flex items-center gap-1 rounded bg-info-soft px-1.5 py-0.5 text-[10.5px] text-info-ink">
            <Loader2 className="h-2.5 w-2.5 animate-spin" />
            运行中
          </span>
        );
      case 'pending_approval':
        return (
          <span className="inline-flex items-center gap-1 rounded bg-warn-soft px-1.5 py-0.5 text-[10.5px] text-warn-ink">
            <Clock className="h-2.5 w-2.5" />
            待审批
          </span>
        );
      case 'approved':
        return (
          <span className="inline-flex items-center gap-1 rounded bg-ok-soft px-1.5 py-0.5 text-[10.5px] text-ok-ink">
            已批准
          </span>
        );
      case 'rejected':
        return (
          <span className="inline-flex items-center gap-1 rounded bg-err-soft px-1.5 py-0.5 text-[10.5px] text-err-ink">
            已拒绝
          </span>
        );
      case 'error':
        return (
          <span className="inline-flex items-center gap-1 rounded bg-err-soft px-1.5 py-0.5 text-[10.5px] text-err-ink">
            报错
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded bg-chip px-1.5 py-0.5 text-[10.5px] text-muted">
            完成
          </span>
        );
    }
  })();

  const handleCopyPayload = async () => {
    const content = `Tool: ${tool.name}\n\nArgs:\n${prettyFormatValue(tool.args)}\n\nOutput:\n${tool.responseText || ''}`;
    const ok = await copyToClipboard(content);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="py-1.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left transition-colors hover:bg-chip"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <Wrench className="h-3 w-3 shrink-0 text-muted" />
          <span className="truncate font-mono text-[12px] text-ink">{tool.name}</span>
          {target && (
            <span className="truncate rounded bg-chip px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
              {target}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {tool.durationMs !== undefined && (
            <span className="font-mono text-[10.5px] tabular-nums text-muted">
              {formatDurationMs(tool.durationMs)}
            </span>
          )}
          {tool.subagentSessionId && onInspectSubagent && (
            <button
              type="button"
              onClick={() => onInspectSubagent(tool.subagentSessionId!)}
              className="ks-tap rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
            >
              查看子任务
            </button>
          )}
          {statusBadge}
        </div>
      </div>

      {open && (
        <div className="mt-1.5 ml-5 space-y-2 rounded-md border border-line-subtle bg-surface p-2.5 animate-fade-in">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted">调用参数</span>
            <button
              type="button"
              onClick={() => void handleCopyPayload()}
              className="ks-tap inline-flex items-center gap-1 text-[11px] text-muted hover:text-ink"
            >
              {copied ? <Check className="h-3 w-3 text-ok" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? '已复制' : '复制详情'}</span>
            </button>
          </div>
          <pre className="max-h-40 overflow-auto rounded bg-code p-2 font-mono text-[11.5px] leading-relaxed text-ink">
            {(() => {
              const argsText = prettyFormatValue(tool.args) || '{}';
              return argsText.length > TRUNC.UI_TOOL_ARGS_PREVIEW
                ? `${argsText.slice(0, TRUNC.UI_TOOL_ARGS_PREVIEW)}\n… (参数较长已截断；共 ${argsText.length} 字符，可点“复制详情”获取完整内容)`
                : argsText;
            })()}
          </pre>

          {tool.responseText && (
            <>
              <div className="text-[11px] font-medium text-muted">返回结果</div>
              <pre
                className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded p-2 font-mono text-[11.5px] leading-relaxed ${
                  tool.status === 'error'
                    ? 'bg-err-soft text-err-ink'
                    : 'bg-code text-ink-2'
                }`}
              >
                {tool.responseText.length > TRUNC.UI_TOOL_RESPONSE_PREVIEW
                  ? `${tool.responseText.slice(0, TRUNC.UI_TOOL_RESPONSE_PREVIEW)}\n... (已截断，共 ${tool.responseText.length} 字符)`
                  : tool.responseText}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
