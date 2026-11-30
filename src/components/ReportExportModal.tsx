import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_INCIDENT_REPORT_PROMPT } from '@/config/brand';
import { copyToClipboard } from '@/lib/clipboard';
import { getSessionTasks } from '@/lib/kagentApi';
import {
  buildFallbackIncidentBrief,
  buildSessionDigestForReport,
  redactSensitiveText,
  streamIncidentReport,
} from '@/lib/reportGenerator';
import type { ParsedSession } from '@/lib/taskParser';
import type { A2ATask } from '@/types/kagent';
import { MarkdownView } from './MarkdownView';

interface ReportExportModalProps {
  open: boolean;
  onClose: () => void;
  sessionTitle: string;
  agentDisplayName: string;
  parsed: ParsedSession;
}

function makeSafeFilename(title: string): string {
  const clean = title
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate(),
  ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes(),
  ).padStart(2, '0')}`;
  return `K8s故障处置简报_${clean || 'session'}_${stamp}.md`;
}

export function ReportExportModal({
  open,
  onClose,
  sessionTitle,
  agentDisplayName,
  parsed,
}: ReportExportModalProps) {
  const [reportMd, setReportMd] = useState('');
  const [generating, setGenerating] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState(DEFAULT_INCIDENT_REPORT_PROMPT);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const hasAutoStartedRef = useRef(false);

  const runGenerate = useCallback(
    async (overridePrompt?: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setGenerating(true);
      setErrorNote(null);
      setReportMd('');

      try {
        // Fetch any linked child subagent tasks so orchestrated sessions have full evidence
        const subagentTasksMap: Record<string, A2ATask[]> = {};
        if (parsed.subagentSessionIds.length > 0) {
          await Promise.allSettled(
            parsed.subagentSessionIds.slice(0, 4).map(async (subId) => {
              const list = await getSessionTasks(subId);
              subagentTasksMap[subId] = list;
            }),
          );
        }

        const digest = buildSessionDigestForReport({
          sessionTitle,
          agentDisplayName,
          parsed,
          subagentTasksMap,
        });

        const finalMd = await streamIncidentReport({
          digest,
          promptTemplate: (overridePrompt ?? promptText).trim() || DEFAULT_INCIDENT_REPORT_PROMPT,
          signal: controller.signal,
          onUpdate: (partial) => setReportMd(partial),
        });
        setReportMd(finalMd);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        const fallback = buildFallbackIncidentBrief({ sessionTitle, parsed });
        setReportMd(fallback);
        setErrorNote(
          `模型流式提炼暂不可用（${err instanceof Error ? err.message : '请求失败'}），已自动生成本地脱敏结构化简报，可直接微调导出。`,
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setGenerating(false);
        }
      }
    },
    [agentDisplayName, parsed, promptText, sessionTitle],
  );

  // Trigger initial generation automatically when modal opens
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      hasAutoStartedRef.current = false;
      return;
    }
    if (!hasAutoStartedRef.current) {
      hasAutoStartedRef.current = true;
      void runGenerate();
    }
  }, [open, runGenerate]);

  // Escape key handler
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  // Count CJK characters + contiguous alphanumeric/symbol tokens (excluding Markdown formatting syntax)
  const strippedForCount = reportMd.replace(/[#*>`~_-]+/g, ' ');
  const cjkCount = (strippedForCount.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  const wordCount = (strippedForCount.match(/[A-Za-z0-9./:=[\]]+/g) || []).length;
  const charCount = cjkCount + wordCount;

  const handleCopy = async () => {
    if (!reportMd.trim()) return;
    const ok = await copyToClipboard(reportMd);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleDownloadMd = () => {
    if (!reportMd.trim()) return;
    const blob = new Blob([reportMd.endsWith('\n') ? reportMd : `${reportMd}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = makeSafeFilename(sessionTitle);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    if (!reportMd.trim()) return;
    const escaped = redactSensitiveText(reportMd)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>K8s 故障处置简报 - ${sessionTitle.replace(/[<>&"]/g, '')}</title>
<style>
  body { font-family: "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; color: #111318; max-width: 720px; margin: 36px auto; padding: 0 24px; line-height: 1.75; }
  h1 { font-size: 20px; border-bottom: 1px solid #e5e7eb; padding-bottom: 10px; margin-bottom: 16px; }
  .meta { font-size: 12px; color: #6b7280; margin-bottom: 20px; }
  pre { white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; }
</style>
</head>
<body>
  <h1>K8s 故障处置简报</h1>
  <div class="meta">会话：${sessionTitle.replace(/[<>&"]/g, '')} · 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}</div>
  <pre>${escaped}</pre>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`;
    const win = window.open('', '_blank', 'width=820,height=720');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ks-modal-panel flex max-h-[88vh] w-full max-w-[720px] flex-col overflow-hidden rounded-xl border border-line bg-elevated">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line-subtle bg-chip text-ink">
              <FileText className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-[14px] font-semibold text-ink">
                导出《K8s 故障处置简报》
              </h2>
              <p className="truncate text-[11px] text-muted">{sessionTitle}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="flex items-center rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'preview'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                排版预览
              </button>
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'source'
                    ? 'bg-surface text-ink shadow-xs'
                    : 'text-muted hover:text-ink'
                }`}
              >
                Markdown 源码
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭简报弹窗"
              className="ks-tap rounded-md p-1.5 text-muted hover:bg-chip-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Collapsible Prompt Configurator */}
        <div className="border-b border-line-subtle bg-well/60 px-4 py-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setPromptOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-2 hover:text-ink"
            >
              <SlidersHorizontal className="h-3 w-3 text-muted" />
              <span>
                生成提示词模板（已启用敏感信息{' '}
                <code className="rounded bg-chip px-1 py-0.5 font-mono text-[10.5px] text-ink">
                  [REDACTED]
                </code>{' '}
                自动脱敏）
              </span>
              {promptOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-muted" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-muted" />
              )}
            </button>

            <div className="flex items-center gap-2 text-[11px] tabular-nums">
              {reportMd && (
                <span
                  className={
                    charCount <= 320 ? 'text-ok-ink font-medium' : 'text-warn-ink font-medium'
                  }
                >
                  约 {charCount} 字
                </span>
              )}
              <button
                type="button"
                disabled={generating}
                onClick={() => void runGenerate()}
                className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${generating ? 'animate-spin' : ''}`} />
                <span>重新生成</span>
              </button>
            </div>
          </div>

          {promptOpen && (
            <div className="mt-2 space-y-2 pb-1">
              <textarea
                rows={7}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                className="w-full rounded-lg border border-line bg-surface p-2.5 font-mono text-[11.5px] leading-relaxed text-ink focus:border-line-strong focus:outline-none"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPromptText(DEFAULT_INCIDENT_REPORT_PROMPT)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted hover:text-ink"
                >
                  <RotateCcw className="h-3 w-3" />
                  恢复默认模板
                </button>
                <button
                  type="button"
                  disabled={generating}
                  onClick={() => {
                    setPromptOpen(false);
                    void runGenerate(promptText);
                  }}
                  className="ks-tap rounded-md bg-cta px-2.5 py-1 text-[11.5px] font-medium text-cta-fg hover:bg-cta-hover disabled:opacity-50"
                >
                  按此提示词生成
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Report Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {errorNote && (
            <div className="mb-3 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-[12px] text-warn-ink">
              {errorNote}
            </div>
          )}

          {generating && !reportMd ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-[13px] text-muted">
              <Loader2 className="h-5 w-5 animate-spin text-info" />
              <span>正在汇总完整取证工具链与审批记录，生成处置简报...</span>
            </div>
          ) : viewMode === 'source' ? (
            <textarea
              value={reportMd}
              onChange={(e) => setReportMd(e.target.value)}
              rows={13}
              placeholder="简报 Markdown 内容..."
              className="w-full rounded-lg border border-line bg-code p-3.5 font-mono text-[12.5px] leading-relaxed text-ink focus:border-line-strong focus:outline-none"
            />
          ) : (
            <div className="rounded-xl border border-line-subtle bg-surface p-4 sm:p-5">
              <MarkdownView content={reportMd || '暂无内容'} />
              {generating && (
                <div className="mt-3 flex items-center gap-1.5 text-[11.5px] text-info-ink">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>正在流式生成...</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Export Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle bg-well/50 px-4 py-3">
          <span className="text-[11.5px] text-muted">
            不会向当前排障会话写入多余对话，支持直接复制或归档
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!reportMd.trim()}
              onClick={handlePrint}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>打印 / PDF</span>
            </button>

            <button
              type="button"
              disabled={!reportMd.trim()}
              onClick={() => void handleCopy()}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-ok" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? '已复制' : '复制 Markdown'}</span>
            </button>

            <button
              type="button"
              disabled={!reportMd.trim()}
              onClick={handleDownloadMd}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-3.5 py-1.5 text-[12px] font-semibold text-cta-fg hover:bg-cta-hover disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span>下载 .md 简报</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
