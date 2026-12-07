export interface ManagedClusterStatus {
  id: string;
  name: string;
  server: string;
  source: 'incluster' | 'kubeconfig' | string;
  removable: boolean;
  reachable: boolean;
  k8sVersion: string | null;
  nodeCount: number | null;
  metricsActive: boolean;
}

export interface ClusterListResponse {
  ok: boolean;
  clusters: ManagedClusterStatus[];
  defaultRemoteWriteUrl: string;
  error?: string;
}

export interface OnboardingManifestResponse {
  ok: boolean;
  clusterName: string;
  includeMonitoring: boolean;
  remoteWriteUrl: string;
  manifestYaml: string;
  applyCommand: string;
  extractKubeconfigCommand: string;
  error?: string;
}

export interface ClusterProbeResponse {
  ok: boolean;
  k8sVersion?: string;
  nodeCount?: number | null;
  latencyMs?: number;
  error?: string;
}

export interface ClusterMutationResponse {
  ok: boolean;
  clusterId?: string;
  removed?: string;
  headlampReady?: boolean;
  headlampSynced?: boolean;
  clusters?: ManagedClusterStatus[];
  error?: string;
}

export interface OnboardClusterInput {
  name: string;
  kubeconfig?: string;
  serverOverride?: string;
  server?: string;
  token?: string;
  caData?: string;
  insecureSkipTlsVerify?: boolean;
  skipConnectivityCheck?: boolean;
}

const CLUSTER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
const RESERVED_NAMES = new Set(['main', 'all', 'default', 'in-cluster', 'incluster', 'local']);

export function validateClusterNameClient(raw: string): string | null {
  const name = raw.trim().toLowerCase();
  if (!name) return '请输入集群名称（如 staging-east）';
  if (RESERVED_NAMES.has(name)) return `「${name}」为系统保留名，请更换其他名称`;
  if (!CLUSTER_NAME_RE.test(name)) {
    return '仅支持小写字母、数字和连字符，长度 2~32，首尾须为字母或数字';
  }
  return null;
}

async function parseJsonSafe<T>(res: Response): Promise<T & { error?: string }> {
  const text = await res.text().catch(() => '');
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    return { error: text || `HTTP ${res.status}` } as T & { error?: string };
  }
}

export async function fetchManagedClusters(): Promise<ClusterListResponse> {
  const res = await fetch('/cluster-mgr/clusters', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  });
  const data = await parseJsonSafe<ClusterListResponse>(res);
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `加载集群列表失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function generateClusterManifest(params: {
  clusterName: string;
  includeMonitoring: boolean;
  remoteWriteUrl?: string;
}): Promise<OnboardingManifestResponse> {
  const res = await fetch('/cluster-mgr/manifest', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-KubeSight-Auth': '1',
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await parseJsonSafe<OnboardingManifestResponse>(res);
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `生成接入清单失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function testClusterConnection(
  input: OnboardClusterInput,
): Promise<ClusterProbeResponse> {
  const res = await fetch('/cluster-mgr/clusters/test', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-KubeSight-Auth': '1',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await parseJsonSafe<ClusterProbeResponse>(res);
  if (!res.ok || !data.ok) {
    return { ok: false, error: data.error || `连通性测试失败 (HTTP ${res.status})` };
  }
  return data;
}

export async function onboardCluster(
  input: OnboardClusterInput,
): Promise<ClusterMutationResponse> {
  const res = await fetch('/cluster-mgr/clusters', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-KubeSight-Auth': '1',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(35_000),
  });
  const data = await parseJsonSafe<ClusterMutationResponse>(res);
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `接入集群失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function removeManagedCluster(clusterName: string): Promise<ClusterMutationResponse> {
  const res = await fetch(`/cluster-mgr/clusters/${encodeURIComponent(clusterName)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: {
      'X-KubeSight-Auth': '1',
    },
    signal: AbortSignal.timeout(30_000),
  });
  const data = await parseJsonSafe<ClusterMutationResponse>(res);
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `移除集群失败 (HTTP ${res.status})`);
  }
  return data;
}
