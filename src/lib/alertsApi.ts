// KubeSight 告警中心与多渠道告警路径 API 客户端

export type AlertSeverity = 'critical' | 'warning' | 'info';

export type ChannelType = 'dingtalk' | 'wecom' | 'feishu' | 'email' | 'telegram' | 'webhook';

export interface AlertTimelineEntry {
  at: number;
  type: 'claim' | 'unclaim' | 'ack' | 'silenced' | 'note' | string;
  actor: string;
  detail: string;
}

export interface EnrichedAmAlert {
  fingerprint: string;
  alertname: string;
  severity: AlertSeverity;
  cluster: string;
  namespace: string;
  pod: string;
  service: string;
  state: 'active' | 'suppressed' | 'unprocessed' | string;
  silencedBy: string[];
  inhibitedBy: string[];
  startsAt: string;
  updatedAt: string;
  endsAt: string;
  summary: string;
  description: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  promql: string;
  claimedBy: string;
  claimedAt: number | null;
  ackedBy: string;
  ackedAt: number | null;
  timeline: AlertTimelineEntry[];
}

export interface AmSilenceMatcher {
  name: string;
  value: string;
  isRegex: boolean;
  isEqual?: boolean;
}

export interface AmSilenceItem {
  id: string;
  status: { state: 'active' | 'pending' | 'expired' | string };
  startsAt: string;
  endsAt: string;
  updatedAt: string;
  createdBy: string;
  comment: string;
  matchers: AmSilenceMatcher[];
}

export interface AlertChannelClientConfig {
  webhookUrlPreview?: string;
  hasWebhookUrl?: boolean;
  hasSecret?: boolean;
  hasAuthToken?: boolean;
  headerName?: string;
  smtpHost?: string;
  smtpPort?: number;
  useTls?: boolean;
  username?: string;
  hasPassword?: boolean;
  fromAddr?: string;
  toAddrs?: string[];
  chatId?: string;
  hasBotToken?: boolean;
  proxyUrl?: string;
  apiBase?: string;
}

export interface AlertChannelItem {
  id: string;
  name: string;
  type: ChannelType;
  enabled: boolean;
  severities: AlertSeverity[];
  clusterFilter: string;
  namespaceFilter: string;
  notifyResolved: boolean;
  templateId: string;
  config: AlertChannelClientConfig;
  createdAt: number;
  updatedAt: number;
  lastTestAt: number | null;
  lastTestOk: boolean | null;
  lastTestMessage: string;
}

export interface AlertChannelInput {
  name: string;
  type: ChannelType;
  enabled: boolean;
  severities: AlertSeverity[];
  clusterFilter: string;
  namespaceFilter: string;
  notifyResolved: boolean;
  templateId: string;
  config: Record<string, unknown>;
}

export interface AlertTemplateItem {
  id: string;
  name: string;
  channelType: ChannelType;
  format: string;
  title: string;
  body: string;
  builtin: boolean;
  enabled: boolean;
}

export interface DeliveryLogItem {
  id: string;
  timestamp: number;
  channelId: string;
  channelName: string;
  channelType: ChannelType;
  alertname: string;
  severity: AlertSeverity;
  cluster: string;
  status: 'firing' | 'resolved' | 'test' | string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface DeliveryStats24h {
  total: number;
  ok: number;
  fail: number;
}

export const CHANNEL_TYPE_META: Record<
  ChannelType,
  { label: string; shortLabel: string; hint: string }
> = {
  dingtalk: {
    label: '钉钉机器人',
    shortLabel: '钉钉',
    hint: '群自定义机器人 Webhook，支持可选加签 Secret 与 ActionCard 卡片',
  },
  wecom: {
    label: '企业微信机器人',
    shortLabel: '企业微信',
    hint: '企业微信群机器人 Webhook，支持 Markdown 富文本格式',
  },
  feishu: {
    label: '飞书机器人',
    shortLabel: '飞书',
    hint: '飞书自定义机器人 Webhook，支持交互卡片与可选签名校验',
  },
  email: {
    label: '邮件告警 (SMTP)',
    shortLabel: '邮件',
    hint: '标准 SMTP / SMTPS 服务，自动渲染 HTML 告警详情卡片',
  },
  telegram: {
    label: 'Telegram Bot',
    shortLabel: 'Telegram',
    hint: '自定义 Telegram Bot Token + Chat ID 实时推送',
  },
  webhook: {
    label: '通用 Webhook',
    shortLabel: 'Webhook',
    hint: '对接 Slack、Discord 或企业内部工单/告警网关的 JSON POST 回调',
  },
};

export const SILENCE_PRESETS: Array<{ label: string; minutes: number; tone: 'info' | 'warn' | 'err' }> = [
  { label: '1 小时', minutes: 60, tone: 'info' },
  { label: '3 小时', minutes: 180, tone: 'info' },
  { label: '6 小时', minutes: 360, tone: 'info' },
  { label: '12 小时', minutes: 720, tone: 'info' },
  { label: '24 小时', minutes: 1440, tone: 'warn' },
  { label: '36 小时', minutes: 2160, tone: 'warn' },
  { label: '7 天', minutes: 10080, tone: 'warn' },
  { label: '15 天', minutes: 21600, tone: 'err' },
  { label: '30 天', minutes: 43200, tone: 'err' },
  { label: '60 天', minutes: 86400, tone: 'err' },
  { label: '1 年', minutes: 525600, tone: 'err' },
];

const CSRF_HEADERS = {
  'Content-Type': 'application/json',
  'X-KubeSight-Auth': '1',
};

async function parseJsonSafe<T>(res: Response): Promise<T & { ok?: boolean; error?: string }> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T & { ok?: boolean; error?: string };
  } catch {
    return { ok: false, error: `服务返回异常 (HTTP ${res.status})` } as T & {
      ok?: boolean;
      error?: string;
    };
  }
}

