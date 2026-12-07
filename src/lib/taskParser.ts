import type {
  A2AMessage,
  A2APart,
  A2ATask,
  AgentResponse,
  ApprovalCallItem,
  ApprovalReceipt,
  NormalizedTurn,
  PendingApproval,
  TokenStats,
  ToolCallItem,
  TraceStep,
} from '../types/kagent';

export function cleanSessionTitle(raw?: string): string {
  if (!raw) return '未命名会话';
  const cleaned = raw.replace(/\uFFFD+/g, '').replace(/\s+/g, ' ').trim();
  return cleaned || '未命名会话';
}

function truncateCodePoints(str: string, maxChars: number): string {
  const chars = Array.from(str.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('')}…`;
}

export function makeCleanSessionTitle(rawText: string, maxChars = 42): string {
  const prompt = (rawText || '').trim();
  if (!prompt) return '新排障对话';

  const alertMatch = prompt.match(/-\s*告警(?:名称)?:\s*([^\n\r]+)/);
  if (alertMatch) {
    const alertName = alertMatch[1].trim();
    const nsMatch = prompt.match(/-\s*命名空间:\s*([^\n\r]+)/);
    const podMatch = prompt.match(/-\s*Pod:\s*([^\n\r]+)/);
    const ns = nsMatch?.[1]?.trim();
    const pod = podMatch?.[1]?.trim();
    const isPlaceholder = (v?: string) =>
      !v || v === 'None' || v === 'null' || v === '-' || v === 'cluster';
    const cleanNs = isPlaceholder(ns) ? '' : ns!;
    const cleanPod = isPlaceholder(pod) ? '' : pod!;
    const scope = cleanNs && cleanPod ? `${cleanNs}/${cleanPod}` : cleanNs || cleanPod;
    return scope ? `告警 · ${alertName} (${truncateCodePoints(scope, 26)})` : `告警 · ${alertName}`;
  }

  const firstLine = prompt
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find(Boolean);
  return firstLine ? truncateCodePoints(firstLine, maxChars) : '新排障对话';
}

/**
 * Derives a clean, readable title for sessions whose server-generated name was byte-truncated
 * mid-UTF8 character (e.g. "收到 Prometheus ...") while preserving custom user renames.
 */
export function deriveSessionTitle(rawName?: string, firstUserText?: string): string {
  const raw = rawName || '';
  const hasCorruptOrTruncated =
    !raw.trim() ||
    raw.includes('\uFFFD') ||
    raw.trim().endsWith('...') ||
    raw.trim().endsWith('…') ||
    raw.startsWith('收到 Prometheus') ||
    raw.startsWith('请分析以下 Prometheus');

  if (!hasCorruptOrTruncated) {
    return cleanSessionTitle(raw);
  }

  const prompt = (firstUserText || '').trim();
  if (prompt) {
    return makeCleanSessionTitle(prompt, 42);
  }

  return cleanSessionTitle(rawName);
}

export function extractAgentRef(agent: AgentResponse): { namespace: string; name: string } {
  return {
    namespace: agent.agent?.metadata?.namespace || 'kagent',
    name: agent.agent?.metadata?.name || '',
  };
}

export function findAgentById(agents: AgentResponse[], agentId?: string): AgentResponse | undefined {
  if (!agentId) return undefined;
  return agents.find((a) => a.id === agentId);
}

/**
 * Extracts Unix millisecond timestamp embedded in the top 48 bits of a UUIDv7 identifier.
 */
export function extractUuidV7TimestampMs(id?: string): number | null {
  if (!id || id.length < 18 || id.charAt(8) !== '-' || id.charAt(13) !== '-' || id.charAt(14) !== '7') {
    return null;
  }
  const hex = id.slice(0, 8) + id.slice(9, 13);
  if (!/^[0-9a-fA-F]{12}$/.test(hex)) return null;
  const ms = Number.parseInt(hex, 16);
  // Sanity range: 2020-01-01 .. 2100-01-01
  if (!Number.isFinite(ms) || ms < 1577836800000 || ms > 4102444800000) return null;
  return ms;
}

export function extractMessageTimestampMs(msg?: A2AMessage): number | null {
  if (!msg) return null;
  const rawMetaTs = msg.metadata?.timestamp;
  if (typeof rawMetaTs === 'number' && Number.isFinite(rawMetaTs) && rawMetaTs > 0) {
    return rawMetaTs < 1e12 ? Math.round(rawMetaTs * 1000) : Math.round(rawMetaTs);
  }
  if (typeof rawMetaTs === 'string' && rawMetaTs.trim()) {
    const parsed = Date.parse(rawMetaTs);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return extractUuidV7TimestampMs(msg.messageId);
}

export function formatDurationMs(ms?: number | null): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '--';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return `${mins}m ${remSec}s`;
}

export function prettyFormatValue(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function extractResourceTarget(
  toolName: string,
  args: Record<string, unknown>,
): string | null {
  const ns = typeof args.namespace === 'string' && args.namespace ? args.namespace : '';
  const rType = typeof args.resource_type === 'string' ? args.resource_type : '';
  const rName = typeof args.resource_name === 'string' ? args.resource_name : '';
  if (rType && rName) {
    return ns ? `${ns} / ${rType}/${rName}` : `${rType}/${rName}`;
  }
  if (rType) {
    return ns ? `${ns} / ${rType}` : rType;
  }
  if (typeof args.pod_name === 'string' && args.pod_name) {
    return ns ? `${ns} / pod/${args.pod_name}` : `pod/${args.pod_name}`;
  }
  if (ns) return `namespace: ${ns}`;
  if (toolName.includes('__NS__')) {
    return `子智能体: ${toolName.split('__NS__').pop()?.replace(/_/g, '-')}`;
  }
  if (toolName.startsWith('prometheus_') && typeof args.query === 'string' && args.query.trim()) {
    const q = args.query.replace(/\s+/g, ' ').trim();
    const nsMatch = q.match(/namespace\s*=~?\s*"([^"]+)"/);
    const clusterMatch = q.match(/cluster\s*=\s*"([^"]+)"/);
    const scopeParts = [clusterMatch?.[1], nsMatch?.[1]].filter(Boolean);
    const scopePrefix = scopeParts.length > 0 ? `${scopeParts.join('/')} · ` : '';
    if (q.includes('container_cpu_cfs_throttled')) return `${scopePrefix}CPU 限流率`;
    if (q.includes('container_cpu_usage_seconds_total')) return `${scopePrefix}Pod CPU 用量`;
    if (q.includes('container_memory_working_set_bytes') && q.includes('resource_limits')) {
      return `${scopePrefix}内存占 Limit 比例`;
    }
    if (q.includes('container_memory_working_set_bytes')) return `${scopePrefix}Pod 内存占用`;
    if (q.includes('kube_pod_container_status_restarts_total')) return `${scopePrefix}容器重启次数`;
    if (q.includes('node_cpu_seconds_total')) return `${scopePrefix}节点 CPU 利用率`;
    if (q.includes('node_memory_MemAvailable_bytes')) return `${scopePrefix}节点内存水位`;
    return q.length > 52 ? `${q.slice(0, 52)}…` : q;
  }
  return null;
}

export function formatRelativeTime(isoOrEpoch?: string | number, nowMs: number = Date.now()): string {
  if (!isoOrEpoch) return '';
  const ms =
    typeof isoOrEpoch === 'number'
      ? isoOrEpoch < 1e12
        ? isoOrEpoch * 1000
        : isoOrEpoch
      : Date.parse(isoOrEpoch);
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export function getApprovalCallsFromPart(part: A2APart): {
  confirmationId: string;
  calls: ApprovalCallItem[];
  subagentName?: string;
  subagentSessionId?: string;
  hint?: string;
  isBatch: boolean;
} | null {
  if (part.kind !== 'data') return null;
  const data = part.data;
  if (!data || data.name !== 'adk_request_confirmation') return null;

  const args = (data.args || {}) as Record<string, unknown>;
  const toolConfirmation = (args.toolConfirmation || {}) as Record<string, unknown>;
  const payload = (toolConfirmation.payload || {}) as Record<string, unknown>;
  const hitlParts = Array.isArray(payload.hitl_parts)
    ? (payload.hitl_parts as Array<Record<string, unknown>>)
    : null;
  const confirmationId = String(data.id || 'confirm');
  const hint = typeof toolConfirmation.hint === 'string' ? toolConfirmation.hint : undefined;
  const subagentName =
    typeof payload.subagent_name === 'string' ? payload.subagent_name : undefined;
  const subagentSessionId =
    typeof payload.context_id === 'string' ? payload.context_id : undefined;

  if (hitlParts && hitlParts.length > 0) {
    const calls: ApprovalCallItem[] = hitlParts.map((hp, idx) => {
      const ofc = (hp.originalFunctionCall || {}) as Record<string, unknown>;
      return {
        id: String(ofc.id || hp.id || `${confirmationId}-${idx}`),
        name: String(ofc.name || 'unknown_tool'),
        args: (ofc.args || {}) as Record<string, unknown>,
        hint,
      };
    });
    return {
      confirmationId,
      calls,
      subagentName,
      subagentSessionId,
      hint,
      isBatch: true,
    };
  }

  const original = (args.originalFunctionCall || {}) as Record<string, unknown>;
  if (original && typeof original.name === 'string') {
    return {
      confirmationId,
      calls: [
        {
          id: String(original.id || confirmationId),
          name: original.name,
          args: (original.args || {}) as Record<string, unknown>,
          hint,
        },
      ],
      subagentName,
      subagentSessionId,
      hint,
      isBatch: false,
    };
  }

  return null;
}

function isDecisionUserMessage(msg: A2AMessage): Record<string, unknown> | null {
  if (msg.role !== 'user' || !Array.isArray(msg.parts)) return null;
  for (const p of msg.parts) {
    if (p.kind === 'data' && p.data && p.data.decision_type != null) {
      return p.data;
    }
  }
  return null;
}

function extractRawTextFromParts(parts?: A2APart[]): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

function extractTextFromParts(parts?: A2APart[]): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p): p is { kind: 'text'; text: string } => p.kind === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

function extractUsage(metadata?: Record<string, unknown>): TokenStats | null {
  if (!metadata) return null;
  const u = (metadata.adk_usage_metadata || metadata.usage_metadata) as
    | Record<string, unknown>
    | undefined;
  if (!u || typeof u !== 'object') return null;
  const prompt = Number(u.promptTokenCount ?? 0);
  const completion = Number(u.candidatesTokenCount ?? 0);
  const rawTotal = Number(u.totalTokenCount ?? 0);
  const total = rawTotal > 0 ? rawTotal : prompt + completion;
  if (total === 0 && prompt === 0 && completion === 0) return null;
  return { total, prompt, completion };
}

const STRING_TOOL_ERROR_RE =
  /^(?:tool execution failed|error from server|forbidden:|the server could not find|failed to execute)/i;

export function stringifyToolResponse(resp: unknown): { text: string; isError: boolean } {
  if (resp === undefined || resp === null) return { text: '', isError: false };
  if (typeof resp === 'string') {
    const trimmed = resp.trim();
    const isErr =
      STRING_TOOL_ERROR_RE.test(trimmed) ||
      /failed:\s*exit status\s+[1-9]/i.test(trimmed);
    return { text: resp, isError: isErr };
  }
  if (typeof resp === 'object') {
    const obj = resp as Record<string, unknown>;
    const isErr = Boolean(obj.isError || obj.error);

    if (typeof obj.error === 'string') {
      return { text: obj.error, isError: true };
    }

    // kagent MCP tool responses wrap stdout as { output: { output: "..." } } or { output: "..." }
    if (obj.output !== undefined && obj.output !== null) {
      if (typeof obj.output === 'string') {
        return { text: obj.output, isError: isErr };
      }
      if (typeof obj.output === 'object') {
        const inner = obj.output as Record<string, unknown>;
        if (typeof inner.output === 'string') {
          return { text: inner.output, isError: isErr };
        }
        if (typeof inner.error === 'string') {
          return { text: inner.error, isError: true };
        }
      }
    }

    if (Array.isArray(obj.content)) {
      const txt = obj.content
        .map((c) =>
          typeof c === 'object' && c && 'text' in c
            ? String((c as { text: unknown }).text)
            : JSON.stringify(c),
        )
        .join('\n');
      return { text: txt, isError: isErr };
    }
    if (typeof obj.result === 'string') {
      return { text: obj.result, isError: isErr };
    }
    return { text: JSON.stringify(obj, null, 2), isError: isErr };
  }
  return { text: String(resp), isError: false };
}

function isSubstantialReport(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.length >= 160) return true;
  if (/^#{1,4}\s/m.test(t) || t.includes('【') || t.includes('\n|') || t.includes('```')) {
    return true;
  }
  return false;
}

