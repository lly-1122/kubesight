import assert from 'node:assert/strict';
import test from 'node:test';
import { formatAlertDuration, renderTemplatePreview } from '../src/lib/alertsApi.ts';
import { findPointNearTimestamp, snapTimestampToGrid } from '../src/lib/chartCurve.ts';
import { computeClusterHealthScore } from '../src/lib/healthScore.ts';
import { computeRecommendedStep, formatSeriesLabel } from '../src/lib/metricsExplorerApi.ts';
import { buildRouteHash, parseRouteFromHash } from '../src/lib/routeHash.ts';
import type { ClusterTelemetry } from '../src/types/kagent.ts';

const HEALTHY_TELEMETRY: ClusterTelemetry = {
  nodesReady: 3,
  nodesTotal: 3,
  nodeLoad1: 0.4,
  nodes: [],
  podsRunning: 30,
  podsAbnormal: 0,
  restarts1h: 0,
  namespacesCount: 6,
  deploymentsTotal: 15,
  deploymentsUnavailable: 0,
  cpuPercent: 18,
  cpuCoresUsed: 2.1,
  cpuCoresTotal: 12,
  memoryPercent: 42,
  memoryUsedBytes: 6e9,
  memoryTotalBytes: 14e9,
  diskPercent: 35,
  diskUsedBytes: 30e9,
  diskTotalBytes: 90e9,
  netRxBytesPerSec: 12000,
  netTxBytesPerSec: 9000,
  podPhases: { Running: 30, Succeeded: 0, Pending: 0, Failed: 0, Unknown: 0 },
  namespacePods: [],
  topCpuPods: [],
  topMemPods: [],
  promAlerts: [],
  promAvailable: true,
  dispatchedAlerts: [],
  dispatcherAvailable: true,
  fetchedAt: Date.now(),
};

test('routeHash parses and builds alerts and metrics tabs', () => {
  assert.deepEqual(parseRouteFromHash('#/alerts'), { tab: 'alerts' });
  assert.deepEqual(parseRouteFromHash('#/metrics'), { tab: 'metrics' });
  assert.equal(buildRouteHash('alerts'), '#/alerts');
  assert.equal(buildRouteHash('metrics'), '#/metrics');
});

test('computeClusterHealthScore computes healthy and degraded states accurately', () => {
  const ok = computeClusterHealthScore({
    telemetry: HEALTHY_TELEMETRY,
    activeCriticalCount: 0,
    activeWarningCount: 0,
    deliveryFailCount24h: 0,
  });
  assert.equal(ok.score, 100);
  assert.equal(ok.statusLabel, '稳定运行');
  assert.equal(ok.tone, 'ok');

  const warn = computeClusterHealthScore({
    telemetry: HEALTHY_TELEMETRY,
    activeCriticalCount: 0,
    activeWarningCount: 3,
    deliveryFailCount24h: 0,
  });
  assert.equal(warn.score, 88);
  assert.equal(warn.statusLabel, '警戒巡检');

  const crit = computeClusterHealthScore({
    telemetry: { ...HEALTHY_TELEMETRY, nodesReady: 2, podsAbnormal: 2 },
    activeCriticalCount: 2,
    activeWarningCount: 1,
    deliveryFailCount24h: 1,
  });
  assert.ok(crit.score < 50);
  assert.equal(crit.statusLabel, '告警处置');
  assert.equal(crit.tone, 'err');
});

test('alertsApi template preview and duration formatting', () => {
  const rendered = renderTemplatePreview('【{{severity_cn}}】{{alertname}} @ {{cluster}}');
  assert.equal(rendered, '【严重】KubePodCrashLooping @ prod-shop');

  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(formatAlertDuration('2026-12-06T10:30:00Z', now), '1 小时 30 分');
  assert.equal(formatAlertDuration('2026-12-05T11:00:00Z', now), '1 天 1 小时');
});

test('metricsExplorerApi series label and recommended step helpers', () => {
  assert.equal(
    formatSeriesLabel({ namespace: 'boutique-prod', pod: 'frontend-1', job: 'kubelet' }, 0),
    'pod=frontend-1 · namespace=boutique-prod · job=kubelet',
  );
  assert.equal(computeRecommendedStep(15), 15);
  assert.equal(computeRecommendedStep(60), 30);
  assert.equal(computeRecommendedStep(1440), 600);
});

test('chartCurve timestamp-based hover lookup ignores sparse right-only series when hovering left', () => {
  const grid = [1000, 31000, 61000, 91000, 121000];
  assert.equal(snapTimestampToGrid(grid, 33000), 31000);
  assert.equal(snapTimestampToGrid(grid, 118000), 121000);

  const sparseRightOnly = [{ ts: 121000, value: 0.005 }];
  assert.equal(findPointNearTimestamp(sparseRightOnly, 31000, 16500), null);
  assert.deepEqual(findPointNearTimestamp(sparseRightOnly, 121000, 16500), {
    ts: 121000,
    value: 0.005,
  });

  const gappedSeries = [
    { ts: 1000, value: 1 },
    { ts: 91000, value: 3 },
  ];
  assert.equal(findPointNearTimestamp(gappedSeries, 31000, 16500), null);
  assert.deepEqual(findPointNearTimestamp(gappedSeries, 91000, 16500), { ts: 91000, value: 3 });
});
