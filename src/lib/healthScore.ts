// KubeSight 监控指挥中心 0-100 综合健康度评分引擎

import type { ClusterTelemetry } from '../types/kagent.ts';

export interface HealthScoreBreakdown {
  score: number;
  statusLabel: '稳定运行' | '警戒巡检' | '告警处置';
  tone: 'ok' | 'info' | 'warn' | 'err';
  deductions: Array<{ reason: string; points: number }>;
}

export function computeClusterHealthScore(params: {
  telemetry: ClusterTelemetry;
  activeCriticalCount: number;
  activeWarningCount: number;
  deliveryFailCount24h: number;
}): HealthScoreBreakdown {
  const { telemetry, activeCriticalCount, activeWarningCount, deliveryFailCount24h } = params;
  let score = 100;
  const deductions: Array<{ reason: string; points: number }> = [];

  if (activeCriticalCount > 0) {
    const pts = Math.min(45, activeCriticalCount * 15);
    score -= pts;
    deductions.push({ reason: `${activeCriticalCount} 条严重告警触发`, points: pts });
  }
  if (activeWarningCount > 0) {
    const pts = Math.min(20, activeWarningCount * 4);
    score -= pts;
    deductions.push({ reason: `${activeWarningCount} 条警告级别告警`, points: pts });
  }
  if (
    telemetry.nodesTotal !== null &&
    telemetry.nodesReady !== null &&
    telemetry.nodesTotal > telemetry.nodesReady
  ) {
    const down = telemetry.nodesTotal - telemetry.nodesReady;
    const pts = Math.min(35, down * 20);
    score -= pts;
    deductions.push({ reason: `${down} 个节点未就绪`, points: pts });
  }
  if (telemetry.podsAbnormal !== null && telemetry.podsAbnormal > 0) {
    const pts = Math.min(18, telemetry.podsAbnormal * 6);
    score -= pts;
    deductions.push({ reason: `${telemetry.podsAbnormal} 个 Pod 状态异常`, points: pts });
  }
  if (telemetry.cpuPercent !== null && telemetry.cpuPercent >= 85) {
    const pts = telemetry.cpuPercent >= 95 ? 10 : 5;
    score -= pts;
    deductions.push({ reason: `集群 CPU 水位 ${telemetry.cpuPercent.toFixed(1)}%`, points: pts });
  }
  if (telemetry.memoryPercent !== null && telemetry.memoryPercent >= 85) {
    const pts = telemetry.memoryPercent >= 95 ? 10 : 5;
    score -= pts;
    deductions.push({ reason: `集群内存水位 ${telemetry.memoryPercent.toFixed(1)}%`, points: pts });
  }
  if (deliveryFailCount24h > 0) {
    const pts = Math.min(6, deliveryFailCount24h * 2);
    score -= pts;
    deductions.push({ reason: `24h 告警通知失败 ${deliveryFailCount24h} 次`, points: pts });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  if (score >= 92 && activeCriticalCount === 0) {
    return { score, statusLabel: '稳定运行', tone: 'ok', deductions };
  }
  if (score >= 70 && activeCriticalCount === 0) {
    return { score, statusLabel: '警戒巡检', tone: 'info', deductions };
  }
  if (score >= 50) {
    return { score, statusLabel: '警戒巡检', tone: 'warn', deductions };
  }
  return { score, statusLabel: '告警处置', tone: 'err', deductions };
}
