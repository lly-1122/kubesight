import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assembleNodeTelemetry,
  buildNodeInstanceMatcher,
  computeBottleneckMetric,
  sortNodesByHealthAndPressure,
} from '../src/lib/nodeTelemetry.ts';
import {
  buildWidgetAiPrompt,
  evaluateThreshold,
  resolvePromQueryTemplate,
} from '../src/lib/promCustomApi.ts';
import type { NodeTelemetryItem } from '../src/types/kagent.ts';

function makeNode(overrides: Partial<NodeTelemetryItem> & { nodeName: string; internalIP: string }): NodeTelemetryItem {
  return {
    instance: `${overrides.internalIP}:9100`,
    roles: ['worker'],
    kubeletVersion: 'v1.37.2+k3s1',
    ready: true,
    pressures: [],
    cpuPercent: 20,
    cpuCoresUsed: 1.6,
    cpuCoresTotal: 8,
    memoryPercent: 40,
    memoryUsedBytes: 6.4 * 1024 ** 3,
    memoryTotalBytes: 16 * 1024 ** 3,
    memRequestPercent: 35,
    memRequestBytes: 5.6 * 1024 ** 3,
    memAllocatableBytes: 16 * 1024 ** 3,
    diskPercent: 30,
    diskUsedBytes: 60 * 1024 ** 3,
    diskTotalBytes: 200 * 1024 ** 3,
    load1: 0.8,
    podsCount: 15,
    podsAllocatable: 110,
    netRxBytesPerSec: 1024,
    netTxBytesPerSec: 2048,
    ...overrides,
  };
}

