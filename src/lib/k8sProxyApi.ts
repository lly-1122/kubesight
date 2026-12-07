import { DEFAULT_CLUSTER_ID } from './clusterRegistry.ts';
import { formatK8sLogError } from './logTools.ts';

export function getK8sProxyBase(clusterId: string = DEFAULT_CLUSTER_ID): string {
  const safe = encodeURIComponent((clusterId || DEFAULT_CLUSTER_ID).trim() || DEFAULT_CLUSTER_ID);
  return `/headlamp/clusters/${safe}`;
}

/** 合并「组件取消信号」与「单次请求超时信号」，任一触发即中止；避免传入 cancel signal 时丢掉超时保护。 */
function resolveSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') {
    return anyFn([signal, timeout]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  timeout.addEventListener('abort', onAbort, { once: true });
  return ctrl.signal;
}

export interface K8sObjectMeta {
  name: string;
  namespace?: string;
  uid?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  managedFields?: unknown;
}

export interface K8sRawResource {
  apiVersion?: string;
  kind?: string;
  metadata: K8sObjectMeta;
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface K8sPodRow {
  uid: string;
  name: string;
  namespace: string;
  phase: string;
  displayStatus: string;
  isHealthy: boolean;
  isAbnormal: boolean;
  readyCount: number;
  totalContainers: number;
  restarts: number;
  nodeName: string;
  podIP: string;
  images: string[];
  containers: string[];
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sDeploymentRow {
  uid: string;
  name: string;
  namespace: string;
  desired: number;
  ready: number;
  updated: number;
  available: number;
  isHealthy: boolean;
  images: string[];
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sNodeRow {
  uid: string;
  name: string;
  ready: boolean;
  roles: string;
  version: string;
  internalIP: string;
  osImage: string;
  cpuCapacity: string;
  memoryCapacity: string;
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sServiceRow {
  uid: string;
  kind: 'Service' | 'Ingress';
  name: string;
  namespace: string;
  type: string;
  clusterIP: string;
  endpointsInfo: string;
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sEventRow {
  uid: string;
  namespace: string;
  type: 'Normal' | 'Warning' | string;
  reason: string;
  objectRef: string;
  message: string;
  count: number;
  lastTimestamp: string;
  raw: K8sRawResource;
}

export interface K8sNamespaceRow {
  uid: string;
  name: string;
  phase: string;
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sStatefulSetRow {
  uid: string;
  name: string;
  namespace: string;
  desired: number;
  ready: number;
  current: number;
  serviceName: string;
  isHealthy: boolean;
  images: string[];
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sCronJobRow {
  uid: string;
  name: string;
  namespace: string;
  schedule: string;
  suspend: boolean;
  activeCount: number;
  lastScheduleTime: string;
  images: string[];
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sPvcRow {
  uid: string;
  name: string;
  namespace: string;
  phase: string;
  isBound: boolean;
  capacity: string;
  accessModes: string[];
  storageClass: string;
  volumeName: string;
  createdAt: string;
  raw: K8sRawResource;
}

export interface K8sConfigMapRow {
  uid: string;
  name: string;
  namespace: string;
  dataCount: number;
  keys: string[];
  totalBytes: number;
  createdAt: string;
  raw: K8sRawResource;
}

export interface ClusterResourcesSnapshot {
  pods: K8sPodRow[];
  deployments: K8sDeploymentRow[];
  statefulSets: K8sStatefulSetRow[];
  cronJobs: K8sCronJobRow[];
  pvcs: K8sPvcRow[];
  configMaps: K8sConfigMapRow[];
  nodes: K8sNodeRow[];
  services: K8sServiceRow[];
  events: K8sEventRow[];
  namespaces: K8sNamespaceRow[];
  available: boolean;
  fetchedAt: number;
  error?: string;
  /** 本次拉取失败的资源类别（部分失败时非空）——用于区分“接口挂了”与“确实为空” */
  degraded?: string[];
}

export type ClusterResourceTab =
  | 'pods'
  | 'deployments'
  | 'statefulsets'
  | 'cronjobs'
  | 'pvcs'
  | 'configmaps'
  | 'nodes'
  | 'network'
  | 'events'
  | 'namespaces';

export type InspectedResourceKind =
  | 'Pod'
  | 'Deployment'
  | 'StatefulSet'
  | 'CronJob'
  | 'PersistentVolumeClaim'
  | 'ConfigMap'
  | 'Node'
  | 'Service'
  | 'Ingress';

export type PodStatusFilter = 'all' | 'running' | 'succeeded';

export interface ClusterDeepLinkTarget {
  tab: ClusterResourceTab;
  namespace?: string;
  search?: string;
  onlyAbnormal?: boolean;
  podStatus?: PodStatusFilter;
  inspect?: {
    kind: InspectedResourceKind;
    namespace?: string;
    name: string;
  };
}

export interface ResolvedClusterFilters {
  tab: ClusterResourceTab;
  namespaceFilter: string;
  search: string;
  onlyAbnormal: boolean;
  podStatusFilter: PodStatusFilter;
  shouldCloseInspector: boolean;
}

/**
 * Resolves a parsed deep-link target into a complete, deterministic filter state
 * so drilling down from Dashboard / Chat always resets stale search, namespace,
 * abnormal-only, and pod-status filters from previous interactions.
 */
export function resolveDeepLinkFilters(target: ClusterDeepLinkTarget): ResolvedClusterFilters {
  const onlyAbnormal = Boolean(target.onlyAbnormal);
  return {
    tab: target.tab,
    namespaceFilter:
      target.tab === 'nodes' || target.tab === 'namespaces'
        ? 'ALL'
        : target.namespace || 'ALL',
    search: target.search ?? '',
    onlyAbnormal,
    podStatusFilter:
      target.tab === 'pods' && !onlyAbnormal ? (target.podStatus ?? 'all') : 'all',
    shouldCloseInspector: !target.inspect,
  };
}

export function formatK8sAge(iso?: string, nowMs = Date.now()): string {
  if (!iso) return '--';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '--';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function formatK8sMemory(raw?: string): string {
  if (!raw) return '--';
  const ki = raw.match(/^(\d+)Ki$/);
  if (ki) {
    const gib = Number(ki[1]) / (1024 * 1024);
    return `${gib.toFixed(1)} GiB`;
  }
  const mi = raw.match(/^(\d+)Mi$/);
  if (mi) {
    const gib = Number(mi[1]) / 1024;
    return `${gib.toFixed(1)} GiB`;
  }
  return raw;
}

export function stripManagedFields(raw: K8sRawResource): Record<string, unknown> {
  const metaCopy = { ...raw.metadata };
  delete metaCopy.managedFields;
  return {
    ...raw,
    metadata: metaCopy,
  };
}

export function parsePodRow(raw: K8sRawResource): K8sPodRow {
  const spec = (raw.spec || {}) as {
    nodeName?: string;
    containers?: Array<{ name?: string; image?: string }>;
  };
  const status = (raw.status || {}) as {
    phase?: string;
    podIP?: string;
    containerStatuses?: Array<{
      name?: string;
      ready?: boolean;
      restartCount?: number;
      state?: {
        waiting?: { reason?: string };
        terminated?: { reason?: string };
      };
    }>;
  };

  const containersSpec = Array.isArray(spec.containers) ? spec.containers : [];
  const cStatuses = Array.isArray(status.containerStatuses) ? status.containerStatuses : [];
  const totalContainers = containersSpec.length || cStatuses.length || 1;
  const readyCount = cStatuses.filter((c) => c.ready).length;
  const restarts = cStatuses.reduce((sum, c) => sum + (c.restartCount || 0), 0);

  const phase = status.phase || 'Unknown';
  let waitingOrTermReason = '';
  for (const cs of cStatuses) {
    if (cs.state?.waiting?.reason) {
      waitingOrTermReason = cs.state.waiting.reason;
      break;
    }
    if (cs.state?.terminated?.reason && phase !== 'Succeeded') {
      waitingOrTermReason = cs.state.terminated.reason;
      break;
    }
  }

  const displayStatus = waitingOrTermReason || phase;
  const isHealthy =
    (phase === 'Running' && readyCount === totalContainers && !waitingOrTermReason) ||
    phase === 'Succeeded';
  const isAbnormal = !isHealthy;

  return {
    uid: raw.metadata.uid || `${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    phase,
    displayStatus,
    isHealthy,
    isAbnormal,
    readyCount,
    totalContainers,
    restarts,
    nodeName: spec.nodeName || '-',
    podIP: status.podIP || '-',
    images: containersSpec.map((c) => c.image || '').filter(Boolean),
    containers: containersSpec.map((c) => c.name || 'main').filter(Boolean),
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseDeploymentRow(raw: K8sRawResource): K8sDeploymentRow {
  const spec = (raw.spec || {}) as {
    replicas?: number;
    template?: { spec?: { containers?: Array<{ image?: string }> } };
  };
  const status = (raw.status || {}) as {
    readyReplicas?: number;
    updatedReplicas?: number;
    availableReplicas?: number;
    unavailableReplicas?: number;
  };
  const desired = spec.replicas ?? 1;
  const ready = status.readyReplicas ?? 0;
  const updated = status.updatedReplicas ?? 0;
  const available = status.availableReplicas ?? 0;
  const unavailable = status.unavailableReplicas ?? 0;
  const containers = spec.template?.spec?.containers || [];

  return {
    uid: raw.metadata.uid || `${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    desired,
    ready,
    updated,
    available,
    isHealthy: unavailable === 0 && ready >= desired,
    images: containers.map((c) => c.image || '').filter(Boolean),
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseNodeRow(raw: K8sRawResource): K8sNodeRow {
  const status = (raw.status || {}) as {
    conditions?: Array<{ type?: string; status?: string }>;
    addresses?: Array<{ type?: string; address?: string }>;
    nodeInfo?: { kubeletVersion?: string; osImage?: string };
    capacity?: { cpu?: string; memory?: string };
  };
  const labels = raw.metadata.labels || {};
  const roleKeys = Object.keys(labels)
    .filter((k) => k.startsWith('node-role.kubernetes.io/'))
    .map((k) => k.replace('node-role.kubernetes.io/', ''));
  const readyCond = (status.conditions || []).find((c) => c.type === 'Ready');
  const ipAddr = (status.addresses || []).find((a) => a.type === 'InternalIP')?.address || '-';

  return {
    uid: raw.metadata.uid || raw.metadata.name,
    name: raw.metadata.name,
    ready: readyCond?.status === 'True',
    roles: roleKeys.length > 0 ? roleKeys.join(', ') : 'worker',
    version: status.nodeInfo?.kubeletVersion || '-',
    internalIP: ipAddr,
    osImage: status.nodeInfo?.osImage || '-',
    cpuCapacity: status.capacity?.cpu ? `${status.capacity.cpu} vCPU` : '-',
    memoryCapacity: formatK8sMemory(status.capacity?.memory),
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseServiceRow(raw: K8sRawResource): K8sServiceRow {
  const spec = (raw.spec || {}) as {
    type?: string;
    clusterIP?: string;
    ports?: Array<{ port?: number; targetPort?: number | string; protocol?: string; nodePort?: number }>;
  };
  const ports = (spec.ports || [])
    .map((p) =>
      p.nodePort
        ? `${p.port}:${p.nodePort}/${p.protocol || 'TCP'}`
        : `${p.port}/${p.protocol || 'TCP'}`,
    )
    .join(', ');

  return {
    uid: raw.metadata.uid || `svc-${raw.metadata.namespace}/${raw.metadata.name}`,
    kind: 'Service',
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    type: spec.type || 'ClusterIP',
    clusterIP: spec.clusterIP || '-',
    endpointsInfo: ports || '-',
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseIngressRow(raw: K8sRawResource): K8sServiceRow {
  const spec = (raw.spec || {}) as {
    ingressClassName?: string;
    rules?: Array<{
      host?: string;
      http?: { paths?: Array<{ path?: string; backend?: { service?: { name?: string } } }> };
    }>;
  };
  const rulesSummary = (spec.rules || [])
    .flatMap((r) =>
      (r.http?.paths || []).map(
        (p) => `${r.host || '*'}${p.path || '/'} → ${p.backend?.service?.name || '?'}`,
      ),
    )
    .join(' · ');

  return {
    uid: raw.metadata.uid || `ing-${raw.metadata.namespace}/${raw.metadata.name}`,
    kind: 'Ingress',
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    type: spec.ingressClassName || 'Ingress',
    clusterIP: '-',
    endpointsInfo: rulesSummary || '/',
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseEventRow(raw: K8sRawResource): K8sEventRow {
  const involved = (raw.involvedObject || {}) as { kind?: string; name?: string };
  const lastTs =
    (typeof raw.lastTimestamp === 'string' && raw.lastTimestamp) ||
    (typeof raw.eventTime === 'string' && raw.eventTime) ||
    raw.metadata.creationTimestamp ||
    '';

  return {
    uid: raw.metadata.uid || `${raw.metadata.namespace}/${raw.metadata.name}`,
    namespace: raw.metadata.namespace || 'default',
    type: typeof raw.type === 'string' ? raw.type : 'Normal',
    reason: typeof raw.reason === 'string' ? raw.reason : 'Event',
    objectRef: involved.kind && involved.name ? `${involved.kind}/${involved.name}` : '-',
    message: typeof raw.message === 'string' ? raw.message : '',
    count: typeof raw.count === 'number' ? raw.count : 1,
    lastTimestamp: lastTs,
    raw,
  };
}

export function parseStatefulSetRow(raw: K8sRawResource): K8sStatefulSetRow {
  const spec = (raw.spec || {}) as {
    replicas?: number;
    serviceName?: string;
    template?: { spec?: { containers?: Array<{ image?: string }> } };
  };
  const status = (raw.status || {}) as {
    readyReplicas?: number;
    currentReplicas?: number;
  };
  const desired = spec.replicas ?? 1;
  const ready = status.readyReplicas ?? 0;
  const current = status.currentReplicas ?? 0;
  const containers = spec.template?.spec?.containers || [];

  return {
    uid: raw.metadata.uid || `sts-${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    desired,
    ready,
    current,
    serviceName: spec.serviceName || '-',
    isHealthy: ready >= desired,
    images: containers.map((c) => c.image || '').filter(Boolean),
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseCronJobRow(raw: K8sRawResource): K8sCronJobRow {
  const spec = (raw.spec || {}) as {
    schedule?: string;
    suspend?: boolean;
    jobTemplate?: {
      spec?: { template?: { spec?: { containers?: Array<{ image?: string }> } } };
    };
  };
  const status = (raw.status || {}) as {
    active?: unknown[];
    lastScheduleTime?: string;
  };
  const containers = spec.jobTemplate?.spec?.template?.spec?.containers || [];

  return {
    uid: raw.metadata.uid || `cj-${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    schedule: spec.schedule || '-',
    suspend: Boolean(spec.suspend),
    activeCount: Array.isArray(status.active) ? status.active.length : 0,
    lastScheduleTime: status.lastScheduleTime || '',
    images: containers.map((c) => c.image || '').filter(Boolean),
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parsePvcRow(raw: K8sRawResource): K8sPvcRow {
  const spec = (raw.spec || {}) as {
    storageClassName?: string;
    volumeName?: string;
    accessModes?: string[];
    resources?: { requests?: { storage?: string } };
  };
  const status = (raw.status || {}) as {
    phase?: string;
    capacity?: { storage?: string };
    accessModes?: string[];
  };
  const phase = status.phase || 'Pending';
  const capacity = status.capacity?.storage || spec.resources?.requests?.storage || '-';
  const accessModes =
    (Array.isArray(status.accessModes) && status.accessModes.length > 0
      ? status.accessModes
      : spec.accessModes) || [];

  return {
    uid: raw.metadata.uid || `pvc-${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    phase,
    isBound: phase === 'Bound',
    capacity,
    accessModes,
    storageClass: spec.storageClassName || '-',
    volumeName: spec.volumeName || '-',
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

export function parseConfigMapRow(raw: K8sRawResource): K8sConfigMapRow {
  const data = (raw.data && typeof raw.data === 'object' ? raw.data : {}) as Record<string, string>;
  const binaryData = (
    raw.binaryData && typeof raw.binaryData === 'object' ? raw.binaryData : {}
  ) as Record<string, string>;
  const keys = [...Object.keys(data), ...Object.keys(binaryData)];
  let totalBytes = 0;
  for (const v of Object.values(data)) {
    if (typeof v === 'string') totalBytes += v.length;
  }
  for (const v of Object.values(binaryData)) {
    if (typeof v === 'string') totalBytes += Math.floor((v.length * 3) / 4);
  }

  return {
    uid: raw.metadata.uid || `cm-${raw.metadata.namespace}/${raw.metadata.name}`,
    name: raw.metadata.name,
    namespace: raw.metadata.namespace || 'default',
    dataCount: keys.length,
    keys,
    totalBytes,
    createdAt: raw.metadata.creationTimestamp || '',
    raw,
  };
}

/**
 * Parses legacy Headlamp-style deep link paths (e.g. "/c/main/pods/biz-test/demo-biz-xxx",
 * "/c/main/pods?namespaces=kagent", "/c/main/deployments/biz-test/demo-biz", "/c/main/nodes")
 * into native KubeSight ClusterResourcesPage state.
 */
export function parseClusterDeepLink(path?: string): ClusterDeepLinkTarget {
  if (!path) return { tab: 'pods' };
  const [rawPath, rawSearch = ''] = path.split('?');
  const cleaned = rawPath
    .replace(/^\/headlamp\/?/, '/')
    .replace(/^\/c\/[^/]+\/?/, '')
    .replace(/^\/+|\/+$/g, '');

  const segs = cleaned
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  let nsQuery: string | undefined;
  let searchQuery: string | undefined;
  let onlyAbnormal: boolean | undefined;
  let podStatus: PodStatusFilter | undefined;
  if (rawSearch) {
    try {
      const p = new URLSearchParams(rawSearch);
      nsQuery = p.get('namespaces') || undefined;
      const qVal = p.get('q');
      if (qVal) searchQuery = qVal;
      const abnormalVal = p.get('abnormal');
      if (abnormalVal === '1' || abnormalVal === 'true') {
        onlyAbnormal = true;
      }
      const statusVal = (p.get('status') || '').toLowerCase();
      if (statusVal === 'running' || statusVal === 'succeeded') {
        podStatus = statusVal;
      } else if (statusVal === 'abnormal') {
        onlyAbnormal = true;
      }
    } catch {
      // ignore invalid query
    }
  }

  const withQueryFilters = (base: ClusterDeepLinkTarget): ClusterDeepLinkTarget => {
    const out: ClusterDeepLinkTarget = { ...base };
    if (searchQuery !== undefined) out.search = searchQuery;
    if (onlyAbnormal) out.onlyAbnormal = true;
    if (podStatus && out.tab === 'pods' && !onlyAbnormal) out.podStatus = podStatus;
    return out;
  };

  const head = (segs[0] || '').toLowerCase();
  if (head === 'deployments' || head === 'workloads') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'deployments',
        namespace: segs[1],
        inspect: { kind: 'Deployment', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'deployments', namespace: nsQuery });
  }
  if (head === 'statefulsets') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'statefulsets',
        namespace: segs[1],
        inspect: { kind: 'StatefulSet', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'statefulsets', namespace: nsQuery });
  }
  if (head === 'cronjobs') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'cronjobs',
        namespace: segs[1],
        inspect: { kind: 'CronJob', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'cronjobs', namespace: nsQuery });
  }
  if (head === 'persistentvolumeclaims' || head === 'pvcs') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'pvcs',
        namespace: segs[1],
        inspect: { kind: 'PersistentVolumeClaim', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'pvcs', namespace: nsQuery });
  }
  if (head === 'configmaps') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'configmaps',
        namespace: segs[1],
        inspect: { kind: 'ConfigMap', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'configmaps', namespace: nsQuery });
  }
  if (head === 'pods') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'pods',
        namespace: segs[1],
        inspect: { kind: 'Pod', namespace: segs[1], name: segs[2] },
      });
    }
    return withQueryFilters({ tab: 'pods', namespace: nsQuery });
  }
  if (head === 'nodes') {
    if (segs.length >= 2) {
      return withQueryFilters({ tab: 'nodes', inspect: { kind: 'Node', name: segs[1] } });
    }
    return withQueryFilters({ tab: 'nodes' });
  }
  if (head === 'services' || head === 'ingresses') {
    if (segs.length >= 3) {
      return withQueryFilters({
        tab: 'network',
        namespace: segs[1],
        inspect: {
          kind: head === 'ingresses' ? 'Ingress' : 'Service',
          namespace: segs[1],
          name: segs[2],
        },
      });
    }
    return withQueryFilters({ tab: 'network', namespace: nsQuery });
  }
  if (head === 'events') {
    return withQueryFilters({ tab: 'events', namespace: nsQuery });
  }
  if (head === 'namespaces') {
    if (segs.length >= 2) {
      return withQueryFilters({ tab: 'pods', namespace: segs[1] });
    }
    return withQueryFilters({ tab: 'namespaces' });
  }
  return withQueryFilters({ tab: 'pods', namespace: nsQuery });
}

async function fetchK8sList(
  apiPath: string,
  signal?: AbortSignal,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<K8sRawResource[]> {
  const res = await fetch(`${getK8sProxyBase(clusterId)}${apiPath}`, {
    cache: 'no-store',
    signal: resolveSignal(signal, 10_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as { items?: K8sRawResource[] };
  // 清理 managedFields（体积大、UI 从不依赖）；ConfigMap 的 data 必须保留——详情抽屉 / YAML 视图会读取 raw.data
  return Array.isArray(json.items)
    ? json.items.map((it) => stripManagedFields(it) as K8sRawResource)
    : [];
}

export async function fetchClusterResources(
  signal?: AbortSignal,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<ClusterResourcesSnapshot> {
  const [
    podsRes,
    deploysRes,
    stsRes,
    cjRes,
    pvcRes,
    cmRes,
    nodesRes,
    svcsRes,
    ingsRes,
    eventsRes,
    nsRes,
  ] = await Promise.allSettled([
    fetchK8sList('/api/v1/pods', signal, clusterId),
    fetchK8sList('/apis/apps/v1/deployments', signal, clusterId),
    fetchK8sList('/apis/apps/v1/statefulsets', signal, clusterId),
    fetchK8sList('/apis/batch/v1/cronjobs', signal, clusterId),
    fetchK8sList('/api/v1/persistentvolumeclaims', signal, clusterId),
    fetchK8sList('/api/v1/configmaps', signal, clusterId),
    fetchK8sList('/api/v1/nodes', signal, clusterId),
    fetchK8sList('/api/v1/services', signal, clusterId),
    fetchK8sList('/apis/networking.k8s.io/v1/ingresses', signal, clusterId),
    fetchK8sList('/api/v1/events', signal, clusterId),
    fetchK8sList('/api/v1/namespaces', signal, clusterId),
  ]);

  const settledGroups: Array<[string, PromiseSettledResult<K8sRawResource[]>]> = [
    ['pods', podsRes],
    ['deployments', deploysRes],
    ['statefulsets', stsRes],
    ['cronjobs', cjRes],
    ['persistentvolumeclaims', pvcRes],
    ['configmaps', cmRes],
    ['nodes', nodesRes],
    ['services', svcsRes],
    ['ingresses', ingsRes],
    ['events', eventsRes],
    ['namespaces', nsRes],
  ];
  const degraded = settledGroups
    .filter(([, r]) => r.status === 'rejected')
    .map(([name]) => name);

  const anyOk = [podsRes, deploysRes, nodesRes, nsRes].some((r) => r.status === 'fulfilled');
  if (!anyOk) {
    return {
      pods: [],
      deployments: [],
      statefulSets: [],
      cronJobs: [],
      pvcs: [],
      configMaps: [],
      nodes: [],
      services: [],
      events: [],
      namespaces: [],
      available: false,
      fetchedAt: Date.now(),
      error: `无法连接集群资源网关 (${getK8sProxyBase(clusterId)})，请确认集群在线且 headlamp 服务处于 Running 状态。`,
      degraded,
    };
  }

  const pods = (podsRes.status === 'fulfilled' ? podsRes.value : [])
    .map(parsePodRow)
    .sort((a, b) => {
      if (a.isAbnormal !== b.isAbnormal) return a.isAbnormal ? -1 : 1;
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const deployments = (deploysRes.status === 'fulfilled' ? deploysRes.value : [])
    .map(parseDeploymentRow)
    .sort((a, b) => {
      if (a.isHealthy !== b.isHealthy) return a.isHealthy ? 1 : -1;
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const statefulSets = (stsRes.status === 'fulfilled' ? stsRes.value : [])
    .map(parseStatefulSetRow)
    .sort((a, b) => {
      if (a.isHealthy !== b.isHealthy) return a.isHealthy ? 1 : -1;
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const cronJobs = (cjRes.status === 'fulfilled' ? cjRes.value : [])
    .map(parseCronJobRow)
    .sort((a, b) => {
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const pvcs = (pvcRes.status === 'fulfilled' ? pvcRes.value : [])
    .map(parsePvcRow)
    .sort((a, b) => {
      if (a.isBound !== b.isBound) return a.isBound ? 1 : -1;
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const configMaps = (cmRes.status === 'fulfilled' ? cmRes.value : [])
    .map(parseConfigMapRow)
    .sort((a, b) => {
      if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
      return a.name.localeCompare(b.name);
    });

  const nodes = (nodesRes.status === 'fulfilled' ? nodesRes.value : []).map(parseNodeRow);

  const services: K8sServiceRow[] = [
    ...(ingsRes.status === 'fulfilled' ? ingsRes.value : []).map(parseIngressRow),
    ...(svcsRes.status === 'fulfilled' ? svcsRes.value : []).map(parseServiceRow),
  ].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'Ingress' ? -1 : 1;
    if (a.namespace !== b.namespace) return a.namespace.localeCompare(b.namespace);
    return a.name.localeCompare(b.name);
  });

  const events = (eventsRes.status === 'fulfilled' ? eventsRes.value : [])
    .map(parseEventRow)
    .sort((a, b) => {
      const ta = Date.parse(a.lastTimestamp) || 0;
      const tb = Date.parse(b.lastTimestamp) || 0;
      return tb - ta;
    });

  const namespaces = (nsRes.status === 'fulfilled' ? nsRes.value : [])
    .map((raw) => ({
      uid: raw.metadata.uid || raw.metadata.name,
      name: raw.metadata.name,
      phase: ((raw.status || {}) as { phase?: string }).phase || 'Active',
      createdAt: raw.metadata.creationTimestamp || '',
      raw,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    pods,
    deployments,
    statefulSets,
    cronJobs,
    pvcs,
    configMaps,
    nodes,
    services,
    events,
    namespaces,
    available: true,
    fetchedAt: Date.now(),
    degraded,
  };
}

export async function fetchK8sSingleResource(
  apiPath: string,
  signal?: AbortSignal,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<{ resource: K8sRawResource | null; notFound: boolean; error?: string }> {
  try {
    const res = await fetch(`${getK8sProxyBase(clusterId)}${apiPath}`, { cache: 'no-store', signal: resolveSignal(signal, 10_000) });
    if (res.status === 404) {
      return { resource: null, notFound: true };
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        resource: null,
        notFound: false,
        error: text ? `HTTP ${res.status}` : `无法读取线上资源 (HTTP ${res.status})`,
      };
    }
    const json = (await res.json()) as K8sRawResource;
    return { resource: json, notFound: false };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { resource: null, notFound: false, error: 'aborted' };
    }
    return {
      resource: null,
      notFound: false,
      error: err instanceof Error ? err.message : '拉取线上状态失败',
    };
  }
}

export async function fetchPodLogs(
  namespace: string,
  podName: string,
  container?: string,
  tailLines = 200,
  previous = false,
  signal?: AbortSignal,
  clusterId: string = DEFAULT_CLUSTER_ID,
): Promise<string> {
  const params = new URLSearchParams({ tailLines: String(tailLines) });
  if (container) params.set('container', container);
  if (previous) params.set('previous', 'true');
  const url = `${getK8sProxyBase(clusterId)}/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(podName)}/log?${params.toString()}`;
  const res = await fetch(url, { cache: 'no-store', signal: resolveSignal(signal, 15_000) });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(formatK8sLogError(text, res.status, previous));
  }
  return text;
}