export async function fetchAmAlerts(): Promise<{
  ok: boolean;
  alerts: EnrichedAmAlert[];
  error?: string;
}> {
  const res = await fetch('/dispatcher/am/alerts', {
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<{ alerts?: EnrichedAmAlert[] }>(res);
  return {
    ok: res.ok && data.ok !== false,
    alerts: Array.isArray(data.alerts) ? data.alerts : [],
    error: data.error,
  };
}

export async function fetchAmSilences(): Promise<{
  ok: boolean;
  silences: AmSilenceItem[];
  error?: string;
}> {
  const res = await fetch('/dispatcher/am/silences', {
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<{ silences?: AmSilenceItem[] }>(res);
  return {
    ok: res.ok && data.ok !== false,
    silences: Array.isArray(data.silences) ? data.silences : [],
    error: data.error,
  };
}

export async function createAmSilence(params: {
  matchers: AmSilenceMatcher[];
  durationMinutes: number;
  comment: string;
  createdBy: string;
  fingerprint?: string;
}): Promise<{ ok: boolean; silenceID?: string; endsAt?: string; error?: string }> {
  const res = await fetch('/dispatcher/am/silences', {
    method: 'POST',
    headers: CSRF_HEADERS,
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<{ silenceID?: string; endsAt?: string }>(res);
  return {
    ok: res.ok && data.ok === true,
    silenceID: data.silenceID,
    endsAt: data.endsAt,
    error: data.error,
  };
}

export async function expireAmSilence(id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/dispatcher/am/silences/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'X-KubeSight-Auth': '1' },
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<Record<string, unknown>>(res);
  return { ok: res.ok && data.ok === true, error: data.error };
}

export async function performAlertAction(params: {
  fingerprint: string;
  action: 'claim' | 'unclaim' | 'ack' | 'note';
  operator: string;
  note?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/dispatcher/am/alerts/action', {
    method: 'POST',
    headers: CSRF_HEADERS,
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<Record<string, unknown>>(res);
  return { ok: res.ok && data.ok === true, error: data.error };
}

export async function fetchAlertChannels(): Promise<{
  ok: boolean;
  channels: AlertChannelItem[];
  envTelegramConfigured: boolean;
  error?: string;
}> {
  const res = await fetch('/dispatcher/channels', {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<{
    channels?: AlertChannelItem[];
    envTelegramConfigured?: boolean;
  }>(res);
  return {
    ok: res.ok && data.ok !== false,
    channels: Array.isArray(data.channels) ? data.channels : [],
    envTelegramConfigured: Boolean(data.envTelegramConfigured),
    error: data.error,
  };
}

export async function createAlertChannel(
  input: AlertChannelInput,
): Promise<{ ok: boolean; channel?: AlertChannelItem; error?: string }> {
  const res = await fetch('/dispatcher/channels', {
    method: 'POST',
    headers: CSRF_HEADERS,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<{ channel?: AlertChannelItem }>(res);
  return { ok: res.ok && data.ok === true, channel: data.channel, error: data.error };
}

export async function updateAlertChannel(
  id: string,
  input: AlertChannelInput,
): Promise<{ ok: boolean; channel?: AlertChannelItem; error?: string }> {
  const res = await fetch(`/dispatcher/channels/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: CSRF_HEADERS,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(10000),
  });
  const data = await parseJsonSafe<{ channel?: AlertChannelItem }>(res);
  return { ok: res.ok && data.ok === true, channel: data.channel, error: data.error };
}

export async function deleteAlertChannel(id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/dispatcher/channels/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'X-KubeSight-Auth': '1' },
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<Record<string, unknown>>(res);
  return { ok: res.ok && data.ok === true, error: data.error };
}

export async function testAlertChannel(id: string): Promise<{
  ok: boolean;
  detail?: string;
  latencyMs?: number;
  channel?: AlertChannelItem;
  error?: string;
}> {
  const res = await fetch(`/dispatcher/channels/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    headers: CSRF_HEADERS,
    body: '{}',
    signal: AbortSignal.timeout(18000),
  });
  const data = await parseJsonSafe<{
    detail?: string;
    latencyMs?: number;
    channel?: AlertChannelItem;
  }>(res);
  return {
    ok: res.ok && data.ok === true,
    detail: data.detail || data.error,
    latencyMs: data.latencyMs,
    channel: data.channel,
    error: data.error,
  };
}

export async function fetchDeliveryLogs(limit = 60): Promise<{
  ok: boolean;
  logs: DeliveryLogItem[];
  stats24h: DeliveryStats24h;
}> {
  const res = await fetch(`/dispatcher/channels/logs?limit=${limit}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<{
    logs?: DeliveryLogItem[];
    stats24h?: DeliveryStats24h;
  }>(res);
  return {
    ok: res.ok && data.ok !== false,
    logs: Array.isArray(data.logs) ? data.logs : [],
    stats24h: data.stats24h || { total: 0, ok: 0, fail: 0 },
  };
}

export async function fetchAlertTemplates(): Promise<{
  ok: boolean;
  templates: AlertTemplateItem[];
}> {
  const res = await fetch('/dispatcher/templates', {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<{ templates?: AlertTemplateItem[] }>(res);
  return {
    ok: res.ok && data.ok !== false,
    templates: Array.isArray(data.templates) ? data.templates : [],
  };
}

export async function saveAlertTemplate(
  tpl: Partial<AlertTemplateItem> & { name: string; title: string; body: string },
  existingId?: string,
): Promise<{ ok: boolean; template?: AlertTemplateItem; error?: string }> {
  const url = existingId
    ? `/dispatcher/templates/${encodeURIComponent(existingId)}`
    : '/dispatcher/templates';
  const res = await fetch(url, {
    method: existingId ? 'PUT' : 'POST',
    headers: CSRF_HEADERS,
    body: JSON.stringify(tpl),
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<{ template?: AlertTemplateItem }>(res);
  return { ok: res.ok && data.ok === true, template: data.template, error: data.error };
}

export async function deleteAlertTemplate(id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/dispatcher/templates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'X-KubeSight-Auth': '1' },
    signal: AbortSignal.timeout(8000),
  });
  const data = await parseJsonSafe<Record<string, unknown>>(res);
  return { ok: res.ok && data.ok === true, error: data.error };
}

export function renderTemplatePreview(
  text: string,
  sample: Record<string, string> = {
    status_cn: '告警中',
    status_emoji: '🚨',
    severity_cn: '严重',
    severity: 'critical',
    alertname: 'KubePodCrashLooping',
    cluster: 'prod-shop',
    namespace: 'boutique-prod',
    pod: 'checkoutservice-6c7b9f-xk2p9',
    summary: '容器在过去 5 分钟内连续重启 4 次',
    description: 'ExitCode 137 (OOMKilled)，建议排查内存限制或内存泄漏',
    starts_at: '2026-12-06 19:30:00',
    url: 'http://kubesight/#/alerts',
  },
): string {
  let out = text || '';
  for (const [k, v] of Object.entries(sample)) {
    out = out.replaceAll(`{{${k}}}`, v);
  }
  return out;
}

export function formatAlertDuration(startsAtIso: string, nowMs = Date.now()): string {
  if (!startsAtIso) return '--';
  const t = Date.parse(startsAtIso);
  if (!Number.isFinite(t)) return '--';
  const diffSec = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (diffSec < 60) return `${diffSec} 秒`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时 ${mins % 60} 分`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}
