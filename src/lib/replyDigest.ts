export type ReplyTone = 'ok' | 'warn' | 'err' | 'info';

export interface ReplyDigest {
  isVerbose: boolean;
  tone: ReplyTone;
  statusLabel: string;
  headline: string;
  bullets: string[];
  charCount: number;
}

function stripMarkdownNoise(line: string): string {
  return line
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+[.)、]\s*/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectReplyTone(raw: string): { tone: ReplyTone; statusLabel: string } {
  if (/🔴|故障|异常等待|ImagePullBackOff|CrashLoopBackOff|OOMKilled|ErrImagePull|NotReady|ProgressDeadlineExceeded/i.test(raw)) {
    if (/已恢复|恢复正常|均正常|0\s*异常|全部就绪/.test(raw) && !/仍处于|未恢复|等待审批/.test(raw)) {
      return { tone: 'ok', statusLabel: '已恢复正常' };
    }
    return { tone: 'err', statusLabel: '发现异常故障' };
  }
  if (/🟡|警告|需关注|风险|待审批|等待.*审批|input-required/i.test(raw)) {
    return { tone: 'warn', statusLabel: '需关注 / 待确认' };
  }
  if (/🟢|健康|正常|全部\s*Running|1\/1\s*Running|均处于\s*Running/i.test(raw)) {
    return { tone: 'ok', statusLabel: '状态正常' };
  }
  return { tone: 'info', statusLabel: '排查结论速览' };
}

/**
 * Condenses long, multi-section or table-heavy LLM troubleshooting essays into a crisp
 * 3-second scannable summary (headline + up to 4 clean bullets) while keeping short replies intact.
 */
export function buildReplyDigest(markdown: string): ReplyDigest {
  const text = (markdown || '').trim();
  const charCount = text.replace(/\s+/g, '').length;
  const { tone, statusLabel } = detectReplyTone(text);

  const headingCount = (text.match(/^#{1,4}\s+/gm) || []).length;
  const tableRowCount = (text.match(/^\|.+\|$/gm) || []).length;
  const isVerbose = charCount > 460 || headingCount >= 2 || tableRowCount >= 3;

  if (!isVerbose) {
    return {
      isVerbose: false,
      tone,
      statusLabel,
      headline: '',
      bullets: [],
      charCount,
    };
  }

  // Strip fenced code blocks before extracting summary lines
  const withoutCode = text.replace(/```[\s\S]*?```/g, '');
  const rawLines = withoutCode.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const candidateLines: string[] = [];
  for (const line of rawLines) {
    // Skip Markdown table rows and horizontal rules
    if (line.startsWith('|') || /^[-=_*]{3,}$/.test(line)) continue;
    // Skip all Markdown section headings so headline always picks a substantive conclusion sentence
    if (/^#{1,6}\s+/.test(line)) {
      continue;
    }

    const cleaned = stripMarkdownNoise(line);
    if (cleaned.length < 6) continue;
    candidateLines.push(cleaned);
  }

  const headlineRaw = candidateLines[0] || '已完成集群状态排查，请查看下方要点。';
  const headline =
    headlineRaw.length > 105 ? `${headlineRaw.slice(0, 105)}…` : headlineRaw;

  const bullets: string[] = [];
  const seen = new Set<string>([headlineRaw.slice(0, 24)]);

  // Prefer lines mentioning root cause, action, or concrete findings
  const prioritized = [
    ...candidateLines.slice(1).filter((l) => /根因|原因|建议|修复|审批|回滚|事件|状态|Pod|Deployment/i.test(l)),
    ...candidateLines.slice(1),
  ];

  for (const item of prioritized) {
    if (bullets.length >= 4) break;
    const prefixKey = item.slice(0, 22);
    if (seen.has(prefixKey)) continue;
    seen.add(prefixKey);
    bullets.push(item.length > 96 ? `${item.slice(0, 96)}…` : item);
  }

  return {
    isVerbose: true,
    tone,
    statusLabel,
    headline,
    bullets,
    charCount,
  };
}
