export type TriageMode = 'standard' | 'deep';

export interface GuardModeLimits {
  maxOutputChars: number;
  maxLogTailLines: number;
  maxCallsPerWindow: number;
  callWindowSeconds: number;
  maxFailuresPerFamily: number;
  failureTtlSeconds: number;
}

export interface GuardModeStatus {
  ok: boolean;
  mode: TriageMode;
  remainingSeconds: number;
  limits: GuardModeLimits;
}

export const DEFAULT_GUARD_STATUS: GuardModeStatus = {
  ok: false,
  mode: 'standard',
  remainingSeconds: 0,
  limits: {
    maxOutputChars: 4000,
    maxLogTailLines: 50,
    maxCallsPerWindow: 8,
    callWindowSeconds: 60,
    maxFailuresPerFamily: 2,
    failureTtlSeconds: 90,
  },
};

export async function fetchGuardModeStatus(): Promise<GuardModeStatus> {
  try {
    const resp = await fetch('/guard/status', { cache: 'no-store' });
    if (!resp.ok) return DEFAULT_GUARD_STATUS;
    const data = (await resp.json()) as Partial<GuardModeStatus>;
    if (!data || (data.mode !== 'standard' && data.mode !== 'deep')) {
      return DEFAULT_GUARD_STATUS;
    }
    return {
      ok: true,
      mode: data.mode,
      remainingSeconds: Number(data.remainingSeconds || 0),
      limits: data.limits ?? DEFAULT_GUARD_STATUS.limits,
    };
  } catch {
    return DEFAULT_GUARD_STATUS;
  }
}

export async function setGuardMode(
  mode: TriageMode,
  ttlMinutes = 15,
): Promise<GuardModeStatus> {
  const resp = await fetch('/guard/mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, ttlMinutes }),
  });
  if (!resp.ok) {
    throw new Error(`切换排障模式失败 (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as GuardModeStatus;
  return data;
}

export function formatDeepModeRemaining(seconds: number): string {
  if (seconds <= 0) return '0m';
  const mins = Math.ceil(seconds / 60);
  return `${mins}m`;
}

export const DEEP_MODE_PROMPT_PREFIX =
  '[详细排障模式：已临时放宽工具输出与步数上限，请深入核查相关 Pod/Deployment 的 describe、事件时间线与容器日志（含崩溃场景 --previous），给出完整根因证据链与处置建议]\n';
