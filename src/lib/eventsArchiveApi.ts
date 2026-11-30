export interface ArchivedEvent {
  uid: string;
  name?: string;
  namespace: string;
  type: string;
  reason: string;
  object?: string;
  message: string;
  count: number;
  lastTimestamp: string;
  ts?: number;
}

export type ArchiveRange = '24h' | '7d';

/**
 * 读取 alert-dispatcher 的 k8s Events 归档（仅供前端页面展示，不进入 Agent 上下文）。
 * 经网关 /dispatcher/* 代理到 alert-dispatcher 的 /events/archive。
 */
export async function fetchArchivedEvents(params: {
  range: ArchiveRange;
  ns?: string;
  type?: string;
  q?: string;
  limit?: number;
}): Promise<ArchivedEvent[]> {
  const qs = new URLSearchParams();
  qs.set('range', params.range);
  if (params.ns && params.ns !== 'ALL') qs.set('ns', params.ns);
  if (params.type) qs.set('type', params.type);
  if (params.q) qs.set('q', params.q);
  qs.set('limit', String(params.limit ?? 300));
  const res = await fetch(`/dispatcher/events/archive?${qs.toString()}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`历史事件归档查询失败 (HTTP ${res.status})`);
  const data = (await res.json()) as { events?: ArchivedEvent[] };
  return Array.isArray(data?.events) ? data.events : [];
}
