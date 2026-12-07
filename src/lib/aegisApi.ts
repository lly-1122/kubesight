/**
 * KubeSight × AegisOps 安全研判联动与一键启停 API 客户端。
 */

export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low';

export interface AegisEventStats {
  total: number;
  pending: number;
  triaged: number;
  highOrCritical: number;
  confirmedAttacks: number;
  lastScanAt: string | null;
}

export interface AegisEngineStatus {
  installed: boolean;
  running: boolean;
  healthy: boolean;
  version: string | null;
  startedAt: string | null;
  memoryMiB: number;
  cpuPercent: number;
  port: number;
  bootstrapped: boolean | null;
  dataDir: string;
  transition: 'starting' | 'stopping' | null;
  lastError: string | null;
  tokenConfigured: boolean;
  statusError?: string;
  eventStats: AegisEventStats;
}

export interface SecurityTriageVerdict {
  verdict: '确认攻击' | '疑似扫描' | '误报/待复核';
  riskLevel: SecuritySeverity;
  confidence: number;
  summary: string;
  attackIntent: string;
  recommendedActions: string[];
  k8sMitigationHint: string;
  triagedAt: string;
  engine?: string;
}

export interface SecurityEventItem {
  id: string;
  fingerprint: string;
  ruleId: string;
  attackType: string;
  title: string;
  severity: SecuritySeverity;
  mitreTactic: string;
  srcIp: string;
  target: string;
  sourcePod: string;
  hits: number;
  samples: string[];
  suggestion: string;
  simulated: boolean;
  status: 'pending' | 'triaged' | 'escalated';
  firstSeen: string;
  lastSeen: string;
  triage: SecurityTriageVerdict | null;
  aegisSessionId: string | null;
  aegisCaseId: string | null;
}

export interface AegisIncidentCase {
  id: string;
  title: string;
  source?: string;
  target?: string;
  created?: string;
  actor?: string;
  status?: string;
}

const CSRF_HEADERS = {
  'Content-Type': 'application/json',
  'X-KubeSight-Auth': '1',
};

async function aegisFetchJson<T>(url: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
    ...init,
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `安全联动桥接服务请求失败 (HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function getAegisWorkbenchUrl(port = 5200, path = '/'): string {
  if (typeof window === 'undefined') return `http://127.0.0.1:${port}${path}`;
  const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
  const host = window.location.hostname || '127.0.0.1';
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${proto}//${host}:${port}${normalizedPath}`;
}

export async function fetchAegisStatus(): Promise<AegisEngineStatus> {
  return aegisFetchJson<AegisEngineStatus>('/aegis/status', { method: 'GET' }, 10000);
}

export async function startAegisEngine(): Promise<{
  ok: boolean;
  message: string;
  status: AegisEngineStatus;
}> {
  return aegisFetchJson('/aegis/start', { method: 'POST', headers: CSRF_HEADERS, body: '{}' }, 20000);
}

export async function stopAegisEngine(): Promise<{
  ok: boolean;
  message: string;
  status: AegisEngineStatus;
}> {
  return aegisFetchJson('/aegis/stop', { method: 'POST', headers: CSRF_HEADERS, body: '{}' }, 20000);
}

export async function fetchSecurityEvents(): Promise<{
  ok: boolean;
  events: SecurityEventItem[];
  stats: AegisEventStats;
}> {
  return aegisFetchJson('/aegis/events', { method: 'GET' }, 10000);
}

export async function scanSecurityEvents(since = '15m'): Promise<{
  ok: boolean;
  detected: number;
  errors: string[];
  stats: AegisEventStats;
}> {
  return aegisFetchJson(
    '/aegis/scan',
    { method: 'POST', headers: CSRF_HEADERS, body: JSON.stringify({ since }) },
    20000,
  );
}

export async function simulateSecurityEvent(
  scenario: 'sqli' | 'bruteforce' | 'traversal' = 'sqli',
): Promise<{
  ok: boolean;
  event: SecurityEventItem | null;
  stats: AegisEventStats;
}> {
  return aegisFetchJson(
    '/aegis/simulate',
    { method: 'POST', headers: CSRF_HEADERS, body: JSON.stringify({ scenario }) },
    10000,
  );
}

export async function clearSimulatedEvents(): Promise<{
  ok: boolean;
  removed: number;
  stats: AegisEventStats;
}> {
  return aegisFetchJson(
    '/aegis/events/clear-simulated',
    { method: 'POST', headers: CSRF_HEADERS, body: '{}' },
    10000,
  );
}

export async function triageSecurityEvent(eventId: string): Promise<{
  ok: boolean;
  event?: SecurityEventItem;
  error?: string;
}> {
  return aegisFetchJson(
    `/aegis/events/${encodeURIComponent(eventId)}/triage`,
    { method: 'POST', headers: CSRF_HEADERS, body: '{}' },
    150000,
  );
}

export async function deleteSecurityEvent(eventId: string): Promise<{
  ok: boolean;
  stats: AegisEventStats;
}> {
  return aegisFetchJson(
    `/aegis/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE', headers: CSRF_HEADERS },
    10000,
  );
}

export async function fetchAegisCases(): Promise<{
  ok: boolean;
  engineRunning: boolean;
  cases: AegisIncidentCase[];
  error?: string;
}> {
  return aegisFetchJson('/aegis/cases', { method: 'GET' }, 12000);
}

export function buildKubeSightMitigationPrompt(event: SecurityEventItem): string {
  const lines = [
    '请结合安全研判线索，对集群中受影响的工作负载做只读取证与风险核查；若需要下发 NetworkPolicy 或重启/隔离受影响 Pod，请先通过人工审批门控展示改前→改后 Diff：',
    `- 安全事件: ${event.title}${event.simulated ? '（安全演练样本）' : ''}`,
    `- 攻击类型 / MITRE: ${event.attackType}${event.mitreTactic ? ` · ${event.mitreTactic}` : ''}`,
    `- 攻击来源 IP: ${event.srcIp}（命中 ${event.hits} 次）`,
    `- 目标路径 / 组件: ${event.target}（来源 Pod: ${event.sourcePod}）`,
  ];
  if (event.triage) {
    lines.push(
      `- AegisOps AI 研判结论: ${event.triage.verdict}（风险 ${event.triage.riskLevel} · 置信度 ${event.triage.confidence}%）`,
      `- 研判摘要: ${event.triage.summary}`,
    );
    if (event.triage.k8sMitigationHint) {
      lines.push(`- 建议 K8s 处置方向: ${event.triage.k8sMitigationHint}`);
    }
  } else if (event.suggestion) {
    lines.push(`- 初步建议: ${event.suggestion}`);
  }
  if (event.samples.length > 0) {
    lines.push(`- 脱敏日志样本: ${event.samples[0]}`);
  }
  return lines.join('\n');
}