function classifyDecision(
  decisionType: string,
  decisionsMap?: Record<string, 'approve' | 'reject'>,
): {
  decision: ApprovalReceipt['decision'];
  approvedCount?: number;
  rejectedCount?: number;
} {
  if (decisionType === 'reject') return { decision: 'reject' };
  if (decisionType === 'approve') return { decision: 'approve' };

  if (decisionType === 'batch' && decisionsMap && typeof decisionsMap === 'object') {
    const vals = Object.values(decisionsMap);
    if (vals.length > 0) {
      const approvedCount = vals.filter((v) => v === 'approve').length;
      const rejectedCount = vals.filter((v) => v === 'reject').length;
      if (rejectedCount === vals.length) {
        return { decision: 'reject', approvedCount: 0, rejectedCount };
      }
      if (approvedCount === vals.length) {
        return { decision: 'approve', approvedCount, rejectedCount: 0 };
      }
      return { decision: 'batch', approvedCount, rejectedCount };
    }
  }
  return { decision: 'approve' };
}

export interface ParsedSession {
  turns: NormalizedTurn[];
  pendingApproval: PendingApproval | null;
  rcaSummary: string;
  firstUserText: string;
  subagentSessionIds: string[];
  tokenTotals: TokenStats;
  allToolCalls: ToolCallItem[];
}

