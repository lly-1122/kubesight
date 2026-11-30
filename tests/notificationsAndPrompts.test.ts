import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectNewAlertToasts,
  detectNewApprovalToasts,
} from '../src/lib/liveNotifications.ts';
import {
  buildDeletePodPrompt,
  buildRestartWorkloadPrompt,
  buildScaleWorkloadPrompt,
} from '../src/lib/safeActionPrompts.ts';
import { buildWorkloadPromQueries } from '../src/lib/telemetryApi.ts';

describe('liveNotifications toast diff detector', () => {
  it('stays quiet on baseline scan and alerts only on newly arriving approvals', () => {
    const base = detectNewApprovalToasts(
      [{ sessionId: 's1', title: 'Old approval', toolSummary: 'k8s_patch_resource' }],
      new Set(),
      true,
      1000,
    );
    assert.equal(base.toasts.length, 0);
    assert.ok(base.nextSeen.has('s1'));

    const next = detectNewApprovalToasts(
      [
        { sessionId: 's1', approvalKey: 't1:c1', title: 'Old approval', toolSummary: 'k8s_patch_resource' },
        { sessionId: 's2', approvalKey: 't2:c2', title: 'New approval', toolSummary: 'k8s_delete_resource' },
      ],
      base.nextSeen,
      false,
      2000,
    );
    assert.equal(next.toasts.length, 2);
    assert.ok(next.toasts.some((t) => t.sessionId === 's2' && t.tone === 'approval'));

    // Same approval still pending -> no duplicate toast
    const same = detectNewApprovalToasts(
      [
        { sessionId: 's1', approvalKey: 't1:c1', title: 'Old approval', toolSummary: 'k8s_patch_resource' },
        { sessionId: 's2', approvalKey: 't2:c2', title: 'New approval', toolSummary: 'k8s_delete_resource' },
      ],
      next.nextSeen,
      false,
      3000,
    );
    assert.equal(same.toasts.length, 0);

    // Sequential second approval in the SAME session s2 -> triggers a fresh toast
    const seq = detectNewApprovalToasts(
      [
        { sessionId: 's2', approvalKey: 't3:c3', title: 'Second approval in s2', toolSummary: 'k8s_patch_resource' },
      ],
      same.nextSeen,
      false,
      4000,
    );
    assert.equal(seq.toasts.length, 1);
    assert.equal(seq.toasts[0].sessionId, 's2');
  });

  it('ignores noise alerts and re-notifies if a resolved alert fires again', () => {
    const noise = new Set(['Watchdog']);
    const watchdog = {
      labels: { alertname: 'Watchdog', namespace: 'monitoring' },
      annotations: { summary: 'always firing' },
      state: 'firing',
      activeAt: '2026-11-26T00:00:00Z',
    };
    const bizAlert = {
      labels: { alertname: 'BusinessPodCrashLooping', namespace: 'biz-test', pod: 'demo-1' },
      annotations: { summary: 'pod crashing' },
      state: 'firing',
      activeAt: '2026-11-26T01:00:00Z',
    };

    const r1 = detectNewAlertToasts([watchdog], noise, new Set(), true, 1000);
    assert.equal(r1.toasts.length, 0);

    const r2 = detectNewAlertToasts([watchdog, bizAlert], noise, r1.nextSeen, false, 2000);
    assert.equal(r2.toasts.length, 1);
    assert.ok(r2.toasts[0].title.includes('BusinessPodCrashLooping'));

    // Same alert still firing -> no duplicate toast
    const r3 = detectNewAlertToasts([watchdog, bizAlert], noise, r2.nextSeen, false, 3000);
    assert.equal(r3.toasts.length, 0);

    // Alert resolves
    const r4 = detectNewAlertToasts([watchdog], noise, r3.nextSeen, false, 4000);
    assert.equal(r4.toasts.length, 0);
    assert.equal(r4.nextSeen.size, 0);

    // Alert fires again -> triggers fresh toast
    const r5 = detectNewAlertToasts([watchdog, bizAlert], noise, r4.nextSeen, false, 5000);
    assert.equal(r5.toasts.length, 1);
  });
});

describe('workload PromQL & safe HITL quick action prompts', () => {
  it('builds escaped PromQL selectors for Pod, Deployment, and StatefulSet', () => {
    const podQ = buildWorkloadPromQueries('Pod', 'demo-business', 'web-abc-123');
    assert.ok(podQ.cpuQuery.includes('pod="web-abc-123"'));

    const depQ = buildWorkloadPromQueries('Deployment', 'demo-business', 'web.v1');
    // PromQL double-quoted regex requires \\. so Prometheus unescapes to \. for RE2
    assert.ok(depQ.cpuQuery.includes('pod=~"^web\\\\.v1-[a-z0-9]{6,10}-[a-z0-9]{5}$"'));
    // Verify tightened Deployment regex matches real RS pods and excludes sibling deployments
    const rx = /^kagent-ui-[a-z0-9]{6,10}-[a-z0-9]{5}$/;
    assert.ok(rx.test('kagent-ui-77565748d7-d9ttl'));
    assert.ok(!rx.test('kagent-ui-zh-6c5c4c585-dfb9w'));

    const stsQ = buildWorkloadPromQueries('StatefulSet', 'kagent', 'pg-main');
    assert.ok(stsQ.memQuery.includes('pod=~"^pg-main-[0-9]+$"'));
  });

  it('generates exact approval-gated instructions for restart, scale, and delete', () => {
    const restart = buildRestartWorkloadPrompt('Deployment', 'biz-test', 'demo-biz', '2026-11-26T12:00:00Z');
    assert.ok(restart.prompt.includes('k8s_patch_resource'));
    assert.ok(restart.prompt.includes('kubectl.kubernetes.io/restartedAt'));
    assert.ok(restart.prompt.includes('等待人工审批'));

    const scale = buildScaleWorkloadPrompt('StatefulSet', 'prod', 'redis', 1, -5);
    assert.ok(scale.title.includes('(1→0)'));
    assert.ok(scale.prompt.includes('"replicas":0'));

    const del = buildDeletePodPrompt('biz-test', 'stuck-pod', 'CrashLoopBackOff');
    assert.ok(del.prompt.includes('k8s_delete_resource'));
    assert.ok(del.prompt.includes('CrashLoopBackOff'));
  });
});
