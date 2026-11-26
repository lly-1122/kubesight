import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatK8sMemory,
  parseClusterDeepLink,
  parseDeploymentRow,
  parsePodRow,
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
});
