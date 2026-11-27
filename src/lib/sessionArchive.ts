import type { Session } from '../types/kagent';

export type AutoArchiveDays = 0 | 1 | 3 | 7 | 14 | 30;

export interface SessionArchiveState {
  /** Auto-archive non-pending sessions inactive for >= N days (0 = disabled). */
  autoArchiveDays: AutoArchiveDays;
  /** Session IDs explicitly archived by the administrator. */
  archivedIds: string[];
  /** Session IDs manually restored by the administrator (never re-auto-archived). */
  pinnedActiveIds: string[];
}

export interface ArchivedSessionEntry {
  session: Session;
  reason: 'manual' | 'auto';
}

export interface ArchivedMonthGroup {
  monthKey: string;
  label: string;
  items: ArchivedSessionEntry[];
}

export const SESSION_ARCHIVE_STORAGE_KEY = 'ks-session-archive-v1';

export const AUTO_ARCHIVE_OPTIONS: Array<{ days: AutoArchiveDays; label: string }> = [
  { days: 0, label: '关闭自动归档' },
  { days: 1, label: '超过 1 天' },
  { days: 3, label: '超过 3 天' },
  { days: 7, label: '超过 7 天（推荐）' },
  { days: 14, label: '超过 14 天' },
  { days: 30, label: '超过 30 天' },
];

export const DEFAULT_ARCHIVE_STATE: SessionArchiveState = {
  autoArchiveDays: 7,
  archivedIds: [],
  pinnedActiveIds: [],
};

const VALID_DAYS = new Set<number>([0, 1, 3, 7, 14, 30]);
const DAY_MS = 86_400_000;

export function loadArchiveState(): SessionArchiveState {
  if (typeof window === 'undefined') return { ...DEFAULT_ARCHIVE_STATE };
  try {
    const raw = window.localStorage.getItem(SESSION_ARCHIVE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ARCHIVE_STATE };
    const parsed = JSON.parse(raw) as Partial<SessionArchiveState>;
    const days =
      typeof parsed.autoArchiveDays === 'number' && VALID_DAYS.has(parsed.autoArchiveDays)
        ? (parsed.autoArchiveDays as AutoArchiveDays)
        : DEFAULT_ARCHIVE_STATE.autoArchiveDays;
    return {
      autoArchiveDays: days,
      archivedIds: Array.isArray(parsed.archivedIds)
        ? parsed.archivedIds.filter((x): x is string => typeof x === 'string')
        : [],
      pinnedActiveIds: Array.isArray(parsed.pinnedActiveIds)
        ? parsed.pinnedActiveIds.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return { ...DEFAULT_ARCHIVE_STATE };
  }
}

export function saveArchiveState(state: SessionArchiveState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SESSION_ARCHIVE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota / privacy-mode storage errors
  }
}

export function getArchiveReason(
  session: Session,
  state: SessionArchiveState,
  pendingSessionIds: Set<string>,
  nowMs: number = Date.now(),
): 'manual' | 'auto' | null {
  // Pending HITL approval sessions must NEVER be hidden in the archive
  if (pendingSessionIds.has(session.id)) return null;

  if (state.archivedIds.includes(session.id)) return 'manual';
  if (state.pinnedActiveIds.includes(session.id)) return null;

  if (state.autoArchiveDays > 0) {
    const ts = Date.parse(session.updated_at || session.created_at || '');
    if (Number.isFinite(ts) && nowMs - ts >= state.autoArchiveDays * DAY_MS) {
      return 'auto';
    }
  }
  return null;
}

export function partitionSessions(
  sessions: Session[],
  state: SessionArchiveState,
  pendingSessionIds: Set<string>,
  nowMs: number = Date.now(),
): {
  active: Session[];
  archived: ArchivedSessionEntry[];
} {
  const active: Session[] = [];
  const archived: ArchivedSessionEntry[] = [];
  for (const session of sessions) {
    const reason = getArchiveReason(session, state, pendingSessionIds, nowMs);
    if (reason) {
      archived.push({ session, reason });
    } else {
      active.push(session);
    }
  }
  return { active, archived };
}