describe('multi-node telemetry mapping, bottleneck aggregation & AI context', () => {
  it('handles 2-node skewed disk (92% vs 10%) via SRE bottleneck max without average masking', () => {
    const GiB = 1024 ** 3;
    const nodes = assembleNodeTelemetry({
      nodeInfo: [
        { metric: { node: 'node-1', internal_ip: '10.0.0.1', kubelet_version: 'v1.37.2+k3s1' }, value: [0, '1'] },
        { metric: { node: 'node-2', internal_ip: '10.0.0.2', kubelet_version: 'v1.37.2+k3s1' }, value: [0, '1'] },
      ],
      nodeRoles: [
        { metric: { node: 'node-1', role: 'control-plane' }, value: [0, '1'] },
        { metric: { node: 'node-2', role: 'worker' }, value: [0, '1'] },
      ],
      nodeConditions: [
        { metric: { node: 'node-1', condition: 'Ready' }, value: [0, '1'] },
        { metric: { node: 'node-1', condition: 'DiskPressure' }, value: [0, '1'] },
        { metric: { node: 'node-2', condition: 'Ready' }, value: [0, '1'] },
        { metric: { node: 'node-2', condition: 'DiskPressure' }, value: [0, '0'] },
      ],
      nodeAllocatable: [
        { metric: { node: 'node-1', resource: 'memory' }, value: [0, String(16 * GiB)] },
        { metric: { node: 'node-1', resource: 'pods' }, value: [0, '110'] },
        { metric: { node: 'node-2', resource: 'memory' }, value: [0, String(16 * GiB)] },
        { metric: { node: 'node-2', resource: 'pods' }, value: [0, '110'] },
      ],
      nodeCpuPercent: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, '42'] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, '12'] },
      ],
      nodeCpuCoresTotal: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, '8'] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, '8'] },
      ],
      nodeMemTotal: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, String(16 * GiB)] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, String(16 * GiB)] },
      ],
      nodeMemAvailable: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, String(4 * GiB)] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, String(12 * GiB)] },
      ],
      nodeDiskSize: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, String(100 * GiB)] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, String(100 * GiB)] },
      ],
      nodeDiskAvail: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, String(8 * GiB)] },  // 92% used!
        { metric: { instance: '10.0.0.2:9100' }, value: [0, String(90 * GiB)] }, // 10% used!
      ],
      nodeLoad1: [
        { metric: { instance: '10.0.0.1:9100' }, value: [0, '2.4'] },
        { metric: { instance: '10.0.0.2:9100' }, value: [0, '0.3'] },
      ],
      nodeNetRx: [],
      nodeNetTx: [],
      nodePodCounts: [
        { metric: { node: 'node-1' }, value: [0, '28'] },
        { metric: { node: 'node-2' }, value: [0, '9'] },
      ],
      nodeMemRequests: [
        { metric: { node: 'node-1' }, value: [0, String(14.4 * GiB)] }, // 90%
        { metric: { node: 'node-2' }, value: [0, String(3.2 * GiB)] },  // 20%
      ],
    });

    assert.equal(nodes.length, 2);
    // Sorting puts node-1 (DiskPressure + 92% disk) first
    assert.equal(nodes[0].nodeName, 'node-1');
    assert.equal(nodes[0].instance, '10.0.0.1:9100');
    assert.deepEqual(nodes[0].pressures, ['DiskPressure']);
    assert.equal(Math.round(nodes[0].diskPercent!), 92);
    assert.equal(Math.round(nodes[1].diskPercent!), 10);

    // ALL-nodes mode: primary value MUST be 92% (crit red!), NOT 51% average
    const diskBottleneck = computeBottleneckMetric(nodes, 'ALL', (n) => n.diskPercent, '%');
    assert.equal(Math.round(diskBottleneck.primaryValue!), 92);
    assert.equal(Math.round(diskBottleneck.clusterAvg!), 51);
    assert.equal(diskBottleneck.bottleneckNodeName, 'node-1');
    assert.equal(diskBottleneck.isMultiNodeAggregate, true);
    assert.equal(diskBottleneck.subtitle, '最高 node-1 · 集群均值 51.0%');
    assert.equal(evaluateThreshold(diskBottleneck.primaryValue, { warn: 75, crit: 88 }), 'crit');

    // Single-node drill-down: node-2 shows exact 10% without multi-node subtitle
    const node2Disk = computeBottleneckMetric(nodes, 'node-2', (n) => n.diskPercent, '%');
    assert.equal(Math.round(node2Disk.primaryValue!), 10);
    assert.equal(node2Disk.isMultiNodeAggregate, false);
    assert.equal(node2Disk.subtitle, null);
  });

  it('keeps 1-node clusters concise without redundant multi-node bottleneck subtitle', () => {
    const single = [makeNode({ nodeName: 'solo-node', internalIP: '10.0.0.10', diskPercent: 20.5 })];
    const summary = computeBottleneckMetric(single, 'ALL', (n) => n.diskPercent, '%');
    assert.equal(summary.primaryValue, 20.5);
    assert.equal(summary.isMultiNodeAggregate, false);
    assert.equal(summary.subtitle, null);
  });

  it('handles 10-node cluster sorting, $node/$instance PromQL mapping, and AI prompt context', () => {
    const tenNodes: NodeTelemetryItem[] = Array.from({ length: 10 }, (_, idx) => {
      const n = idx + 1;
      const ip = `10.0.1.${n}`;
      return makeNode({
        nodeName: `worker-${String(n).padStart(2, '0')}`,
        internalIP: ip,
        instance: `${ip}:9100`,
        ready: n !== 7, // worker-07 is NotReady
        pressures: n === 4 ? ['MemoryPressure'] : [],
        cpuPercent: n === 9 ? 86 : 15 + n * 3,
        memoryPercent: n === 4 ? 91 : 30 + n * 2,
        diskPercent: 20 + n * 4,
      });
    });

    const sorted = sortNodesByHealthAndPressure(tenNodes);
    // 1) NotReady first, 2) Active pressure second, 3) Highest pressure third
    assert.equal(sorted[0].nodeName, 'worker-07');
    assert.equal(sorted[1].nodeName, 'worker-04');
    assert.equal(sorted[2].nodeName, 'worker-09');

    // Verify nodeName <-> instance(IP:9100) PromQL mapping
    const targetNode = tenNodes[3]; // worker-04 / 10.0.1.4:9100
    assert.equal(buildNodeInstanceMatcher(targetNode), 'instance="10.0.1.4:9100"');

    const nodeExporterTpl =
      'max((1 - sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",instance=~"$instance"}) / sum by (instance) (node_filesystem_size_bytes{mountpoint="/",instance=~"$instance"})) * 100)';
    assert.equal(
      resolvePromQueryTemplate(nodeExporterTpl, 'ALL', 60, 'cluster', targetNode),
      'max((1 - sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",instance="10.0.1.4:9100"}) / sum by (instance) (node_filesystem_size_bytes{mountpoint="/",instance="10.0.1.4:9100"})) * 100)',
    );
    // Fallback to internalIP regex must double-escape backslashes for PromQL "..." string literals (\\.)
    const fallbackNode = { nodeName: 'worker-04', internalIP: '10.0.1.4', instance: '' };
    assert.equal(
      buildNodeInstanceMatcher(fallbackNode),
      'instance=~"^10\\\\.0\\\\.1\\\\.4(:.*)?$"',
    );
    assert.equal(
      resolvePromQueryTemplate(nodeExporterTpl, 'ALL', 60, 'cluster', fallbackNode),
      'max((1 - sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",instance=~"^10\\\\.0\\\\.1\\\\.4(:.*)?$"}) / sum by (instance) (node_filesystem_size_bytes{mountpoint="/",instance=~"^10\\\\.0\\\\.1\\\\.4(:.*)?$"})) * 100)',
    );
    assert.equal(
      resolvePromQueryTemplate(nodeExporterTpl, 'ALL', 60, 'cluster', null),
      'max((1 - sum by (instance) (node_filesystem_avail_bytes{mountpoint="/",instance=~".*"}) / sum by (instance) (node_filesystem_size_bytes{mountpoint="/",instance=~".*"})) * 100)',
    );

    const kubeNodeTpl = 'sum(kube_pod_info{namespace=~"$namespace",node="$node"})';
    assert.equal(
      resolvePromQueryTemplate(kubeNodeTpl, 'biz-test', 60, 'namespace', targetNode),
      'sum(kube_pod_info{namespace=~"biz-test",node="worker-04"})',
    );
    assert.equal(
      resolvePromQueryTemplate(kubeNodeTpl, 'ALL', 60, 'namespace', null),
      'sum(kube_pod_info{namespace=~".*",node=~".*"})',
    );

    // Free user PromQL without $node/$instance MUST stay untouched verbatim
    const freePromql = 'sum(rate(http_requests_total{job="gateway"}[5m]))';
    assert.equal(resolvePromQueryTemplate(freePromql, 'biz-test', 60, 'namespace', targetNode), freePromql);

    // AI Prompt in ALL-nodes mode carries multi-node comparison & top bottleneck node
    const allNodesPrompt = buildWidgetAiPrompt({
      title: '节点水位对比',
      currentValueText: '共 10 台节点',
      timeWindow: 60,
      namespace: 'ALL',
      scope: 'cluster',
      nodes: tenNodes,
      selectedNodeName: 'ALL',
    });
    assert.ok(allNodesPrompt.includes('共 10 台'));
    assert.ok(allNodesPrompt.includes('worker-07'));
    assert.ok(allNodesPrompt.includes('worker-04'));
    assert.ok(allNodesPrompt.includes('Top 5'));

    // AI Prompt in Single-node mode locks onto exact nodeName + IP to avoid cluster-wide scan
    const singleNodePrompt = buildWidgetAiPrompt({
      title: '节点根分区磁盘使用率',
      currentValueText: '91.0%',
      timeWindow: 60,
      namespace: 'ALL',
      scope: 'cluster',
      nodes: tenNodes,
      selectedNodeName: 'worker-04',
    });
    assert.ok(singleNodePrompt.includes('锁定目标节点：worker-04 (10.0.1.4)'));
    assert.ok(singleNodePrompt.includes('避免全集群泛查浪费 Token'));
  });
});
