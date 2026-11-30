export type DrillScenario = 'bad_image' | 'crash_loop' | 'reset';

export interface DrillPodStatus {
  name: string;
  phase: string;
  ready: boolean;
  waitingReason: string | null;
  restarts: number;
}

export interface DrillWorkloadStatus {
  ok: boolean;
  namespace: string;
  deployment: string;
  image: string;
  replicas: number;
  readyReplicas: number;
  unavailableReplicas: number;
  pods: DrillPodStatus[];
  error?: string;
}

export interface DrillTriggerResponse {
  ok: boolean;
  action: DrillScenario;
  message: string;
  status?: DrillWorkloadStatus;
  error?: string;
}

export async function fetchDrillStatus(): Promise<DrillWorkloadStatus> {
  const res = await fetch('/dispatcher/drill/status', { cache: 'no-store' });
  const data = (await res.json()) as DrillWorkloadStatus;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `查询演练沙盒状态失败 (HTTP ${res.status})`);
  }
  return data;
}

export async function triggerDrillScenario(
  action: DrillScenario,
): Promise<DrillTriggerResponse> {
  const res = await fetch('/dispatcher/drill/trigger', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  const data = (await res.json()) as DrillTriggerResponse;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `执行演练操作失败 (HTTP ${res.status})`);
  }
  return data;
}
