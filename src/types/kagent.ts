export interface ToolMcpSpec {
  type: 'McpServer';
  mcpServer: {
    apiGroup?: string;
    kind?: string;
    name: string;
    namespace?: string;
    toolNames?: string[];
    requireApproval?: string[];
  };
}

export interface ToolAgentSpec {
  type: 'Agent';
  agent: {
    apiGroup?: string;
    kind?: string;
    name: string;
    namespace?: string;
  };
}

export type AgentToolSpec = ToolMcpSpec | ToolAgentSpec;

export interface AgentResponse {
  id: string;
  modelProvider?: string;
  model?: string;
  modelConfigRef?: string;
  deploymentReady?: boolean;
  accepted?: boolean;
  workloadMode?: string;
  tools?: AgentToolSpec[];
  agent: {
    apiVersion?: string;
    kind?: string;
    metadata: {
      name: string;
      namespace: string;
      creationTimestamp?: string;
    };
    spec?: {
      type?: string;
      declarative?: {
        runtime?: string;
        modelConfig?: string;
        systemMessage?: string;
        tools?: AgentToolSpec[];
        a2aConfig?: {
          skills?: Array<{
            id: string;
            name: string;
            description?: string;
            tags?: string[];
          }>;
        };
      };
    };
    status?: {
      conditions?: Array<{
        type: string;
        status: string;
        reason?: string;
        message?: string;
      }>;
    };
  };
}

export interface Session {
  id: string;
  name: string;
  user_id: string;
  created_at: string;
  updated_at: string;
  agent_id: string;
  source?: string;
}

export interface A2ATextPart {
  kind: 'text';
  text: string;
  metadata?: Record<string, unknown>;
}

export interface A2ADataPart {
  kind: 'data';
  data: Record<string, unknown>;
  metadata?: Record<string, unknown> | null;
}

export type A2APart = A2ATextPart | A2ADataPart;

export interface A2AMessage {
  kind?: 'message';
  messageId?: string;
  contextId?: string;
  taskId?: string;
  role: 'user' | 'agent';
  parts: A2APart[];
  metadata?: Record<string, unknown>;
}

export type A2ATaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'canceled'
  | 'failed'
  | 'rejected'
  | 'auth-required'
  | string;

export interface A2ATask {
  id: string;
  contextId?: string;
  kind?: 'task';
  history?: A2AMessage[];
  artifacts?: Array<{
    artifactId?: string;
    name?: string;
    description?: string;
    parts?: A2APart[];
  }>;
  status?: {
    state: A2ATaskState;
    message?: A2AMessage;
    timestamp?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface TokenStats {
  prompt: number;
  completion: number;
  total: number;
}

export interface ToolCallItem {
  id: string;
  name: string;
  args: Record<string, unknown>;
  responseText?: string;
  responseRaw?: unknown;
  status: 'running' | 'completed' | 'error' | 'pending_approval' | 'approved' | 'rejected';
  subagentSessionId?: string;
  timestamp?: number;
  durationMs?: number;
}

export interface TraceStep {
  id: string;
  kind: 'thought' | 'tool';
  text?: string;
  tool?: ToolCallItem;
}

export interface ApprovalCallItem {
  id: string;
  name: string;
  args: Record<string, unknown>;
  hint?: string;
}

export interface PendingApproval {
  taskId: string;
  contextId: string;
  confirmationId: string;
  calls: ApprovalCallItem[];
  subagentName?: string;
  subagentSessionId?: string;
  hint?: string;
  isBatch: boolean;
}

export interface ApprovalReceipt {
  id: string;
  calls: ApprovalCallItem[];
  decision: 'approve' | 'reject' | 'batch';
  approvedCount?: number;
  rejectedCount?: number;
  decisionsMap?: Record<string, 'approve' | 'reject'>;
  rejectionReasons?: Record<string, string>;
  subagentName?: string;
}

export interface NormalizedTurn {
  taskId: string;
  state: A2ATaskState;
  userText: string;
  steps: TraceStep[];
  intermediateReports: string[];
  finalReport: string;
  approvalReceipts: ApprovalReceipt[];
  errorMessage?: string;
  tokenStats: TokenStats;
  timestamp?: string;
  startedAtMs?: number;
  durationMs?: number;
  toolDurationMs?: number;
}

export interface PromAlert {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  state: string;
  activeAt: string;
  value?: string;
}

export interface DispatchedAlertRecord {
  id: string;
  timestamp: number;
  alertname: string;
  severity: string;
  namespace: string;
  pod: string;
  summary: string;
  description: string;
  agent: string;
  state: string;
  session_id: string | null;
}

export interface NamespacePodStat {
  namespace: string;
  count: number;
}

export interface PodResourceHotspot {
  namespace: string;
  pod: string;
  node?: string;
  value: number; // cores for CPU, bytes for Memory
}

export interface NodeTelemetryItem {
  nodeName: string;
  internalIP: string;
  instance: string; // e.g. "10.0.0.10:9100" matched from node_exporter
  roles: string[];
  kubeletVersion: string;
  ready: boolean;
  pressures: string[]; // DiskPressure / MemoryPressure / PIDPressure
  cpuPercent: number | null;
  cpuCoresUsed: number | null;
  cpuCoresTotal: number | null;
  memoryPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  memRequestPercent: number | null;
  memRequestBytes: number | null;
  memAllocatableBytes: number | null;
  diskPercent: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  load1: number | null;
  podsCount: number;
  podsAllocatable: number | null;
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
}

export interface PodPhaseCounts {
  Running: number;
  Succeeded: number;
  Pending: number;
  Failed: number;
  Unknown: number;
}

export type TimeRangeMinutes = 15 | 60 | 360;

export interface TimeSeriesPoint {
  ts: number; // unix seconds
  value: number;
}

export interface TelemetryRangeSeries {
  windowMinutes: TimeRangeMinutes;
  nodeFilter?: string; // 'ALL' or specific nodeName
  cpuSeries: TimeSeriesPoint[];
  cpuPeakSeries?: TimeSeriesPoint[];
  memSeries: TimeSeriesPoint[];
  memPeakSeries?: TimeSeriesPoint[];
  netRxSeries: TimeSeriesPoint[]; // KB/s
  netTxSeries: TimeSeriesPoint[]; // KB/s
}

export interface ClusterTelemetry {
  nodesReady: number | null;
  nodesTotal: number | null;
  nodeLoad1: number | null;
  nodes: NodeTelemetryItem[];
  podsRunning: number | null;
  podsAbnormal: number | null;
  restarts1h: number | null;
  oomKilled: number | null;
  namespacesCount: number | null;
  deploymentsTotal: number | null;
  deploymentsUnavailable: number | null;
  cpuPercent: number | null;
  cpuCoresUsed: number | null;
  cpuCoresTotal: number | null;
  memoryPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  diskPercent: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  netRxBytesPerSec: number | null;
  netTxBytesPerSec: number | null;
  podPhases: PodPhaseCounts;
  namespacePods: NamespacePodStat[];
  topCpuPods: PodResourceHotspot[];
  topMemPods: PodResourceHotspot[];
  promAlerts: PromAlert[];
  promAvailable: boolean;
  dispatchedAlerts: DispatchedAlertRecord[];
  dispatcherAvailable: boolean;
  fetchedAt: number;
}
