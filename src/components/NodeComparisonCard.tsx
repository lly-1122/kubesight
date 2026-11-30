import { AlertTriangle, CheckCircle2, Server, X } from 'lucide-react';
import { sortNodesByHealthAndPressure } from '@/lib/nodeTelemetry';
import type { NodeTelemetryItem } from '@/types/kagent';

interface NodeComparisonCardProps {
  nodes: NodeTelemetryItem[];
  selectedNodeName: string;
  loading: boolean;
  onSelectNode: (nodeName: string) => void;
}

function formatGiBShort(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '--';
  const gib = bytes / 1024 ** 3;
  return gib >= 100 ? `${gib.toFixed(0)}G` : `${gib.toFixed(1)}G`;
}

function metricTone(val: number | null, warn = 75, crit = 88): { bar: string; text: string } {
  if (val === null) return { bar: 'bg-muted/40', text: 'text-muted' };
  if (val >= crit) return { bar: 'bg-err', text: 'text-err-ink font-semibold' };
  if (val >= warn) return { bar: 'bg-warn', text: 'text-warn-ink font-semibold' };
  return { bar: 'bg-chart-1/85', text: 'text-ink' };
}

function CompactBarMetric({
  label,
  percent,
  detailTitle,
  accentClass,
}: {
  label: string;
  percent: number | null;
  detailTitle?: string;
  accentClass?: string;
}) {
  const tone = metricTone(percent);
  const clamped = percent !== null ? Math.max(3, Math.min(100, percent)) : 0;
  const barColor =
    percent !== null && percent >= 88
      ? 'bg-err'
      : percent !== null && percent >= 75
        ? 'bg-warn'
        : accentClass || tone.bar;

  return (
    <div className="min-w-0" title={detailTitle}>
      <div className="mb-0.5 flex items-center justify-between gap-1 text-[10.5px]">
        <span className="text-muted">{label}</span>
        <span className={`font-mono tabular-nums ${tone.text}`}>
          {percent !== null ? `${percent.toFixed(1)}%` : '--'}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ks-track)]">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

