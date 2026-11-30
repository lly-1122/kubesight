import type { Session } from '../types/kagent';

export type SessionCategory = 'qa' | 'alert';

/**
 * 是否为“真实告警驱动”的会话标题/名称。仅认强特征，避免把含“告警”字样的用户提问误判：
 * - 标题/名称以 `收到告警：` 开头
 * - 标题/名称以 `告警 ·` / `告警:` 等分隔符开头（dispatcher/告警派发派生标题）
 * - 命中 dispatcher 自动取证口吻：`收到 Prometheus 告警` / 含 `请立即自动取证`
 * 反例（必须归问答）：`请针对监控仪表盘卡片…`、`查看 … 告警规则…`、`请只读巡检…`
 */
export function isAlertSessionTitle(text: string): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  if (/^收到告警[：:]/.test(t)) return true;
  if (/^告警\s*[·:：]/.test(t)) return true;
  if (/收到\s*Prometheus\s*告警/.test(t)) return true;
  if (t.includes('请立即自动取证') && t.includes('告警')) return true;
  return false;
}

/**
 * 会话分类：
 * - 子智能体内部任务（source === 'agent'）→ 问答
 * - 会话来源标识为 alert/dispatcher → 告警
 * - 否则按标题/名称的强告警特征判定
 */
export function classifySession(
  session: Session,
  getTitle: (session: Session) => string,
): SessionCategory {
  if (session.source === 'agent') return 'qa';
  if (session.source && /alert|dispatcher/i.test(session.source)) return 'alert';
  const title = getTitle(session) || '';
  return isAlertSessionTitle(title) || isAlertSessionTitle(session.name) ? 'alert' : 'qa';
}
