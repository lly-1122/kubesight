import type { NodeTelemetryItem } from '../types/kagent.ts';

export interface PromVectorSample {
  metric: Record<string, string>;
  value: [number, string];
}

export interface BottleneckSummary {
  primaryValue: number | null;
  clusterAvg: number | null;
  bottleneckNodeName: string | null;
  bottleneckIP: string | null;
  isMultiNodeAggregate: boolean;
  subtitle: string | null;
}

export function extractInstanceHost(instance?: string): string {
  if (!instance) return '';
  const trimmed = instance.trim();
  // IPv6 bracket form: [::1]:9100
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const idx = trimmed.lastIndexOf(':');
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}

function escapePromExact(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function escapePromRegex(raw: string): string {
  // 1) Escape RE2 metacharacters; 2) Double-escape backslashes & quotes for PromQL "..." string literals
  const re2 = raw.replace(/[\\.+*?^$()|[\]{}]/g, '\\$&');
  return re2.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Builds a PromQL matcher expression for `node_exporter` metrics (`node_*`)
 * targeting a specific Kubernetes node via its mapped `instance` (e.g. `10.0.0.10:9100`)
 * or fallback `internalIP` regex.
 */
export function buildNodeInstanceMatcher(node: Pick<NodeTelemetryItem, 'nodeName' | 'internalIP' | 'instance'>): string {
  if (node.instance) {
    return `instance="${escapePromExact(node.instance)}"`;
  }
  if (node.internalIP) {
    return `instance=~"^${escapePromRegex(node.internalIP)}(:.*)?$"`;
  }
  return `instance=~"^${escapePromRegex(node.nodeName)}(:.*)?$"`;
}

/**
 * Matches a node_exporter metric sample (which usually carries `instance="IP:9100"`
 * and may or may not carry `node`) back to a Kubernetes `nodeName`.
 */
export function matchExporterSampleToNodeName(
  metric: Record<string, string>,
  nodesByName: Map<string, NodeTelemetryItem>,
  ipToNodeName: Map<string, string>,
): string | null {
  if (metric.node && nodesByName.has(metric.node)) {
    return metric.node;
  }
  const inst = metric.instance || '';
  if (inst) {
    const host = extractInstanceHost(inst);
    const byIp = ipToNodeName.get(host);
    if (byIp) return byIp;
    if (nodesByName.has(host)) return host;
    if (nodesByName.has(inst)) return inst;
  }
  // Single-node cluster fallback when node_exporter scrapes a loopback/proxy IP
  if (nodesByName.size === 1) {
    return Array.from(nodesByName.keys())[0];
  }
  return null;
}

export interface NodeRawVectors {
  nodeInfo: PromVectorSample[];
  nodeRoles: PromVectorSample[];
  nodeConditions: PromVectorSample[];
  nodeAllocatable: PromVectorSample[];
  nodeCpuPercent: PromVectorSample[];
  nodeCpuCoresTotal: PromVectorSample[];
  nodeMemTotal: PromVectorSample[];
  nodeMemAvailable: PromVectorSample[];
  nodeDiskSize: PromVectorSample[];
  nodeDiskAvail: PromVectorSample[];
  nodeLoad1: PromVectorSample[];
  nodeNetRx: PromVectorSample[];
  nodeNetTx: PromVectorSample[];
  nodePodCounts: PromVectorSample[];
  nodeMemRequests: PromVectorSample[];
}

function toFiniteNumber(sample?: PromVectorSample): number | null {
  const n = Number(sample?.value?.[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Joins kube-state-metrics (`node` label + `internal_ip`) with node_exporter
 * (`instance="IP:9100"`) into a unified per-node telemetry array.
 */
export function assembleNodeTelemetry(raw: NodeRawVectors): NodeTelemetryItem[] {
  const nodesByName = new Map<string, NodeTelemetryItem>();
  const ipToNodeName = new Map<string, string>();

  for (const s of raw.nodeInfo) {
    const nodeName = s.metric.node;
    if (!nodeName) continue;
    const internalIP = s.metric.internal_ip || '';
    if (internalIP) ipToNodeName.set(internalIP, nodeName);
    if (!nodesByName.has(nodeName)) {
      nodesByName.set(nodeName, {
        nodeName,
        internalIP,
        instance: '',
        roles: [],
        kubeletVersion: s.metric.kubelet_version || '',
        ready: true,
        pressures: [],
        cpuPercent: null,
        cpuCoresUsed: null,
        cpuCoresTotal: null,
        memoryPercent: null,
        memoryUsedBytes: null,
        memoryTotalBytes: null,
        memRequestPercent: null,
        memRequestBytes: null,
        memAllocatableBytes: null,
        diskPercent: null,
        diskUsedBytes: null,
        diskTotalBytes: null,
        load1: null,
        podsCount: 0,
        podsAllocatable: null,
        netRxBytesPerSec: null,
        netTxBytesPerSec: null,
      });
    }
  }

  // Roles
  for (const s of raw.nodeRoles) {
    const node = nodesByName.get(s.metric.node || '');
    const role = s.metric.role;
    if (node && role && !node.roles.includes(role)) {
      node.roles.push(role);
    }
  }
  for (const node of nodesByName.values()) {
    if (node.roles.length === 0) node.roles.push('worker');
  }

  // Conditions (Ready + DiskPressure / MemoryPressure / PIDPressure)
  const pressureConditions = new Set(['DiskPressure', 'MemoryPressure', 'PIDPressure']);
  for (const s of raw.nodeConditions) {
    const node = nodesByName.get(s.metric.node || '');
    const cond = s.metric.condition;
    const val = toFiniteNumber(s);
    if (!node || !cond || val === null) continue;
    if (cond === 'Ready') {
      node.ready = val >= 0.5;
    } else if (pressureConditions.has(cond) && val >= 0.5) {
      if (!node.pressures.includes(cond)) node.pressures.push(cond);
    }
  }

  // Allocatable (memory, pods, cpu fallback)
  for (const s of raw.nodeAllocatable) {
    const node = nodesByName.get(s.metric.node || '');
    const res = s.metric.resource;
    const val = toFiniteNumber(s);
    if (!node || !res || val === null) continue;
    if (res === 'memory') node.memAllocatableBytes = val;
    else if (res === 'pods') node.podsAllocatable = Math.round(val);
    else if (res === 'cpu' && node.cpuCoresTotal === null) node.cpuCoresTotal = val;
  }

  // Pod counts per node
  for (const s of raw.nodePodCounts) {
    const node = nodesByName.get(s.metric.node || '');
    const val = toFiniteNumber(s);
    if (node && val !== null) node.podsCount = Math.round(val);
  }

  // Memory requests per node
  for (const s of raw.nodeMemRequests) {
    const node = nodesByName.get(s.metric.node || '');
    const val = toFiniteNumber(s);
    if (node && val !== null) node.memRequestBytes = val;
  }

  // Helper to bind node_exporter samples by instance -> nodeName
  const bindExporter = (
    samples: PromVectorSample[],
    apply: (node: NodeTelemetryItem, val: number) => void,
  ) => {
    for (const s of samples) {
      const val = toFiniteNumber(s);
      if (val === null) continue;
      const nodeName = matchExporterSampleToNodeName(s.metric, nodesByName, ipToNodeName);
      if (!nodeName) continue;
      const node = nodesByName.get(nodeName);
      if (!node) continue;
      if (!node.instance && s.metric.instance) {
        node.instance = s.metric.instance;
      }
      apply(node, val);
    }
  };

  bindExporter(raw.nodeCpuPercent, (n, v) => {
    n.cpuPercent = Math.min(100, Math.max(0, v));
  });
  bindExporter(raw.nodeCpuCoresTotal, (n, v) => {
    n.cpuCoresTotal = v;
  });
  bindExporter(raw.nodeMemTotal, (n, v) => {
    n.memoryTotalBytes = v;
  });
  bindExporter(raw.nodeMemAvailable, (n, v) => {
    if (n.memoryTotalBytes !== null && n.memoryTotalBytes > 0) {
      const used = Math.max(0, n.memoryTotalBytes - v);
      n.memoryUsedBytes = used;
      n.memoryPercent = Math.min(100, Math.max(0, (used / n.memoryTotalBytes) * 100));
    }
  });
  bindExporter(raw.nodeDiskSize, (n, v) => {
    n.diskTotalBytes = v;
  });
  bindExporter(raw.nodeDiskAvail, (n, v) => {
    if (n.diskTotalBytes !== null && n.diskTotalBytes > 0) {
      const used = Math.max(0, n.diskTotalBytes - v);
      n.diskUsedBytes = used;
      n.diskPercent = Math.min(100, Math.max(0, (used / n.diskTotalBytes) * 100));
    }
  });
  bindExporter(raw.nodeLoad1, (n, v) => {
    n.load1 = v;
  });
  bindExporter(raw.nodeNetRx, (n, v) => {
    n.netRxBytesPerSec = v;
  });
  bindExporter(raw.nodeNetTx, (n, v) => {
    n.netTxBytesPerSec = v;
  });

  // Final derived metrics (CPU cores used, Memory Request ratio)
  for (const node of nodesByName.values()) {
    if (node.cpuPercent !== null && node.cpuCoresTotal !== null) {
      node.cpuCoresUsed = Math.max(0, (node.cpuPercent / 100) * node.cpuCoresTotal);
    }
    if (node.memAllocatableBytes !== null && node.memAllocatableBytes > 0) {
      const req = node.memRequestBytes ?? 0;
      node.memRequestPercent = Math.max(0, (req / node.memAllocatableBytes) * 100);
    }
    if (!node.instance && node.internalIP) {
      node.instance = `${node.internalIP}:9100`;
    }
  }

  return sortNodesByHealthAndPressure(Array.from(nodesByName.values()));
}

export function getNodeMaxPressureScore(node: NodeTelemetryItem): number {
  return Math.max(
    node.cpuPercent ?? 0,
    node.memoryPercent ?? 0,
    node.diskPercent ?? 0,
    node.memRequestPercent ?? 0,
  );
}

/**
 * Sorts nodes with SRE triage priority:
 * 1) NotReady nodes first
 * 2) Nodes with active Pressure conditions (DiskPressure / MemoryPressure / PIDPressure)
 * 3) Highest resource utilization pressure descending
 */
export function sortNodesByHealthAndPressure(nodes: NodeTelemetryItem[]): NodeTelemetryItem[] {
  return [...nodes].sort((a, b) => {
    if (a.ready !== b.ready) return a.ready ? 1 : -1;
    if (a.pressures.length !== b.pressures.length) {
      return b.pressures.length - a.pressures.length;
    }
    const scoreDiff = getNodeMaxPressureScore(b) - getNodeMaxPressureScore(a);
    if (Math.abs(scoreDiff) > 0.05) return scoreDiff;
    return a.nodeName.localeCompare(b.nodeName);
  });
}

/**
 * SRE Bottleneck (木桶原则) metric aggregator:
 * - Multi-node ALL view (>= 2 nodes): primary value is `max` across nodes so a
 *   saturated node (e.g. 92% disk) is NEVER masked by an idle node (10% disk -> 51% avg).
 *   Provides subtitle `最高 <nodeName> · 集群均值 XX.X%`.
 * - Single-node cluster OR single-node filter: displays exact value with `subtitle = null`
 *   so 1-node views stay clean and concise without redundant text.
 */
export function computeBottleneckMetric(
  nodes: NodeTelemetryItem[],
  selectedNodeName: string,
  extractor: (node: NodeTelemetryItem) => number | null,
  unitSuffix = '%',
): BottleneckSummary {
  const targetNodes =
    selectedNodeName && selectedNodeName !== 'ALL'
      ? nodes.filter((n) => n.nodeName === selectedNodeName)
      : nodes;

  const valid: Array<{ node: NodeTelemetryItem; val: number }> = [];
  for (const n of targetNodes) {
    const v = extractor(n);
    if (v !== null && Number.isFinite(v)) {
      valid.push({ node: n, val: v });
    }
  }

  if (valid.length === 0) {
    return {
      primaryValue: null,
      clusterAvg: null,
      bottleneckNodeName: null,
      bottleneckIP: null,
      isMultiNodeAggregate: false,
      subtitle: null,
    };
  }

  let peak = valid[0];
  let sum = 0;
  for (const item of valid) {
    sum += item.val;
    if (item.val > peak.val) peak = item;
  }
  const avg = sum / valid.length;
  const isMultiNodeAggregate =
    (!selectedNodeName || selectedNodeName === 'ALL') && valid.length >= 2;

  return {
    primaryValue: isMultiNodeAggregate ? peak.val : valid[0].val,
    clusterAvg: avg,
    bottleneckNodeName: peak.node.nodeName,
    bottleneckIP: peak.node.internalIP || null,
    isMultiNodeAggregate,
    subtitle: isMultiNodeAggregate
      ? `最高 ${peak.node.nodeName} · 集群均值 ${avg.toFixed(1)}${unitSuffix}`
      : null,
  };
}

/**
 * Formats multi-node / locked-node context lines for AI Diagnostic Probe prompts.
 */
export function buildNodeScopeAiLines(
  nodes: NodeTelemetryItem[],
  selectedNodeName: string,
): string[] {
  if (selectedNodeName && selectedNodeName !== 'ALL') {
    const target = nodes.find((n) => n.nodeName === selectedNodeName);
    if (!target) return [`- 锁定目标节点：${selectedNodeName}`];
    const parts = [
      target.cpuPercent !== null ? `CPU ${target.cpuPercent.toFixed(1)}%` : null,
      target.memoryPercent !== null ? `内存 ${target.memoryPercent.toFixed(1)}%` : null,
      target.diskPercent !== null ? `磁盘 ${target.diskPercent.toFixed(1)}%` : null,
      target.load1 !== null ? `Load1 ${target.load1.toFixed(2)}` : null,
    ].filter(Boolean);
    return [
      `- 锁定目标节点：${target.nodeName}${target.internalIP ? ` (${target.internalIP})` : ''} [${target.roles.join(',')}] · ${target.ready ? 'Ready' : 'NotReady'}${target.pressures.length > 0 ? ` · 异常压力: ${target.pressures.join(',')}` : ''}`,
      parts.length > 0 ? `- 该节点当前水位：${parts.join(' / ')}（请聚焦此节点排查，避免全集群泛查浪费 Token）` : '',
    ].filter(Boolean);
  }

  if (nodes.length <= 1) {
    const single = nodes[0];
    if (!single) return [];
    return [
      `- 节点视角：全部节点 (${single.nodeName}${single.internalIP ? ` / ${single.internalIP}` : ''})`,
    ];
  }

  const sorted = sortNodesByHealthAndPressure(nodes);
  const top = sorted[0];
  const lines: string[] = [
    `- 节点视角：全部节点（共 ${nodes.length} 台），最高瓶颈节点：${top.nodeName}${top.internalIP ? ` (${top.internalIP})` : ''}（CPU ${top.cpuPercent?.toFixed(1) ?? '--'}% / 内存 ${top.memoryPercent?.toFixed(1) ?? '--'}% / 磁盘 ${top.diskPercent?.toFixed(1) ?? '--'}%${top.pressures.length > 0 ? ` / ${top.pressures.join(',')}` : ''}）`,
    `- 各节点水位对比（按压力降序 Top ${Math.min(5, sorted.length)}）：`,
  ];
  for (const n of sorted.slice(0, 5)) {
    const status = !n.ready
      ? 'NotReady'
      : n.pressures.length > 0
        ? n.pressures.join(',')
        : 'Ready';
    lines.push(
      `  * ${n.nodeName} (${n.internalIP || '-'}, ${status}): CPU ${n.cpuPercent?.toFixed(1) ?? '--'}% | 内存 ${n.memoryPercent?.toFixed(1) ?? '--'}% | 磁盘 ${n.diskPercent?.toFixed(1) ?? '--'}% | Load ${n.load1?.toFixed(2) ?? '--'} | Pods ${n.podsCount}/${n.podsAllocatable ?? '--'}`,
    );
  }
  return lines;
}
