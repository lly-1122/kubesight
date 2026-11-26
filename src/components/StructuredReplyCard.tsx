import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  XOctagon,
} from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { buildReplyDigest } from '@/lib/replyDigest';
import { CopyTextButton, MarkdownView } from './MarkdownView';

function renderInlineTokens(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="mx-0.5 rounded bg-chip px-1 py-px font-mono text-[0.9em] font-normal text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

interface StructuredReplyCardProps {
  content: string;
  isStreaming?: boolean;
  label?: string;
}

export function StructuredReplyCard({
  content,
  isStreaming = false,
  label,
}: StructuredReplyCardProps) {
  const [expandedFull, setExpandedFull] = useState(false);

  const digest = useMemo(() => buildReplyDigest(content), [content]);

  // While streaming tokens live, render Markdown directly so text flows naturally
  if (isStreaming || !digest.isVerbose) {
    return (
      <div className="ks-card rounded-xl p-4 sm:p-4.5">
        {label && (
          <div className="mb-2 flex items-center justify-between border-b border-line-subtle pb-2">
            <span className="text-[11px] font-medium text-muted">{label}</span>
            <CopyTextButton text={content} label="复制" />
          </div>
        )}
        <MarkdownView content={content} />
      </div>
    );
  }

  const toneStyles = {
    err: {
      badge: 'border-err-line bg-err-soft text-err-ink',
      border: 'border-l-[3px] border-l-err',
      icon: XOctagon,
    },
    warn: {
      badge: 'border-warn-line bg-warn-soft text-warn-ink',
      border: 'border-l-[3px] border-l-warn',
      icon: AlertTriangle,
    },
    ok: {
      badge: 'border-ok-line bg-ok-soft text-ok-ink',
      border: 'border-l-[3px] border-l-ok',
      icon: CheckCircle2,
    },
    info: {
      badge: 'border-info-line bg-info-soft text-info-ink',
      border: 'border-l-[3px] border-l-chart-1',
      icon: FileText,
    },
  }[digest.tone];

  const ToneIcon = toneStyles.icon;

  return (
    <div className={`ks-card overflow-hidden rounded-xl ${toneStyles.border}`}>
      {/* Crisp 3-Second Triage Digest */}
      <div className="space-y-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${toneStyles.badge}`}
            >
              <ToneIcon className="h-3 w-3" />
              <span>{digest.statusLabel}</span>
            </span>
            {label && <span className="text-[11px] text-muted">· {label}</span>}
          </div>

          <span className="text-[11px] tabular-nums text-muted">
            已提炼核心要点（原文约 {digest.charCount} 字）
          </span>
        </div>

        {/* Core 1-Line Headline */}
        <div className="text-[13.5px] font-semibold leading-snug text-ink">
          {renderInlineTokens(digest.headline)}
        </div>

        {/* Up to 4 Scannable Key Bullets */}
        {digest.bullets.length > 0 && (
          <ul className="space-y-1.5 pt-0.5 text-[12.5px] leading-relaxed text-ink-2">
            {digest.bullets.map((b, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted/70" />
                <span>{renderInlineTokens(b)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Collapsible Full Report Drawer */}
      <div className="border-t border-line-subtle bg-well/50 px-4 py-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setExpandedFull((v) => !v)}
            className="ks-tap inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink-2 hover:text-ink"
          >
            {expandedFull ? (
              <>
                <ChevronUp className="h-3.5 w-3.5 text-muted" />
                <span>收起完整排查原文</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5 text-muted" />
                <span>展开查看完整排查细节与表格</span>
              </>
            )}
          </button>

          <CopyTextButton text={content} label="复制全文" />
        </div>
      </div>

      {expandedFull && (
        <div className="border-t border-line-subtle bg-surface p-4 sm:p-5 animate-fade-in">
          <MarkdownView content={content} />
        </div>
      )}
    </div>
  );
}
