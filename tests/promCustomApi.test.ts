import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildWidgetAiPrompt,
  evaluateThreshold,
  formatMetricValue,
  isPointerDragGesture,
  resolvePromQueryTemplate,
} from '../src/lib/promCustomApi.ts';

describe('promCustomApi query templating, formatting & AI context builder', () => {
  it('resolves $namespace and $range accurately for ALL and single namespaces', () => {
    const presetQ =
      'round(sum(increase(kube_pod_container_status_restarts_total{namespace=~"$namespace"}[$range])))';
    assert.equal(
      resolvePromQueryTemplate(presetQ, 'ALL', 60, 'namespace'),
      'round(sum(increase(kube_pod_container_status_restarts_total{namespace=~".*"}[1h])))',
    );
    assert.equal(
      resolvePromQueryTemplate(presetQ, 'biz-test', 15, 'namespace'),
      'round(sum(increase(kube_pod_container_status_restarts_total{namespace=~"biz-test"}[15m])))',
    );

    // Exact matcher `namespace="$namespace"` upgrades safely to regex on ALL
    const exactQ = 'count(kube_pod_info{namespace="$namespace"})';
    assert.equal(
      resolvePromQueryTemplate(exactQ, 'ALL', 360, 'namespace'),
      'count(kube_pod_info{namespace=~".*"})',
    );
    assert.equal(
      resolvePromQueryTemplate(exactQ, 'kagent', 360, 'namespace'),
      'count(kube_pod_info{namespace="kagent"})',
    );
  });

  it('never rewrites user-authored free PromQL that contains no $namespace placeholder', () => {
    const customFreeQ = 'rate(traefik_service_requests_total{code=~"5.."}[5m])';
    assert.equal(resolvePromQueryTemplate(customFreeQ, 'ALL', 60, 'namespace'), customFreeQ);
    assert.equal(resolvePromQueryTemplate(customFreeQ, 'biz-test', 60, 'namespace'), customFreeQ);

    // Cluster-scoped template ignores single-namespace selection
    const clusterQ = 'sum(kube_pod_info{namespace=~"$namespace"})';
    assert.equal(
      resolvePromQueryTemplate(clusterQ, 'kagent', 60, 'cluster'),
      'sum(kube_pod_info{namespace=~".*"})',
    );
  });

  it('evaluates warn/crit thresholds and formats metric units cleanly', () => {
    assert.equal(evaluateThreshold(0, { warn: 1, crit: 5 }), 'ok');
    assert.equal(evaluateThreshold(2, { warn: 1, crit: 5 }), 'warn');
    assert.equal(evaluateThreshold(5, { warn: 1, crit: 5 }), 'crit');
    assert.equal(evaluateThreshold(null, { warn: 1, crit: 5 }), 'ok');

    assert.equal(formatMetricValue(16.17, '%'), '16.2%');
    assert.equal(formatMetricValue(2048, 'MiB'), '2.00 GiB');
    assert.equal(formatMetricValue(3, '次'), '3 次');
    assert.equal(formatMetricValue(null, '%'), '--');
  });

  it('builds structured AI troubleshooting context with PromQL, threshold & scope', () => {
    const prompt = buildWidgetAiPrompt({
      title: '容器内存占 Limit 比例 Top 5',
      promql: 'topk(5, container_memory_working_set_bytes)',
      currentValueText: '92.4%',
      severity: 'crit',
      threshold: { warn: 75, crit: 90 },
      unit: '%',
      timeWindow: 60,
      namespace: 'biz-test',
      topSummary: ['biz-test/demo-biz-abc: 92.4%'],
    });
    assert.ok(prompt.includes('容器内存占 Limit 比例 Top 5'));
    assert.ok(prompt.includes('92.4%'));
    assert.ok(prompt.includes('严重超标'));
    assert.ok(prompt.includes('时间窗口 1h'));
    assert.ok(prompt.includes('命名空间 biz-test'));
    assert.ok(prompt.includes('topk(5, container_memory_working_set_bytes)'));
    assert.ok(prompt.includes('biz-test/demo-biz-abc: 92.4%'));
  });

  it('distinguishes short click (pick mode) from drag gesture for AI probe', () => {
    assert.equal(isPointerDragGesture(0, 0), false);
    assert.equal(isPointerDragGesture(3, 4), false); // distance 5 < 6
    assert.equal(isPointerDragGesture(6, 0), true);
    assert.equal(isPointerDragGesture(-5, -5), true); // distance ~7.07 >= 6
  });
});
