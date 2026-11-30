import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifySession, isAlertSessionTitle } from '../src/lib/sessionCategory.ts';
import type { Session } from '../src/types/kagent.ts';

const S = (o: Partial<Session> & { name: string }): Session =>
  ({
    id: 'sess-x',
    user_id: 'u',
    agent_id: 'a',
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
    ...o,
  }) as Session;

const titleFromName = (s: Session) => s.name;

describe('session category (strict)', () => {
  it('isAlertSessionTitle only matches true alert-driven titles', () => {
    assert.equal(isAlertSessionTitle('告警 · NodeClockSkewDetected (monitoring)'), true);
    assert.equal(isAlertSessionTitle('收到告警：命名空间 biz-test 的 demo-biz'), true);
    assert.equal(isAlertSessionTitle('收到 Prometheus 告警，请立即自动取证'), true);
    // 用户手动发起，即使含“告警”也必须是问答
    assert.equal(isAlertSessionTitle('请针对监控仪表盘卡片【节点 CPU 水位】做只读排障'), false);
    assert.equal(isAlertSessionTitle('查看 Prometheus 告警规则'), false);
    assert.equal(isAlertSessionTitle('请只读巡检 biz-test 的 demo-biz 是否健康'), false);
    assert.equal(isAlertSessionTitle('检查集群告警'), false);
  });

  it('classifySession splits qa / alert; subagent forced qa; source marker works', () => {
    assert.equal(classifySession(S({ name: '告警 · A' }), titleFromName), 'alert');
    assert.equal(classifySession(S({ name: '收到告警：B' }), titleFromName), 'alert');
    assert.equal(classifySession(S({ name: '请针对监控仪表盘卡片【X】告警' }), titleFromName), 'qa');
    assert.equal(classifySession(S({ name: '查看告警规则' }), titleFromName), 'qa');
    assert.equal(classifySession(S({ name: '告警 · C', source: 'agent' }), titleFromName), 'qa');
    assert.equal(classifySession(S({ name: '任意', source: 'dispatcher' }), titleFromName), 'alert');
  });
});
