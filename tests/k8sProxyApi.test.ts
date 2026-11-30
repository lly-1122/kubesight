import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatK8sMemory,
  parseClusterDeepLink,
  parseConfigMapRow,
  parseCronJobRow,
  parseDeploymentRow,
  parsePodRow,
  parsePvcRow,
  parseStatefulSetRow,
  resolveDeepLinkFilters,
  stripManagedFields,
} from '../src/lib/k8sProxyApi.ts';

describe('k8sProxyApi native cluster parsers', () => {
  it('parses healthy and ImagePullBackOff pods cleanly', () => {
    const abnormalPod = parsePodRow({
      metadata: { name: 'demo-biz-6db7757d4f-s6cvx', namespace: 'biz-test' },
      spec: {
        nodeName: 'k3s-1',
        containers: [{ name: 'nginx', image: 'nginx:broken-tag-999' }],
      },
      status: {
        phase: 'Pending',
        containerStatuses: [
          {
            name: 'nginx',
            ready: false,
            restartCount: 0,
            state: { waiting: { reason: 'ImagePullBackOff' } },
          },
        ],
      },
    });
    assert.equal(abnormalPod.displayStatus, 'ImagePullBackOff');
    assert.equal(abnormalPod.isAbnormal, true);
    assert.equal(abnormalPod.readyCount, 0);

    const healthyPod = parsePodRow({
      metadata: { name: 'demo-biz-5f5ff6d6cf-xshm5', namespace: 'biz-test' },
      spec: {
        containers: [{ name: 'nginx', image: 'nginx:1.27-alpine' }],
      },
      status: {
        phase: 'Running',
        podIP: '10.42.0.39',
        containerStatuses: [{ name: 'nginx', ready: true, restartCount: 0 }],
      },
    });
    assert.equal(healthyPod.displayStatus, 'Running');
    assert.equal(healthyPod.isHealthy, true);
    assert.equal(healthyPod.isAbnormal, false);
  });

  it('maps Headlamp-style deep link paths to native ClusterResourcesPage tab & inspector target', () => {
    assert.deepEqual(parseClusterDeepLink('/c/main/pods/biz-test/demo-biz-5f5ff6d6cf-xshm5'), {
      tab: 'pods',
      namespace: 'biz-test',
      inspect: { kind: 'Pod', namespace: 'biz-test', name: 'demo-biz-5f5ff6d6cf-xshm5' },
    });
    assert.deepEqual(parseClusterDeepLink('/c/main/pods?namespaces=kagent'), {
      tab: 'pods',
      namespace: 'kagent',
    });
    assert.deepEqual(parseClusterDeepLink('/c/main/deployments/biz-test/demo-biz'), {
      tab: 'deployments',
      namespace: 'biz-test',
      inspect: { kind: 'Deployment', namespace: 'biz-test', name: 'demo-biz' },
    });
    assert.deepEqual(parseClusterDeepLink('/c/main/nodes'), {
      tab: 'nodes',
    });
  });

  it('strips verbose managedFields and formats node memory capacity', () => {
    const cleaned = stripManagedFields({
      kind: 'Pod',
      metadata: { name: 'p1', managedFields: [{ manager: 'kubelet' }] },
    });
    assert.equal((cleaned.metadata as Record<string, unknown>).managedFields, undefined);
    assert.equal(formatK8sMemory('16384000Ki'), '15.6 GiB');

    const dep = parseDeploymentRow({
      metadata: { name: 'demo-biz', namespace: 'biz-test' },
      spec: { replicas: 1, template: { spec: { containers: [{ image: 'nginx:1.27-alpine' }] } } },
      status: { readyReplicas: 1, availableReplicas: 1, unavailableReplicas: 0 },
    });
    assert.equal(dep.isHealthy, true);
  });

  it('parses StatefulSet, CronJob, PVC, ConfigMap rows and deep links', () => {
    const sts = parseStatefulSetRow({
      metadata: { name: 'pg', namespace: 'db' },
      spec: { replicas: 2, serviceName: 'pg-headless', template: { spec: { containers: [{ image: 'postgres:16' }] } } },
      status: { readyReplicas: 1, currentReplicas: 2 },
    });
    assert.equal(sts.isHealthy, false);
    assert.equal(sts.serviceName, 'pg-headless');

    const cj = parseCronJobRow({
      metadata: { name: 'nightly-backup', namespace: 'ops' },
      spec: { schedule: '0 2 * * *', suspend: false },
      status: { active: [{ name: 'job-1' }], lastScheduleTime: '2026-11-26T02:00:00Z' },
    });
    assert.equal(cj.schedule, '0 2 * * *');
    assert.equal(cj.activeCount, 1);

    const pvc = parsePvcRow({
      metadata: { name: 'kagent-postgresql', namespace: 'kagent' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '500Mi' } } },
      status: { phase: 'Bound', capacity: { storage: '500Mi' } },
    });
    assert.equal(pvc.isBound, true);
    assert.equal(pvc.capacity, '500Mi');

    const cm = parseConfigMapRow({
      metadata: { name: 'kubesight-ui-nginx', namespace: 'kagent' },
      data: { 'default.conf': 'server { listen 80; }' },
    });
    assert.equal(cm.dataCount, 1);
    assert.deepEqual(cm.keys, ['default.conf']);
    assert.ok(cm.totalBytes > 10);

    assert.deepEqual(parseClusterDeepLink('/c/main/statefulsets/db/pg'), {
      tab: 'statefulsets',
      namespace: 'db',
      inspect: { kind: 'StatefulSet', namespace: 'db', name: 'pg' },
    });
    assert.deepEqual(parseClusterDeepLink('/c/main/pvcs/kagent/kagent-postgresql'), {
      tab: 'pvcs',
      namespace: 'kagent',
      inspect: { kind: 'PersistentVolumeClaim', namespace: 'kagent', name: 'kagent-postgresql' },
    });
    assert.deepEqual(parseClusterDeepLink('/c/main/configmaps?namespaces=kagent'), {
      tab: 'configmaps',
      namespace: 'kagent',
    });
  });

  it('parses pod status / abnormal / search query params and resets stale filters cleanly', () => {
    const runningTarget = parseClusterDeepLink('/c/main/pods?status=running');
    assert.deepEqual(runningTarget, {
      tab: 'pods',
      namespace: undefined,
      podStatus: 'running',
    });
    assert.deepEqual(resolveDeepLinkFilters(runningTarget), {
      tab: 'pods',
      namespaceFilter: 'ALL',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'running',
      shouldCloseInspector: true,
    });

    const succeededTarget = parseClusterDeepLink('/c/main/pods?status=succeeded');
    assert.deepEqual(resolveDeepLinkFilters(succeededTarget), {
      tab: 'pods',
      namespaceFilter: 'ALL',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'succeeded',
      shouldCloseInspector: true,
    });

    const abnormalTarget = parseClusterDeepLink('/c/main/pods?status=abnormal');
    assert.deepEqual(resolveDeepLinkFilters(abnormalTarget), {
      tab: 'pods',
      namespaceFilter: 'ALL',
      search: '',
      onlyAbnormal: true,
      podStatusFilter: 'all',
      shouldCloseInspector: true,
    });

    // Drilling down to a specific namespace clears stale search & abnormal/status filters
    const nsTarget = parseClusterDeepLink('/c/main/pods?namespaces=kagent');
    assert.deepEqual(resolveDeepLinkFilters(nsTarget), {
      tab: 'pods',
      namespaceFilter: 'kagent',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'all',
      shouldCloseInspector: true,
    });

    // Drilling down to a plain pods/deployments list resets namespace to ALL and search to ''
    assert.deepEqual(resolveDeepLinkFilters(parseClusterDeepLink('/c/main/pods')), {
      tab: 'pods',
      namespaceFilter: 'ALL',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'all',
      shouldCloseInspector: true,
    });
    assert.deepEqual(resolveDeepLinkFilters(parseClusterDeepLink('/c/main/deployments')), {
      tab: 'deployments',
      namespaceFilter: 'ALL',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'all',
      shouldCloseInspector: true,
    });

    // Inspecting a specific Pod keeps inspector open while clearing stale search & status filters
    const inspectTarget = parseClusterDeepLink('/c/main/pods/biz-test/demo-biz-5f5ff6d6cf-xshm5');
    assert.deepEqual(resolveDeepLinkFilters(inspectTarget), {
      tab: 'pods',
      namespaceFilter: 'biz-test',
      search: '',
      onlyAbnormal: false,
      podStatusFilter: 'all',
      shouldCloseInspector: false,
    });

    // Explicit search query ?q= is respected when supplied
    const qTarget = parseClusterDeepLink('/c/main/pods?namespaces=monitoring&q=prometheus');
    assert.deepEqual(resolveDeepLinkFilters(qTarget), {
      tab: 'pods',
      namespaceFilter: 'monitoring',
      search: 'prometheus',
      onlyAbnormal: false,
      podStatusFilter: 'all',
      shouldCloseInspector: true,
    });
  });
});