export function parseSessionTasks(tasks: A2ATask[]): ParsedSession {
  const turns: NormalizedTurn[] = [];
  let pendingApproval: PendingApproval | null = null;
  let rcaSummary = '';
  let firstUserText = '';
  const subagentSessionSet = new Set<string>();
  const tokenTotals: TokenStats = { prompt: 0, completion: 0, total: 0 };
  const allToolCalls: ToolCallItem[] = [];

  for (const task of tasks) {
    const history = Array.isArray(task.history) ? task.history : [];
    const state = task.status?.state || 'completed';
    const taskToken: TokenStats = { prompt: 0, completion: 0, total: 0 };

    const seenUserIds = new Set<string>();
    const consumedDecisionIndices = new Set<number>();
    const approvalGappedCallIds = new Set<string>();
    const steps: TraceStep[] = [];
    const intermediateReports: string[] = [];
    const approvalReceipts: ApprovalReceipt[] = [];
    const toolMap = new Map<string, ToolCallItem>();

    let userText = '';
    let lastPureAgentText = '';
    let lastAgentReportText = '';
    let taskHasPendingApproval = false;

    const taskUuidStartMs = extractUuidV7TimestampMs(task.id);
    let startedAtMs: number | null = taskUuidStartMs;
    let segStartMs: number | null = taskUuidStartMs;
    let segLatestMs: number | null = taskUuidStartMs;
    let accumulatedActiveMs = 0;

    for (let idx = 0; idx < history.length; idx++) {
      const msg = history[idx];
      if (!msg) continue;

      const msgTs = extractMessageTimestampMs(msg);

      if (msg.role === 'user') {
        const decision = isDecisionUserMessage(msg);
        if (decision) {
          // Close the pre-approval active segment so human idle wait time is excluded
          if (segStartMs !== null && segLatestMs !== null && segLatestMs > segStartMs) {
            accumulatedActiveMs += segLatestMs - segStartMs;
          }
          segStartMs = msgTs;
          segLatestMs = msgTs;
          continue;
        }
        if (msgTs !== null) {
          if (startedAtMs === null || msgTs < startedAtMs) startedAtMs = msgTs;
          if (segStartMs === null || msgTs < segStartMs) segStartMs = msgTs;
          if (segLatestMs === null || msgTs > segLatestMs) segLatestMs = msgTs;
        }
        if (msg.messageId && seenUserIds.has(msg.messageId)) {
          continue;
        }
        if (msg.messageId) seenUserIds.add(msg.messageId);
        const t = extractTextFromParts(msg.parts);
        if (t && !userText) {
          userText = t;
          if (!firstUserText) firstUserText = t;
        }
        continue;
      }

      // Role === 'agent'
      if (msgTs !== null) {
        if (startedAtMs === null) startedAtMs = msgTs;
        if (segStartMs === null) segStartMs = msgTs;
        if (segLatestMs === null || msgTs >= segLatestMs) segLatestMs = msgTs;
      }
      const usage = extractUsage(msg.metadata);
      if (usage) {
        taskToken.prompt += usage.prompt;
        taskToken.completion += usage.completion;
        taskToken.total += usage.total;
      }

      const parts = Array.isArray(msg.parts) ? msg.parts : [];
      const textContent = extractTextFromParts(parts);
      const dataParts = parts.filter(
        (p): p is Extract<A2APart, { kind: 'data' }> => p.kind === 'data',
      );

      // Check if this history message contains adk_request_confirmation (and preserve any co-located text/tool parts)
      let hasConfirmation = false;
      const nonConfirmationDataParts: Array<Extract<A2APart, { kind: 'data' }>> = [];
      for (const dp of dataParts) {
        const req = getApprovalCallsFromPart(dp);
        if (req) {
          hasConfirmation = true;
          for (const c of req.calls) {
            approvalGappedCallIds.add(c.id);
          }
          if (req.subagentSessionId) subagentSessionSet.add(req.subagentSessionId);

          // Look ahead for the next unconsumed user decision message
          let matchedDecision: Record<string, unknown> | null = null;
          for (let j = idx + 1; j < history.length; j++) {
            if (consumedDecisionIndices.has(j)) continue;
            const dec = isDecisionUserMessage(history[j]);
            if (dec) {
              matchedDecision = dec;
              consumedDecisionIndices.add(j);
              break;
            }
          }
          if (matchedDecision) {
            const dt = String(matchedDecision.decision_type || 'approve');
            const decisionsMap = matchedDecision.decisions as
              | Record<string, 'approve' | 'reject'>
              | undefined;
            const classified = classifyDecision(dt, decisionsMap);

            approvalReceipts.push({
              id: req.confirmationId,
              calls: req.calls,
              decision: classified.decision,
              approvedCount: classified.approvedCount,
              rejectedCount: classified.rejectedCount,
              decisionsMap,
              rejectionReasons: matchedDecision.rejection_reasons as
                | Record<string, string>
                | undefined,
              subagentName: req.subagentName,
            });
            for (const c of req.calls) {
              const existing = toolMap.get(c.id);
              const perDecision =
                dt === 'batch' ? decisionsMap?.[c.id] : classified.decision;
              if (existing) {
                existing.status = perDecision === 'reject' ? 'rejected' : 'approved';
              }
            }
          } else if (state === 'input-required') {
            taskHasPendingApproval = true;
            pendingApproval = {
              taskId: task.id,
              contextId: task.contextId || msg.contextId || '',
              confirmationId: req.confirmationId,
              calls: req.calls,
              subagentName: req.subagentName,
              subagentSessionId: req.subagentSessionId,
              hint: req.hint,
              isBatch: req.isBatch,
            };
          }
        } else {
          nonConfirmationDataParts.push(dp);
        }
      }

      let hasToolParts = hasConfirmation;
      for (const dp of nonConfirmationDataParts) {
        const adkType = dp.metadata?.adk_type;
        if (adkType === 'function_call') {
          hasToolParts = true;
          const d = dp.data || {};
          const callId = String(d.id || `call-${idx}-${steps.length}`);
          const callName = String(d.name || 'tool');
          const callArgs = (d.args || {}) as Record<string, unknown>;
          const subSid =
            typeof dp.metadata?.subagent_session_id === 'string'
              ? dp.metadata.subagent_session_id
              : undefined;
          if (subSid) subagentSessionSet.add(subSid);
          const item: ToolCallItem = {
            id: callId,
            name: callName,
            args: callArgs,
            status: 'running',
            subagentSessionId: subSid,
            timestamp: msgTs ?? undefined,
          };
          toolMap.set(callId, item);
          allToolCalls.push(item);
          steps.push({ id: callId, kind: 'tool', tool: item });
        } else if (adkType === 'function_response') {
          hasToolParts = true;
          const d = dp.data || {};
          const callId = String(d.id || '');
          const resp = d.response as Record<string, unknown> | undefined;
          const respStatus = resp && typeof resp === 'object' ? resp.status : undefined;
          const existing = toolMap.get(callId);

          if (resp && typeof resp === 'object' && typeof resp.subagent_session_id === 'string') {
            subagentSessionSet.add(resp.subagent_session_id);
            if (existing) existing.subagentSessionId = resp.subagent_session_id;
          }

          if (respStatus === 'confirmation_requested' || respStatus === 'pending') {
            approvalGappedCallIds.add(callId);
            if (existing) {
              existing.status = 'pending_approval';
            }
            continue;
          }

          const { text, isError } = stringifyToolResponse(resp);
          if (existing) {
            // 注意：responseRaw 全仓库无任何读取方（仅 types 定义 + 此处赋值），
            // 保留它会让每个工具调用的整段原始响应常驻内存，长会话下是纯内存膨胀，故不再赋值。
            existing.responseText = text;
            if (
              existing.timestamp !== undefined &&
              msgTs !== null &&
              msgTs >= existing.timestamp &&
              !approvalGappedCallIds.has(callId)
            ) {
              existing.durationMs = msgTs - existing.timestamp;
            }
            if (existing.status !== 'rejected') {
              existing.status = isError ? 'error' : 'completed';
            }
          }
        }
      }

      if (textContent) {
        if (hasToolParts) {
          if (isSubstantialReport(textContent)) {
            if (textContent !== lastAgentReportText) {
              intermediateReports.push(textContent);
              lastAgentReportText = textContent;
            }
          } else {
            steps.push({
              id: msg.messageId || `thought-${idx}`,
              kind: 'thought',
              text: textContent,
            });
          }
        } else {
          lastPureAgentText = textContent;
        }
      }
    }

    // Check task.status?.message for pending adk_request_confirmation
    if (state === 'input-required' && task.status?.message) {
      const statusMsg = task.status.message;
      for (const p of statusMsg.parts || []) {
        const req = getApprovalCallsFromPart(p);
        if (req) {
          taskHasPendingApproval = true;
          if (req.subagentSessionId) subagentSessionSet.add(req.subagentSessionId);
          pendingApproval = {
            taskId: task.id,
            contextId: task.contextId || statusMsg.contextId || '',
            confirmationId: req.confirmationId,
            calls: req.calls,
            subagentName: req.subagentName,
            subagentSessionId: req.subagentSessionId,
            hint: req.hint,
            isBatch: req.isBatch,
          };
          for (const c of req.calls) {
            const existing = toolMap.get(c.id);
            if (existing && existing.status === 'running') {
              existing.status = 'pending_approval';
            }
          }
        }
      }
    }

    // Mark remaining running tools as completed if task is terminal
    if (state === 'completed' || state === 'failed' || state === 'canceled') {
      for (const item of toolMap.values()) {
        if (item.status === 'running') {
          item.status = state === 'failed' ? 'error' : 'completed';
        }
      }
    }

    // Artifact text (prefer artifact if present, deduplicate against lastPureAgentText)
    let artifactText = '';
    if (Array.isArray(task.artifacts) && task.artifacts.length > 0) {
      artifactText = task.artifacts
        .map((a) => extractTextFromParts(a.parts))
        .filter(Boolean)
        .join('\n\n')
        .trim();
    }

    let finalReport = '';
    if (artifactText && lastPureAgentText) {
      finalReport =
        artifactText.length >= lastPureAgentText.length ? artifactText : lastPureAgentText;
    } else {
      finalReport = artifactText || lastPureAgentText;
    }

    const filteredIntermediate = intermediateReports.filter((r) => r !== finalReport);

    if (taskHasPendingApproval) {
      const latestReport =
        filteredIntermediate[filteredIntermediate.length - 1] || finalReport || '';
      if (latestReport) {
        rcaSummary = latestReport;
      } else {
        // Fallback: if orchestrator delegated to subagent, extract brief request summary
        const reqPart = task.status?.message?.parts?.find((p) => p.kind === 'data');
        if (reqPart && reqPart.kind === 'data') {
          const origArgs = (
            (reqPart.data?.args as Record<string, unknown> | undefined)
              ?.originalFunctionCall as Record<string, unknown> | undefined
          )?.args as Record<string, unknown> | undefined;
          if (typeof origArgs?.request === 'string' && origArgs.request.trim()) {
            rcaSummary = origArgs.request.trim();
          }
        }
      }
    }

    let errorMessage: string | undefined;
    if (state === 'failed' || state === 'rejected' || state === 'canceled') {
      const stText = extractTextFromParts(task.status?.message?.parts);
      errorMessage = stText || `任务状态：${state}`;
    }

    tokenTotals.prompt += taskToken.prompt;
    tokenTotals.completion += taskToken.completion;
    tokenTotals.total += taskToken.total;

    // Incorporate artifact UUIDv7 or terminal status timestamp into the final active segment
    if (Array.isArray(task.artifacts)) {
      for (const art of task.artifacts) {
        const artTs = extractUuidV7TimestampMs(art.artifactId);
        if (artTs !== null && segStartMs !== null && (segLatestMs === null || artTs > segLatestMs)) {
          segLatestMs = artTs;
        }
      }
    }
    if (state !== 'input-required' && task.status?.timestamp) {
      const stMs = Date.parse(task.status.timestamp);
      if (!Number.isNaN(stMs) && segStartMs !== null && (segLatestMs === null || stMs > segLatestMs)) {
        segLatestMs = stMs;
      }
    }
    if (segStartMs !== null && segLatestMs !== null && segLatestMs > segStartMs) {
      accumulatedActiveMs += segLatestMs - segStartMs;
    }

    let mcpToolMs = 0;
    for (const item of toolMap.values()) {
      if (!item.subagentSessionId && item.durationMs !== undefined) {
        mcpToolMs += item.durationMs;
      }
    }

    turns.push({
      taskId: task.id,
      state,
      userText,
      steps,
      intermediateReports: filteredIntermediate,
      finalReport,
      approvalReceipts,
      errorMessage,
      tokenStats: taskToken,
      timestamp: task.status?.timestamp,
      startedAtMs: startedAtMs ?? undefined,
      durationMs: accumulatedActiveMs > 0 ? accumulatedActiveMs : undefined,
      toolDurationMs: mcpToolMs > 0 ? mcpToolMs : undefined,
    });
  }

  return {
    turns,
    pendingApproval,
    rcaSummary,
    firstUserText,
    subagentSessionIds: Array.from(subagentSessionSet),
    tokenTotals,
    allToolCalls,
  };
}

