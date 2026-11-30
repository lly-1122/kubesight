import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { copyToClipboard } from '@/lib/clipboard';
import { sanitizeMarkdownHref } from '@/lib/safeMarkdownUrl';

export function CopyTextButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  iconOnly = false,
  title,
  className = '',
}: {
  text: string;
  label?: string;
  copiedLabel?: string;
  iconOnly?: boolean;
  title?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title={copied ? copiedLabel : (title ?? label)}
      aria-label={copied ? copiedLabel : (title ?? label)}
      className={`ks-tap inline-flex items-center gap-1 rounded-md text-muted transition-colors hover:bg-chip-hover hover:text-ink ${
        iconOnly ? 'p-1.5 text-[11px]' : 'px-1.5 py-0.5 text-[11px]'
      } ${copied ? 'text-ok-ink' : ''} ${className}`}
    >
      {copied ? (
        <Check className={iconOnly ? 'h-3.5 w-3.5 text-ok' : 'h-3 w-3 text-ok'} />
      ) : (
        <Copy className={iconOnly ? 'h-3.5 w-3.5' : 'h-3 w-3'} />
      )}
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}

interface MarkdownViewProps {
  content: string;
  compact?: boolean;
}

export function MarkdownView({ content, compact = false }: MarkdownViewProps) {
  if (!content.trim()) return null;

  return (
    <div
      className={`kubesight-md text-ink-2 ${
        compact ? 'text-[13px] leading-6' : 'text-[14px] leading-[1.74]'
      }`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mb-3 mt-5 border-b border-line-subtle pb-2 text-[17.5px] font-semibold tracking-tight text-ink first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mb-2.5 mt-5 flex items-center gap-2 text-[15.5px] font-semibold tracking-tight text-ink first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mb-2 mt-4 text-[14px] font-semibold text-ink first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="mb-1.5 mt-3 text-[13.5px] font-semibold text-ink">
              {children}
            </h4>
          ),
          p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
          ul: ({ children }) => (
            <ul className="my-2.5 list-disc space-y-1.5 pl-5 marker:text-muted">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2.5 list-decimal space-y-1.5 pl-5 marker:text-muted">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-[1.68]">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-ink">{children}</strong>
          ),
          hr: () => <hr className="my-4 border-line-subtle" />,
          blockquote: ({ children }) => (
            <blockquote className="my-3 rounded-r-md border-l-2 border-line-strong bg-chip px-3.5 py-2 text-ink-2">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => {
            const safeHref = sanitizeMarkdownHref(href);
            if (!safeHref) {
              return <span className="text-muted underline decoration-dotted">{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-info-ink underline decoration-info-line underline-offset-2 hover:opacity-85"
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="my-3.5 overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full border-collapse text-left text-[12.5px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-line bg-well text-[11.5px] font-medium text-ink-2">
              {children}
            </thead>
          ),
          tr: ({ children }) => (
            <tr className="border-b border-line-subtle last:border-none hover:bg-chip">
              {children}
            </tr>
          ),
          th: ({ children }) => <th className="whitespace-nowrap px-3 py-2 font-medium">{children}</th>,
          td: ({ children }) => <td className="px-3 py-2 align-top text-ink">{children}</td>,
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const raw = String(children).replace(/\n$/, '');
            const match = /language-([\w-]+)/.exec(className || '');
            const isBlock = Boolean(match) || raw.includes('\n');
            if (!isBlock) {
              return (
                <code className="break-words rounded bg-chip px-1.5 py-[1px] font-mono text-[0.86em] text-ink ring-1 ring-inset ring-line-subtle">
                  {children}
                </code>
              );
            }
            const lang = match?.[1] || 'text';
            return <CodeBlock lang={lang} code={raw} />;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }): ReactNode {
  return (
    <div className="my-3 overflow-hidden rounded-lg border border-line bg-code">
      <div className="flex items-center justify-between border-b border-line-subtle bg-well/70 px-3 py-1.5">
        <span className="font-mono text-[10.5px] uppercase tracking-wider text-muted">
          {lang}
        </span>
        <CopyTextButton text={code} />
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12px] leading-[1.62] text-ink">
        <code>{code}</code>
      </pre>
    </div>
  );
}
