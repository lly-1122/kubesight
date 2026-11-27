import { useMemo } from 'react';
import { tokenizeCodeLines, type CodeTokenKind } from '@/lib/yamlSerializer';

interface CodeHighlightViewProps {
  code: string;
  format: 'yaml' | 'json';
  maxHeightClass?: string;
}

const TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  plain: 'text-ink-2',
  key: 'text-info-ink font-medium',
  string: 'text-ok-ink',
  number: 'text-warn-ink',
  boolean: 'text-chart-2 font-medium',
  null: 'text-muted italic',
  punctuation: 'text-muted',
  comment: 'text-muted italic',
};

export function CodeHighlightView({
  code,
  format,
  maxHeightClass = 'max-h-[calc(100vh-230px)]',
}: CodeHighlightViewProps) {
  const tokenizedLines = useMemo(() => tokenizeCodeLines(code, format), [code, format]);

  return (
    <div
      className={`${maxHeightClass} overflow-auto rounded-xl border border-line-subtle bg-code font-mono text-[11.5px] leading-[1.6]`}
    >
      <div className="min-w-max py-2.5">
        {tokenizedLines.map((tokens, idx) => (
          <div
            key={idx}
            className="flex px-3 transition-colors hover:bg-chip/60"
          >
            <span className="mr-3.5 inline-block w-8 shrink-0 select-none text-right text-[10.5px] tabular-nums text-muted/65">
              {idx + 1}
            </span>
            <span className="whitespace-pre">
              {tokens.map((tok, tIdx) => (
                <span key={tIdx} className={TOKEN_CLASSES[tok.kind]}>
                  {tok.text}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