export function NodeComparisonCard({
  nodes,
  selectedNodeName,
  loading,
  onSelectNode,
}: NodeComparisonCardProps) {
  const sortedNodes = sortNodesByHealthAndPressure(nodes);
  const readyCount = sortedNodes.filter((n) => n.ready).length;
  const abnormalCount = sortedNodes.filter((n) => !n.ready || n.pressures.length > 0).length;

  return (
    <div className="flex h-full flex-col overflow-hidden p-4">
      <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Server className="h-3.5 w-3.5 text-muted" />
          <h2 className="text-[12.5px] font-semibold text-ink">节点水位对比</h2>
          <span
            className={`rounded px-1.5 py-px font-mono text-[10px] font-medium tabular-nums ${
              abnormalCount > 0
                ? 'bg-err-soft text-err-ink'
                : 'bg-ok-soft text-ok-ink'
            }`}
          >
            {readyCount}/{sortedNodes.length} Ready
          </span>
        </div>

        <div className="flex items-center gap-2 text-[10.5px] text-muted">
          {selectedNodeName !== 'ALL' ? (
            <button
              type="button"
              onClick={() => onSelectNode('ALL')}
              className="ks-tap inline-flex items-center gap-1 rounded-md border border-chart-1/50 bg-info-soft px-2 py-0.5 font-mono text-[10.5px] font-medium text-info-ink hover:opacity-90"
            >
              <span>聚焦: {selectedNodeName}</span>
              <X className="h-3 w-3" />
            </button>
          ) : (
            <span>点击节点行聚焦联动 · 按压力降序</span>
          )}
        </div>
      </div>

      {loading && sortedNodes.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-lg bg-well/60 text-[12px] text-muted">
          正在拉取集群节点遥测...
        </div>
      ) : sortedNodes.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-lg bg-well/60 text-[12px] text-muted">
          暂无节点指标数据
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {sortedNodes.map((node) => {
            const isSelected = selectedNodeName === node.nodeName;
            const roleLabel = node.roles.includes('control-plane')
              ? 'control-plane'
              : node.roles[0] || 'worker';
            return (
              <button
                key={node.nodeName}
                type="button"
                onClick={() => onSelectNode(isSelected ? 'ALL' : node.nodeName)}
                title={
                  isSelected
                    ? '点击取消聚焦，恢复全部节点视图'
                    : `点击聚焦节点 ${node.nodeName} (${node.internalIP || '-'})`
                }
                className={`ks-tap grid w-full grid-cols-1 items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors md:grid-cols-12 ${
                  isSelected
                    ? 'border-chart-1 bg-chart-1/[0.08]'
                    : !node.ready || node.pressures.length > 0
                      ? 'border-err-line/70 bg-err-soft/25 hover:border-err-line'
                      : 'border-line-subtle bg-well/55 hover:border-line-strong hover:bg-surface'
                }`}
              >
                {/* Node Identity & Health Badges */}
                <div className="flex min-w-0 items-center gap-2 md:col-span-4">
                  {node.ready && node.pressures.length === 0 ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-ok" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-err" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-mono text-[12px] font-semibold text-ink">
                        {node.nodeName}
                      </span>
                      <span className="shrink-0 rounded bg-chip px-1.5 py-px font-mono text-[9.5px] text-muted">
                        {roleLabel}
                      </span>
                      {!node.ready && (
                        <span className="shrink-0 rounded bg-err-soft px-1.5 py-px text-[9.5px] font-semibold text-err-ink">
                          NotReady
                        </span>
                      )}
                      {node.pressures.map((p) => (
                        <span
                          key={p}
                          className="shrink-0 rounded bg-err-soft px-1.5 py-px font-mono text-[9.5px] font-semibold text-err-ink"
                        >
                          {p}
                        </span>
                      ))}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-muted">
                      <span>{node.internalIP || node.instance || '-'}</span>
                      {node.cpuCoresTotal !== null && (
                        <span>
                          {Number.isInteger(node.cpuCoresTotal)
                            ? `${node.cpuCoresTotal}C`
                            : `${node.cpuCoresTotal.toFixed(1)}C`}
                          {' / '}
                          {formatGiBShort(node.memoryTotalBytes)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* CPU / Memory / Disk Proportional Bars */}
                <div className="grid grid-cols-3 gap-x-6 gap-y-2 md:col-span-6">
                  <CompactBarMetric
                    label="CPU"
                    percent={node.cpuPercent}
                    accentClass="bg-chart-1/85"
                    detailTitle={
                      node.cpuCoresUsed !== null && node.cpuCoresTotal !== null
                        ? `CPU ${node.cpuCoresUsed.toFixed(2)} / ${node.cpuCoresTotal} 核`
                        : undefined
                    }
                  />
                  <CompactBarMetric
                    label="内存"
                    percent={node.memoryPercent}
                    accentClass="bg-chart-2/85"
                    detailTitle={
                      node.memoryUsedBytes !== null && node.memoryTotalBytes !== null
                        ? `内存 ${formatGiBShort(node.memoryUsedBytes)} / ${formatGiBShort(node.memoryTotalBytes)}`
                        : undefined
                    }
                  />
                  <CompactBarMetric
                    label="磁盘"
                    percent={node.diskPercent}
                    accentClass="bg-chart-3/85"
                    detailTitle={
                      node.diskUsedBytes !== null && node.diskTotalBytes !== null
                        ? `根分区 ${formatGiBShort(node.diskUsedBytes)} / ${formatGiBShort(node.diskTotalBytes)}`
                        : undefined
                    }
                  />
                </div>

                {/* Load1 & Pod Density */}
                <div className="flex items-center justify-between gap-2 border-t border-line-subtle pt-1.5 font-mono text-[10.5px] tabular-nums md:col-span-2 md:justify-end md:border-t-0 md:pt-0">
                  <span className="text-ink-2" title="1 分钟平均负载 (Load1)">
                    <span className="text-muted">L </span>
                    {node.load1 !== null ? node.load1.toFixed(2) : '--'}
                  </span>
                  <span className="text-ink-2" title="已运行 Pod / 可分配上限">
                    <span className="text-muted">P </span>
                    {node.podsCount}/{node.podsAllocatable ?? '--'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
