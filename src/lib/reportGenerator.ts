import { BRAND, DEFAULT_INCIDENT_REPORT_PROMPT } from '../config/brand.ts';
import type { A2AMessage, A2ATask } from '../types/kagent.ts';
import {
  createSession,
  deleteSession,
  generateId,
  REPORT_TMP_SESSION_NAME,
  streamA2AMessage,
} from './kagentApi.ts';
import {
  applyStreamEvent,
  extractResourceTarget,
  parseSessionTasks,
  type ParsedSession,
} from './taskParser.ts';
import { TRUNC } from './truncation.ts';

/**
 * Redacts common credentials, API keys, tokens, passwords, and Bearer headers with `[REDACTED]`.
 */
export function redactSensitiveText(input: string): string {
  if (!input) return '';
  let out = input;

  // Authorization: Bearer xxx / Basic xxx
  out = out.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    '$1 [REDACTED]',
  );

  // Common vendor key prefixes (sk-..., ghp_..., gho_..., xoxb-..., AIza...)
  out = out.replace(
    /\b(sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g,
    '[REDACTED]',
  );

  // Telegram bot URL token: bot123456:ABC-DEF...
  out = out.replace(/\bbot\d{6,}:[A-Za-z0-9_-]{12,}\b/g, 'bot[REDACTED]');

  // URL user:password@host
  out = out.replace(/(\bhttps?:\/\/[^/\s:@]+):([^/\s@]+)@/gi, '$1:[REDACTED]@');

  // JSON or YAML or ENV style key/value pairs for sensitive field names
  out = out.replace(
    /((?:["']?\b(?:api[_-]?key|apikey|(?:access|refresh|auth|bot|id|bearer)[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|private[_-]?key|openai[_-]?api[_-]?key|telegram[_-]?bot[_-]?token)\b["']?)\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,}\]\r\n]+)/gi,
    '$1[REDACTED]',
  );

  return out;
}

function summarizeToolOutput(raw?: string): string {
  if (!raw) return '无输出';
  const cleaned = redactSensitiveText(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '无输出';
  return cleaned.length > 220 ? `${cleaned.slice(0, 220)}…` : cleaned;
}

export interface DigestInput {
  sessionTitle: string;
  agentDisplayName: string;
  parsed: ParsedSession;
  subagentTasksMap?: Record<string, A2ATask[]>;
}

/**
 * Serializes a complete session (including tool calls, subagent traces, and approval records)
 * into a compact, redacted factual digest for LLM summarization.
 */
export function buildSessionDigestForReport({
  sessionTitle,
  agentDisplayName,
  parsed,
  subagentTasksMap = {},
}: DigestInput): string {
  const lines: string[] = [
    `会话标题: ${redactSensitiveText(sessionTitle)}`,
    `主智能体: ${agentDisplayName}`,
    `轮次数: ${parsed.turns.length}`,
  ];

  parsed.turns.forEach((turn, idx) => {
    lines.push(`\n--- 第 ${idx + 1} 轮 (任务状态: ${turn.state}) ---`);
    if (turn.userText) {
      lines.push(`用户/告警输入:\n${redactSensitiveText(turn.userText.slice(0, 800))}`);
    }

    const toolSteps = turn.steps.filter((s) => s.kind === 'tool' && s.tool);
    if (toolSteps.length > 0) {
      lines.push('工具调用记录:');
      for (const s of toolSteps) {
        const t = s.tool!;
        const target = extractResourceTarget(t.name, t.args) || '';
        const argSummary = redactSensitiveText(JSON.stringify(t.args)).slice(0, 240);
        lines.push(
          `- [${t.status}] ${t.name}${target ? ` (${target})` : ''} | 参数: ${argSummary} | 结果摘要: ${summarizeToolOutput(t.responseText)}`,
        );

        if (t.subagentSessionId && subagentTasksMap[t.subagentSessionId]) {
          const subParsed = parseSessionTasks(subagentTasksMap[t.subagentSessionId]);
          for (const st of subParsed.turns) {
            const subTools = st.steps.filter((x) => x.kind === 'tool' && x.tool);
            for (const subStep of subTools) {
              const subTool = subStep.tool!;
              const subTarget = extractResourceTarget(subTool.name, subTool.args) || '';
              lines.push(
                `  ↳ [子智能体 ${subTool.status}] ${subTool.name}${subTarget ? ` (${subTarget})` : ''} | 结果摘要: ${summarizeToolOutput(subTool.responseText)}`,
              );
            }
            for (const rep of st.intermediateReports) {
              lines.push(`  ↳ 子智能体阶段分析:\n${redactSensitiveText(rep.slice(0, 900))}`);
            }
            if (st.finalReport) {
              lines.push(`  ↳ 子智能体最终结论:\n${redactSensitiveText(st.finalReport.slice(0, 900))}`);
            }
          }
        }
      }
    }

    if (turn.approvalReceipts.length > 0) {
      lines.push('已处理人工审批记录:');
      for (const rec of turn.approvalReceipts) {
        const callsDesc = rec.calls
          .map((c) => {
            const tgt = extractResourceTarget(c.name, c.args);
            const argStr = redactSensitiveText(JSON.stringify(c.args)).slice(0, 200);
            return `${c.name}${tgt ? ` (${tgt})` : ''} ${argStr}`;
          })
          .join('; ');
        const reasonStr = rec.rejectionReasons
          ? Object.values(rec.rejectionReasons).filter(Boolean).join('; ')
          : '';
        lines.push(
          `- 决定=${rec.decision}${
            rec.decision === 'batch'
              ? ` (批准${rec.approvedCount ?? 0}/拒绝${rec.rejectedCount ?? 0})`
              : ''
          } | 操作=${callsDesc}${reasonStr ? ` | 拒绝原因=${redactSensitiveText(reasonStr)}` : ''}`,
        );
      }
    }

    for (const rep of turn.intermediateReports) {
      lines.push(`阶段报告:\n${redactSensitiveText(rep.slice(0, 1200))}`);
    }

    if (turn.finalReport) {
      lines.push(`本轮结论:\n${redactSensitiveText(turn.finalReport.slice(0, 1400))}`);
    }

    if (turn.errorMessage) {
      lines.push(`任务报错: ${redactSensitiveText(turn.errorMessage)}`);
    }
  });

  if (parsed.pendingApproval) {
    const pendingDesc = parsed.pendingApproval.calls
      .map((c) => {
        const tgt = extractResourceTarget(c.name, c.args);
        return `${c.name}${tgt ? ` (${tgt})` : ''} ${redactSensitiveText(JSON.stringify(c.args)).slice(0, 220)}`;
      })
      .join('; ');
    lines.push(`\n当前挂起待人工审批操作: ${pendingDesc}`);
  }

  if (parsed.rcaSummary) {
    lines.push(`\n委派根因工单摘要:\n${redactSensitiveText(parsed.rcaSummary.slice(0, 1000))}`);
  }

  // 总字符上限：长会话（多轮 × 多工具 × 子智能体）时 digest 会无界膨胀并直接喂给 LLM，
  // 这里按预算做「保头 + 保尾 + 中间省略」的硬截断，避免 token 成本失控。
  const body = lines.join('\n');
  if (body.length <= TRUNC.DIGEST_MAX) return body;
  const headLen = Math.floor(TRUNC.DIGEST_MAX * 0.7);
  const tailLen = Math.floor(TRUNC.DIGEST_MAX * 0.25);
  return `${body.slice(0, headLen)}\n\n…[报告摘要较长，已按 ${TRUNC.DIGEST_MAX} 字符预算截断，完整细节请在会话中查看]…\n\n${body.slice(-tailLen)}`;
}

/**
 * Deterministic local fallback brief if the LLM endpoint is ever offline.
 */
export function buildFallbackIncidentBrief({
  sessionTitle,
  parsed,
}: {
  sessionTitle: string;
  parsed: ParsedSession;
}): string {
  const targets = new Set<string>();
  for (const tc of parsed.allToolCalls) {
    const tgt = extractResourceTarget(tc.name, tc.args);
    if (tgt && !tgt.startsWith('子智能体')) targets.add(tgt);
  }
  const targetStr = targets.size > 0 ? Array.from(targets).slice(0, 3).join('、') : '未记录';

  const lastTurn = parsed.turns[parsed.turns.length - 1];
  const allReceipts = parsed.turns.flatMap((t) => t.approvalReceipts);

  let actionStr = '仅只读排查';
  if (allReceipts.length > 0) {
    actionStr = allReceipts
      .map((r) => {
        const label =
          r.decision === 'reject'
            ? '人工已拒绝'
            : r.decision === 'batch'
              ? `批量审批(${r.approvedCount ?? 0}批/${r.rejectedCount ?? 0}拒)`
              : '人工已批准执行';
        const names = r.calls.map((c) => c.name).join('、');
        return `${names}（${label}）`;
      })
      .join('；');
  } else if (parsed.pendingApproval) {
    const names = parsed.pendingApproval.calls.map((c) => c.name).join('、');
    actionStr = `拟执行 ${names}（待人工审批）`;
  }

  const statusStr = parsed.pendingApproval
    ? '待人工审批'
    : lastTurn?.state === 'failed'
      ? `仍异常（${redactSensitiveText(lastTurn.errorMessage || '执行报错').slice(0, 40)}）`
      : '未记录（请核对会话末轮结论）';

  const rawConclusion =
    lastTurn?.finalReport ||
    lastTurn?.intermediateReports[lastTurn.intermediateReports.length - 1] ||
    parsed.rcaSummary ||
    '';
  const oneLineRca = rawConclusion
    ? redactSensitiveText(
        rawConclusion
          .replace(/[#*>`|-]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      ).slice(0, 90)
    : redactSensitiveText(sessionTitle);

  return [
    '### K8s 故障处置简报',
    '',
    `- **故障对象**：${targetStr}`,
    `- **异常与根因**：${oneLineRca || '未记录'}`,
    `- **处置与审批**：${actionStr}`,
    `- **当前状态**：${statusStr}`,
    `- **后续建议**：未记录`,
  ].join('\n');
}

export async function streamIncidentReport({
  digest,
  promptTemplate = DEFAULT_INCIDENT_REPORT_PROMPT,
  agentNamespace = 'kagent',
  agentName = BRAND.defaultAgentName,
  signal,
  onUpdate,
}: {
  digest: string;
  promptTemplate?: string;
  agentNamespace?: string;
  agentName?: string;
  signal?: AbortSignal;
  onUpdate: (markdown: string) => void;
}): Promise<string> {
  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const tmpSession = await createSession(agentNamespace, agentName, REPORT_TMP_SESSION_NAME);

  try {
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const composedInstruction = [
      '【纯文本简报提炼模式：忽略你原有的长篇排障输出习惯，严禁调用任何工具或委派子智能体，严禁发起任何集群查询。必须严格执行下方提示词要求，每项仅写最核心的 1 句短话，全文总长（含中英文与标点）严格控制在 260 字以内，直接输出 Markdown 列表】',
      '',
      promptTemplate.trim() || DEFAULT_INCIDENT_REPORT_PROMPT,
      '',
      '--- 以下为本次完整会话事实记录（已脱敏） ---',
      digest,
    ].join('\n');

    const userMsg: A2AMessage = {
      kind: 'message',
      messageId: generateId(),
      role: 'user',
      contextId: tmpSession.id,
      parts: [{ kind: 'text', text: composedInstruction }],
      metadata: { timestamp: Date.now() },
    };

    let liveTasks: A2ATask[] = [];
    let latestMd = '';

    for await (const ev of streamA2AMessage(agentNamespace, agentName, userMsg, signal)) {
      liveTasks = applyStreamEvent(liveTasks, ev, tmpSession.id);
      const snapshot = parseSessionTasks(liveTasks);
      const lastTurn = snapshot.turns[snapshot.turns.length - 1];
      if (lastTurn?.state === 'failed' && lastTurn.errorMessage) {
        throw new Error(lastTurn.errorMessage);
      }
      const candidate =
        lastTurn?.finalReport ||
        lastTurn?.intermediateReports[lastTurn.intermediateReports.length - 1] ||
        '';
      if (candidate) {
        latestMd = redactSensitiveText(candidate);
        onUpdate(latestMd);
      }
    }

    const cleaned = latestMd.trim();
    if (!cleaned) {
      throw new Error('模型返回内容为空');
    }
    return cleaned;
  } finally {
    await deleteSession(tmpSession.id).catch(() => {
      // Best-effort cleanup of ephemeral report session
    });
  }
}
