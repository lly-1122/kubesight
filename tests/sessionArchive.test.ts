import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  archiveOlderSessionsInState,
  archiveSessionInState,
  buildArchiveIndexMarkdown,
  DEFAULT_ARCHIVE_STATE,
  groupArchivedByMonth,
  partitionSessions,
  restoreSessionInState,
  type SessionArchiveState,
} from '../src/lib/sessionArchive.ts';
import type { Session } from '../src/types/kagent.ts';

const mkSession = (id: string, name: string, updatedIso: string, source?: string): Session => ({
  id,
  name,
  user_id: 'admin@kagent.dev',
  agent_id: 'kagent__NS__my_first_k8s_agent',
  created_at: updatedIso,
  updated_at: updatedIso,
  source,
});

describe('sessionArchive periodic & manual archiving', () => {
  const nowMs = Date.parse('2026-11-27T08:00:00Z');

  it('auto-archives sessions older than threshold while protecting pending HITL approvals', () => {
    const sessions = [
      mkSession('s-fresh', '最近巡检', '2026-11-26T10:00:00Z'), // 1 day old
      mkSession('s-old-done', '十天前排查', '2026-11-17T08:00:00Z'), // 10 days old
      mkSession('s-old-pending', '待审批老告警', '2026-11-10T08:00:00Z'), // 17 days old, pending!
    ];
    const pending = new Set(['s-old-pending']);
    const state: SessionArchiveState = { ...DEFAULT_ARCHIVE_STATE, autoArchiveDays: 7 };

    const { active, archived } = partitionSessions(sessions, state, pending, nowMs);
    assert.deepEqual(
      active.map((s) => s.id),
      ['s-fresh', 's-old-pending'],
    );
    assert.equal(archived.length, 1);
    assert.equal(archived[0].session.id, 's-old-done');
    assert.equal(archived[0].reason, 'auto');
  });

  it('supports manual archive and pins restored sessions against re-auto-archiving', () => {
    const oldSess = mkSession('s-old', '旧告警排查', '2026-11-01T08:00:00Z');
    const freshSess = mkSession('s-new', '新排查', '2026-11-27T07:00:00Z');
    const pending = new Set<string>();

    // Manually archive fresh session
    let st = archiveSessionInState({ ...DEFAULT_ARCHIVE_STATE, autoArchiveDays: 7 }, 's-new');
    let res = partitionSessions([freshSess, oldSess], st, pending, nowMs);
    assert.equal(res.active.length, 0);
    assert.equal(res.archived.length, 2);
    assert.equal(res.archived.find((x) => x.session.id === 's-new')?.reason, 'manual');

    // Restore old session -> pinned so autoArchiveDays=7 does not immediately re-archive it
    st = restoreSessionInState(st, 's-old');
    res = partitionSessions([freshSess, oldSess], st, pending, nowMs);
    assert.deepEqual(
      res.active.map((s) => s.id),
      ['s-old'],
    );
    assert.deepEqual(
      res.archived.map((x) => x.session.id),
      ['s-new'],
    );
  });

  it('bulk-archives old non-active sessions and groups archived ledger by month', () => {
    const sessions = [
      mkSession('s-cur', '当前正在看', '2026-11-20T08:00:00Z'),
      mkSession('s-2d', '两天前记录', '2026-11-25T06:00:00Z'),
      mkSession('s-oct', '十月故障复盘', '2026-10-15T08:00:00Z'),
      mkSession('s-just', '刚创建', '2026-11-27T07:30:00Z'),
    ];
    const baseState: SessionArchiveState = { ...DEFAULT_ARCHIVE_STATE, autoArchiveDays: 0 };
    const { nextState, newlyArchivedCount } = archiveOlderSessionsInState(
      sessions,
      baseState,
      new Set(),
      's-cur',
      24,
      nowMs,
    );
    assert.equal(newlyArchivedCount, 2);

    const { active, archived } = partitionSessions(sessions, nextState, new Set(), nowMs);
    assert.deepEqual(
      active.map((s) => s.id),
      ['s-cur', 's-just'],
    );

    const groups = groupArchivedByMonth(archived);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].monthKey, '2026-11');
    assert.equal(groups[1].monthKey, '2026-10');

    const md = buildArchiveIndexMarkdown(archived, (s) => s.name, '2026-11-27T08:00:00Z');
    assert.ok(md.includes('# KubeSight 历史排障会话归档索引'));
    assert.ok(md.includes('十月故障复盘'));
    assert.ok(md.includes('`s-oct`'));
  });
});
