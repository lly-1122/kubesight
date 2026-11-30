import type { PromAlert } from '../types/kagent.ts';

export type ToastTone = 'approval' | 'alert';

export interface LiveToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  body: string;
  createdAt: number;
  sessionId?: string;
  alertKey?: string;
}

export interface PendingApprovalSnapshot {
  sessionId: string;
  approvalKey?: string;
  title: string;
  toolSummary: string;
}

export function buildPromAlertKey(alert: PromAlert): string {
  const labels = alert.labels || {};
  return `${labels.alertname || 'Alert'}|${labels.namespace || '-'}|${labels.pod || '-'}`;
}

/**
 * Detects newly arrived pending approvals compared to previously observed keys.
 * Keys by `sessionId::approvalKey` (when available) and keeps only currently active keys
 * so sequential HITL approvals in the same multi-turn session always emit a fresh toast.
 * On the first baseline scan (`isBaseline = true`), returns no toasts so page load stays quiet.
 */
export function detectNewApprovalToasts(
  current: PendingApprovalSnapshot[],
  seenKeys: Set<string>,
  isBaseline: boolean,
  nowMs = Date.now(),
): { toasts: LiveToastItem[]; nextSeen: Set<string> } {
  const nextSeen = new Set<string>();
  const toasts: LiveToastItem[] = [];

  for (const item of current) {
    const key = item.approvalKey ? `${item.sessionId}::${item.approvalKey}` : item.sessionId;
    nextSeen.add(key);
    if (!seenKeys.has(key) && !isBaseline) {
      toasts.push({
        id: `approval-${key}-${nowMs}`,
        tone: 'approval',
        title: '新待审批变更',
        body: item.toolSummary ? `${item.title} · ${item.toolSummary}` : item.title,
        createdAt: nowMs,
        sessionId: item.sessionId,
      });
    }
  }

  return { toasts, nextSeen };
}

/**
 * Detects newly firing non-noise Prometheus alerts compared to previously observed alert keys.
 * Also removes resolved alerts from `nextSeen` so a re-firing incident triggers a fresh toast.
 */
export function detectNewAlertToasts(
  promAlerts: PromAlert[],
  noiseSet: Set<string>,
  seenAlertKeys: Set<string>,
  isBaseline: boolean,
  nowMs = Date.now(),
): { toasts: LiveToastItem[]; nextSeen: Set<string> } {
  const firingBusiness = promAlerts.filter(
    (a) => a.state === 'firing' && !noiseSet.has(a.labels?.alertname || ''),
  );
  const activeKeys = new Set(firingBusiness.map(buildPromAlertKey));
  const nextSeen = new Set<string>();
  const toasts: LiveToastItem[] = [];

  for (const alert of firingBusiness) {
    const key = buildPromAlertKey(alert);
    nextSeen.add(key);
    if (!seenAlertKeys.has(key) && !isBaseline) {
      const name = alert.labels?.alertname || 'Alert';
      const ns = alert.labels?.namespace;
      const pod = alert.labels?.pod;
      const scope = ns && pod ? `${ns}/${pod}` : ns || '';
      const summary = alert.annotations?.summary || alert.annotations?.description || '触发集群告警规则';
      toasts.push({
        id: `alert-${key}-${nowMs}`,
        tone: 'alert',
        title: `新告警 · ${name}`,
        body: scope ? `${scope} — ${summary}` : summary,
        createdAt: nowMs,
        alertKey: key,
      });
    }
  }

  // Keep active keys only so resolved alerts can alert again if they re-fire later
  for (const k of activeKeys) {
    nextSeen.add(k);
  }

  return { toasts, nextSeen };
}