export function archiveSessionInState(
  state: SessionArchiveState,
  sessionId: string,
): SessionArchiveState {
  const archivedSet = new Set(state.archivedIds);
  archivedSet.add(sessionId);
  return {
    ...state,
    archivedIds: Array.from(archivedSet),
    pinnedActiveIds: state.pinnedActiveIds.filter((id) => id !== sessionId),
  };
}

export function restoreSessionInState(
  state: SessionArchiveState,
  sessionId: string,
): SessionArchiveState {
  const pinnedSet = new Set(state.pinnedActiveIds);
  pinnedSet.add(sessionId);
  return {
    ...state,
    archivedIds: state.archivedIds.filter((id) => id !== sessionId),
    pinnedActiveIds: Array.from(pinnedSet),
  };
}

/**
 * Bulk-archives non-pending, non-active sessions older than `olderThanHours` (default 24h).
 */
export function archiveOlderSessionsInState(
  sessions: Session[],
  state: SessionArchiveState,
  pendingSessionIds: Set<string>,
  activeSessionId: string | undefined,
  olderThanHours = 24,
  nowMs: number = Date.now(),
): { nextState: SessionArchiveState; newlyArchivedCount: number } {
  const archivedSet = new Set(state.archivedIds);
  const pinnedSet = new Set(state.pinnedActiveIds);
  const cutoff = nowMs - olderThanHours * 3_600_000;
  let newlyArchivedCount = 0;

  for (const s of sessions) {
    if (s.source === 'agent') continue;
    if (s.id === activeSessionId) continue;
    if (pendingSessionIds.has(s.id)) continue;
    if (getArchiveReason(s, state, pendingSessionIds, nowMs) !== null) continue;
    const ts = Date.parse(s.updated_at || s.created_at || '');
    if (Number.isFinite(ts) && ts <= cutoff) {
      archivedSet.add(s.id);
      pinnedSet.delete(s.id);
      newlyArchivedCount++;
    }
  }

  return {
    nextState: {
      ...state,
      archivedIds: Array.from(archivedSet),
      pinnedActiveIds: Array.from(pinnedSet),
    },
    newlyArchivedCount,
  };
}

export function groupArchivedByMonth(entries: ArchivedSessionEntry[]): ArchivedMonthGroup[] {
  const map = new Map<string, ArchivedMonthGroup>();
  for (const entry of entries) {
    const ms = Date.parse(entry.session.updated_at || entry.session.created_at || '');
    let monthKey = 'unknown';
    let label = '未知日期';
    if (Number.isFinite(ms)) {
      const d = new Date(ms);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      monthKey = `${y}-${m}`;
      label = `${y}年${m}月`;
    }
    let grp = map.get(monthKey);
    if (!grp) {
      grp = { monthKey, label, items: [] };
      map.set(monthKey, grp);
    }
    grp.items.push(entry);
  }
  return Array.from(map.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

export function buildArchiveIndexMarkdown(
  entries: ArchivedSessionEntry[],
  getTitle: (s: Session) => string,
  exportedAtIso: string = new Date().toISOString(),
): string {
  const lines: string[] = [
    '# KubeSight 历史排障会话归档索引',
    '',
    `- 导出时间：${exportedAtIso}`,
    `- 归档会话总数：${entries.length}`,
    '',
    '| 时间 | 会话标题 | 智能体 | 归档方式 | 会话 ID |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const { session, reason } of entries) {
    const title = getTitle(session).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const agent = (session.agent_id || '-').split('__NS__').pop()?.replace(/_/g, '-') || '-';
    const ts = (session.updated_at || session.created_at || '').slice(0, 19).replace('T', ' ');
    const mode = reason === 'auto' ? '定期自动' : '手动归档';
    lines.push(`| ${ts || '-'} | ${title} | ${agent} | ${mode} | \`${session.id}\` |`);
  }
  lines.push('');
  return lines.join('\n');
}
