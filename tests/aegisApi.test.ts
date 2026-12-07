import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildKubeSightMitigationPrompt,
  getAegisWorkbenchUrl,
  type SecurityEventItem,
} from '../src/lib/aegisApi.ts';
import { isProtectedApiUrl } from '../src/lib/authApi.ts';
import { buildRouteHash, parseRouteFromHash } from '../src/lib/routeHash.ts';

describe('aegisApi & security route integration', () => {
  it('treats /aegis/* as auth-protected routes and parses #/security hash', () => {
    assert.equal(isProtectedApiUrl('/aegis/status'), true);
    assert.equal(isProtectedApiUrl('/aegis/start'), true);
    assert.deepEqual(parseRouteFromHash('#/security'), { tab: 'security' });
    assert.equal(buildRouteHash('security'), '#/security');
  });

  it('builds safe HITL KubeSight mitigation prompts with AegisOps triage context', () => {
    const ev: SecurityEventItem = {
      id: 'sec-1',
      fingerprint: 'fp1',
      ruleId: 'sqli_probe',
      attackType: 'sqli',
      title: 'SQL 注入探测',
      severity: 'high',
      mitreTactic: 'TA0001 / T1190',
      srcIp: '203.0.113.45',
      target: '/api/orders',
      sourcePod: 'demo-business/web',
      hits: 14,
      samples: ['GET /api/orders?id=1%27%20OR%201=1--'],
      suggestion: '核查参数化查询',
      simulated: false,
      status: 'triaged',
      firstSeen: '2026-12-02T05:00:00Z',
      lastSeen: '2026-12-02T05:05:00Z',
      triage: {
        verdict: '确认攻击',
        riskLevel: 'high',
        confidence: 92,
        summary: '高频 SQL 注入载荷探测订单接口。',
        attackIntent: '尝试读取业务表敏感数据',
        recommendedActions: ['检查 SQL 参数绑定', '封禁来源 IP'],
        k8sMitigationHint: '经人工审批后下发 NetworkPolicy 隔离',
        triagedAt: '2026-12-02T05:06:00Z',
      },
      aegisSessionId: 'sess-1',
      aegisCaseId: null,
    };

    const prompt = buildKubeSightMitigationPrompt(ev);
    assert.ok(prompt.includes('203.0.113.45'));
    assert.ok(prompt.includes('确认攻击'));
    assert.ok(prompt.includes('92%'));
    assert.ok(prompt.includes('人工审批'));
    assert.ok(getAegisWorkbenchUrl(5200, '/').includes(':5200/'));
  });
});