/**
 * Merges an incoming SSE event into the current list of A2ATask objects for smooth live UI streaming.
 */
export function applyStreamEvent(
  prevTasks: A2ATask[],
  ev: Record<string, unknown>,
  fallbackContextId?: string,
): A2ATask[] {
  const kind = ev.kind;
  const tasks = [...prevTasks];

  if (kind === 'task' && typeof ev.id === 'string') {
    const incoming = ev as unknown as A2ATask;
    const idx = tasks.findIndex((t) => t.id === incoming.id);
    if (idx >= 0) {
      tasks[idx] = incoming;
    } else {
      tasks.push(incoming);
    }
    return tasks;
  }

  if (kind === 'status-update' && typeof ev.taskId === 'string') {
    const taskId = ev.taskId;
    let idx = tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) {
      tasks.push({
        id: taskId,
        contextId: String(ev.contextId || fallbackContextId || ''),
        kind: 'task',
        history: [],
        artifacts: [],
        status: { state: 'working' },
      });
      idx = tasks.length - 1;
    }
    const current = { ...tasks[idx] };
    const statusObj = (ev.status || {}) as {
      state?: string;
      message?: A2AMessage;
      timestamp?: string;
    };
    const history = [...(current.history || [])];

    if (statusObj.message && typeof statusObj.message === 'object') {
      const msg = statusObj.message;
      const msgId = msg.messageId;
      const existsIdx = msgId ? history.findIndex((m) => m.messageId === msgId) : -1;
      if (existsIdx >= 0) {
        history[existsIdx] = msg;
      } else {
        history.push(msg);
      }
    }

    current.history = history;
    current.status = {
      state: statusObj.state || current.status?.state || 'working',
      message: statusObj.message ?? current.status?.message,
      timestamp: statusObj.timestamp ?? current.status?.timestamp,
    };
    tasks[idx] = current;
    return tasks;
  }

  if (kind === 'artifact-update' && typeof ev.taskId === 'string') {
    const taskId = ev.taskId;
    let idx = tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) {
      tasks.push({
        id: taskId,
        contextId: String(ev.contextId || fallbackContextId || ''),
        kind: 'task',
        history: [],
        artifacts: [],
        status: { state: 'working' },
      });
      idx = tasks.length - 1;
    }
    const current = { ...tasks[idx] };
    const artifacts = [...(current.artifacts || [])];
    const incomingArt = ev.artifact as { artifactId?: string; parts?: A2APart[] } | undefined;
    if (incomingArt) {
      const aIdx = incomingArt.artifactId
        ? artifacts.findIndex((a) => a.artifactId === incomingArt.artifactId)
        : 0;
      if (aIdx >= 0 && artifacts[aIdx]) {
        if (ev.append) {
          const oldText = extractRawTextFromParts(artifacts[aIdx].parts);
          const addText = extractRawTextFromParts(incomingArt.parts);
          artifacts[aIdx] = {
            ...artifacts[aIdx],
            parts: [{ kind: 'text', text: oldText + addText }],
          };
        } else {
          artifacts[aIdx] = incomingArt;
        }
      } else {
        artifacts.push(incomingArt);
      }
    }
    current.artifacts = artifacts;
    tasks[idx] = current;
    return tasks;
  }

  if (kind === 'message') {
    const msg = ev as unknown as A2AMessage;
    const taskId = msg.taskId || tasks[tasks.length - 1]?.id || 'live-task';
    let idx = tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) {
      tasks.push({
        id: taskId,
        contextId: msg.contextId || fallbackContextId || '',
        kind: 'task',
        history: [msg],
        artifacts: [],
        status: { state: 'working' },
      });
    } else {
      const current = { ...tasks[idx] };
      const history = [...(current.history || [])];
      if (!msg.messageId || !history.some((m) => m.messageId === msg.messageId)) {
        history.push(msg);
      }
      current.history = history;
      tasks[idx] = current;
    }
    return tasks;
  }

  return tasks;
}
