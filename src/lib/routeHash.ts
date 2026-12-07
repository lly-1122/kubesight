export type RouteTab =
  | 'overview'
  | 'alerts'
  | 'metrics'
  | 'logs'
  | 'chat'
  | 'cluster'
  | 'approvals'
  | 'security';

export interface ParsedRoute {
  tab: RouteTab;
  sessionId?: string;
}

export function parseRouteFromHash(rawHash: string): ParsedRoute {
  const withoutPrefix = (rawHash || '').replace(/^#\/?/, '');
  const withoutQuery = withoutPrefix.split('?')[0];
  const trimmed = withoutQuery.replace(/\/+$/, '');

  if (!trimmed || trimmed === 'overview') return { tab: 'overview' };
  if (trimmed === 'alerts') return { tab: 'alerts' };
  if (trimmed === 'metrics') return { tab: 'metrics' };
  if (trimmed === 'logs') return { tab: 'logs' };
  if (trimmed === 'approvals') return { tab: 'approvals' };
  if (trimmed === 'cluster') return { tab: 'cluster' };
  if (trimmed === 'security') return { tab: 'security' };
  if (trimmed === 'chat') return { tab: 'chat' };
  if (trimmed.startsWith('chat/')) {
    const rawSegment = trimmed.slice(5);
    let sid = '';
    try {
      sid = decodeURIComponent(rawSegment).trim();
    } catch {
      sid = '';
    }
    return { tab: 'chat', sessionId: sid || undefined };
  }
  return { tab: 'overview' };
}

export function buildRouteHash(tab: RouteTab, sessionId?: string): string {
  return tab === 'chat' && sessionId
    ? `#/chat/${encodeURIComponent(sessionId)}`
    : `#/${tab}`;
}
