import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatSessionDisplay } from '../src/lib/sessionTitleFormat.ts';

describe('formatSessionDisplay', () => {
  it('strips verbose prefixes and extracts alert name + namespace', () => {
    const a = formatSessionDisplay('告警 · NodeClockSkewDetected (monitoring)');
    assert.equal(a.primary, 'NodeClockSkewDetected');
    assert.equal(a.namespace, 'monitoring');

    const b = formatSessionDisplay('告警 · BusinessPodCrashLooping (biz-test/demo-biz)');
    assert.equal(b.primary, 'BusinessPodCrashLooping');
    assert.equal(b.namespace, 'biz-test');
  });

  it('extracts core object / anomaly from dispatcher alert sentences', () => {
    const c = formatSessionDisplay('收到告警：命名空间 biz-test 的 demo-biz 出现 CrashLoopBackOff');
    assert.equal(c.namespace, 'biz-test');
    assert.ok(['CrashLoopBackOff', 'demo-biz'].includes(c.primary), c.primary);
  });

  it('uses 【card title】 for monitor-card sessions and does not over-strip user prompts', () => {
    const d = formatSessionDisplay('请针对监控仪表盘卡片【节点 CPU 水位】做只读排障分析');
    assert.equal(d.primary, '节点 CPU 水位');

    const e = formatSessionDisplay('请只读巡检 biz-test 的 demo-biz 是否健康');
    assert.equal(e.primary, 'demo-biz');
    assert.equal(e.namespace, 'biz-test');

    const f = formatSessionDisplay('查看 Prometheus 告警规则');
    assert.ok(f.primary.includes('告警规则'));
  });
});
