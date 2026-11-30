import { BRAND } from '../config/brand.ts';
import type { A2AMessage, A2ATask, AgentResponse, Session } from '../types/kagent.ts';

export const REPORT_TMP_SESSION_NAME = '__report_export_tmp__';

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function apiHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'X-User-Id': BRAND.defaultUserId,
    ...extra,
  };
}

/**
 * 合并多个 AbortSignal：任一触发即中止。优先用原生 AbortSignal.any，不支持时手写 relay。
 * 用途：让「调用方取消信号」与「默认超时」同时生效（而不是 ?? 二选一丢一边）。
 */
function mergeSignals(signals: Array<AbortSignal | null | undefined>): AbortSignal {
  const valid = signals.filter((s): s is AbortSignal => Boolean(s));
  if (valid.length === 0) return new AbortController().signal;
  if (valid.length === 1) return valid[0];
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') return anyFn(valid);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  for (const s of valid) {
    if (s.aborted) {
      ctrl.abort();
      break;
    }
    s.addEventListener('abort', onAbort, { once: true });
  }
  return ctrl.signal;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    // 默认 8s 超时：与调用方 init.signal 合并（两者任一触发都中止），单次超时只让本轮失败，
    // 不会拖死 fetchAllData 的 Promise.all（其防重入标志在 finally 中释放），20s 轮询照常继续。
    signal: mergeSignals([init?.signal, AbortSignal.timeout(8000)]),
    headers: {
      ...apiHeaders(),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status} ${res.statusText}`);
  }
  const json = await res.json();
  if (json && typeof json === 'object' && json.error) {
    throw new Error(json.message || json.error || '请求失败');
  }
  return (json?.data !== undefined ? json.data : json) as T;
}

export async function listAgents(): Promise<AgentResponse[]> {
  const data = await apiJson<AgentResponse[]>('/api/agents');
  return Array.isArray(data) ? data : [];
}

export async function listSessions(): Promise<Session[]> {
  const q = encodeURIComponent(BRAND.defaultUserId);
  const data = await apiJson<Session[]>(`/api/sessions?user_id=${q}`);
  if (!Array.isArray(data)) return [];
  return data.filter((s) => s.name !== REPORT_TMP_SESSION_NAME);
}

export async function createSession(
  namespace: string,
  agentName: string,
  name: string,
): Promise<Session> {
  const q = encodeURIComponent(BRAND.defaultUserId);
  return apiJson<Session>(`/api/sessions?user_id=${q}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_id: BRAND.defaultUserId,
      agent_ref: `${namespace}/${agentName}`,
      name: name.slice(0, 80) || '新排障对话',
    }),
  });
}

export async function renameSession(sessionId: string, name: string): Promise<Session> {
  const q = encodeURIComponent(BRAND.defaultUserId);
  return apiJson<Session>(`/api/sessions/${encodeURIComponent(sessionId)}?user_id=${q}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export async function deleteSession(sessionId: string): Promise<void> {
  const q = encodeURIComponent(BRAND.defaultUserId);
  await apiJson<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}?user_id=${q}`, {
    method: 'DELETE',
  });
}

export async function getSessionTasks(sessionId: string): Promise<A2ATask[]> {
  const q = encodeURIComponent(BRAND.defaultUserId);
  const data = await apiJson<A2ATask[]>(`/api/sessions/${encodeURIComponent(sessionId)}/tasks?user_id=${q}`);
  return Array.isArray(data) ? data : [];
}

export async function* streamA2AMessage(
  namespace: string,
  agentName: string,
  message: A2AMessage,
  signal?: AbortSignal,
  idleTimeoutMs = 150_000,
  maxDurationMs = 600_000,
): AsyncGenerator<Record<string, unknown>> {
  const url = `/api/a2a/${encodeURIComponent(namespace)}/${encodeURIComponent(agentName)}/`;
  const payload = {
    jsonrpc: '2.0',
    id: generateId(),
    method: 'message/stream',
    params: {
      message,
      metadata: {},
    },
  };

  // 内部空闲看门狗控制器：空闲超时时用它主动 abort 底层 fetch/reader；
  // 同时把调用方传入的 signal 中继进来（用户点“停止”仍能即时取消）。
  const idleAbort = new AbortController();
  if (signal) {
    if (signal.aborted) idleAbort.abort(signal.reason);
    else signal.addEventListener('abort', () => idleAbort.abort(signal.reason), { once: true });
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: apiHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }),
    body: JSON.stringify(payload),
    signal: idleAbort.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `A2A 请求失败 (${res.status})`);
  }
  if (!res.body) {
    throw new Error('响应流为空');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const startedAt = Date.now();

  // 空闲看门狗：单次 reader.read() 若超过 idleTimeoutMs 仍无任何数据（半开连接/网络黑洞），
  // 先同步 abort 底层 fetch/reader，再以友好错误 reject，避免 for-await 永久挂起、前端一直卡在“流式中”。
  const readWithWatchdog = (): Promise<{ value?: Uint8Array; done?: boolean }> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          idleAbort.abort();
        } catch {
          // 已中止时忽略
        }
        reject(
          new Error(
            `A2A 流空闲超时（${Math.round(idleTimeoutMs / 1000)}s 无数据），已主动中止，请重试`,
          ),
        );
      }, idleTimeoutMs);
      reader.read().then(
        (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });

  const processBlock = function* (block: string): Generator<Record<string, unknown>> {
    const lines = block.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n').trim();
    if (!raw || raw === '[DONE]') return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      throw new Error(String(errObj.message || 'Agent 执行错误'));
    }
    yield (parsed.result as Record<string, unknown>) || parsed;
  };

  try {
    while (true) {
      if (Date.now() - startedAt > maxDurationMs) {
        throw new Error(
          `A2A 流超过最长读取时长（${Math.round(maxDurationMs / 60000)} 分钟），已主动中止`,
        );
      }
      const { value, done } = await readWithWatchdog();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const normalized = buffer.replace(/\r\n/g, '\n');
      let sepIdx: number;
      let cursor = 0;
      while ((sepIdx = normalized.indexOf('\n\n', cursor)) >= 0) {
        const block = normalized.slice(cursor, sepIdx);
        cursor = sepIdx + 2;
        if (block.trim()) {
          for (const ev of processBlock(block)) {
            yield ev;
          }
        }
      }
      buffer = normalized.slice(cursor);
    }
    if (buffer.trim()) {
      for (const ev of processBlock(buffer)) {
        yield ev;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // 流已结束/已出错时 cancel 可能抛错，忽略
    }
    reader.releaseLock();
  }
}

export type ApprovalPayload =
  | { decision_type: 'approve' }
  | { decision_type: 'reject' }
  | {
      decision_type: 'batch';
      decisions: Record<string, 'approve' | 'reject'>;
      rejection_reasons?: Record<string, string>;
    };

export function buildApprovalMessage(
  sessionId: string,
  taskId: string,
  payload: ApprovalPayload,
  label: string,
): A2AMessage {
  return {
    kind: 'message',
    messageId: generateId(),
    role: 'user',
    contextId: sessionId,
    taskId,
    parts: [
      { kind: 'data', data: payload as Record<string, unknown>, metadata: {} },
      { kind: 'text', text: label },
    ],
    metadata: { timestamp: Date.now() },
  };
}
