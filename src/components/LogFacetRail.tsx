// 日志洞察左侧分面排行栏：支持字段/值实时检索、折叠分组、占比进度条及一键包含/排除联动筛选。

import { ChevronDown, ChevronRight, Minus, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  formatCompactCount,
  formatFacetPct,
  getFacetChipSelection,
  getLogFieldLabel,
  type LogFacetGroup,
  type LogFilterChip,
} from '@/lib/logsApi';

interface LogFacetRailProps {
  facets: LogFacetGroup[];
  totalHits: number;
  loading: boolean;
  chips: LogFilterChip[];
  availableFacetFields: string[];
  activeFacetFields: string[];
  onToggleFacetField: (field: string) => void;
  onSelectFacet: (field: string, value: string, mode: 'include' | 'exclude') => void;
  onCloseMobile?: () => void;
  testId?: string;
}

function getBarColorClass(field: string, value: string): string {
  if (field === 'status_class') {
    if (value === '2xx') return 'bg-ok';
    if (value === '3xx') return 'bg-info';
    if (value === '4xx') return 'bg-warn';
    if (value === '5xx') return 'bg-err';
  }
  if (field === 'level') {
    if (value === 'error' || value === 'fatal') return 'bg-err';
    if (value === 'warn') return 'bg-warn';
    if (value === 'info') return 'bg-info';
  }
  return 'bg-chart-1';
}

export function LogFacetRail({
  facets,
  totalHits,
  loading,
  chips,
  availableFacetFields,
  activeFacetFields,
  onToggleFacetField,
  onSelectFacet,
  onCloseMobile,
  testId = 'log-facet-rail',
}: LogFacetRailProps) {
  const [fieldSearch, setFieldSearch] = useState('');
  const [collapsedFields, setCollapsedFields] = useState<Set<string>>(() => new Set());
  const [fieldPickerOpen, setFieldPickerOpen] = useState(false);

  const toggleGroup = (field: string) => {
    setCollapsedFields((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  };

  const filteredGroups = useMemo(() => {
    const q = fieldSearch.trim().toLowerCase();
    if (!q) return facets;
    return facets
      .map((group) => {
        const label = getLogFieldLabel(group.field).toLowerCase();
        const fieldMatches = group.field.toLowerCase().includes(q) || label.includes(q);
        const matchingValues = fieldMatches
          ? group.values
          : group.values.filter((v) => v.value.toLowerCase().includes(q));
        return {
          ...group,
          values: matchingValues,
          _matched: fieldMatches || matchingValues.length > 0,
        };
      })
      .filter((g) => g._matched);
  }, [facets, fieldSearch]);

  const maxSelectableCount = 10;

  return (
    <div
      data-testid={testId}
      className="flex h-full flex-col bg-surface text-ink select-none"
    >
      {/* Top Search & Field Customizer */}
      <div className="shrink-0 space-y-2 border-b border-line-subtle p-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-semibold text-ink">分面排行</span>
            <span className="rounded-full bg-chip px-1.5 py-px text-xs tabular-nums text-muted">
              {formatCompactCount(totalHits)}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setFieldPickerOpen((v) => !v)}
              title="自定义显示的分面维度（最多 10 个）"
              aria-label="自定义分面维度"
              aria-expanded={fieldPickerOpen}
              className={`ks-tap inline-flex h-7 w-7 items-center justify-center rounded-md border text-xs ${
                fieldPickerOpen
                  ? 'border-info-line bg-info-soft text-info-ink'
                  : 'border-line-subtle bg-well text-muted hover:border-line hover:text-ink'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="关闭分面栏"
                className="ks-tap inline-flex h-7 w-7 items-center justify-center rounded-md border border-line-subtle bg-well text-muted hover:text-ink lg:hidden"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={fieldSearch}
            onChange={(e) => setFieldSearch(e.target.value)}
            placeholder="搜索字段或排行值..."
            aria-label="搜索分面字段或排行值"
            className="h-8 w-full rounded-lg border border-line-subtle bg-well pl-8 pr-7 text-xs text-ink placeholder:text-muted focus:border-line-strong focus:bg-surface focus:outline-none"
          />
          {fieldSearch && (
            <button
              type="button"
              onClick={() => setFieldSearch('')}
              aria-label="清空分面搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted hover:text-ink"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {fieldPickerOpen && (
          <div className="animate-fade-in rounded-lg border border-line-subtle bg-well p-2">
            <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
              <span>已选维度 ({activeFacetFields.length}/{maxSelectableCount})</span>
              <button
                type="button"
                onClick={() => setFieldPickerOpen(false)}
                className="text-info-ink hover:underline"
              >
                完成
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {availableFacetFields.map((field) => {
                const enabled = activeFacetFields.includes(field);
                const disableAdd = !enabled && activeFacetFields.length >= maxSelectableCount;
                return (
                  <button
                    key={field}
                    type="button"
                    disabled={disableAdd || (enabled && activeFacetFields.length <= 1)}
                    onClick={() => onToggleFacetField(field)}
                    className={`ks-tap rounded-md border px-2 py-0.5 text-xs disabled:opacity-45 ${
                      enabled
                        ? 'border-info-line bg-info-soft text-info-ink font-medium'
                        : 'border-line-subtle bg-surface text-ink-2 hover:border-line hover:text-ink'
                    }`}
                  >
                    {getLogFieldLabel(field)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Collapsible Facet Groups */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2.5">
        {loading && facets.length === 0 ? (
          <div className="space-y-3 p-1">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="space-y-2">
                <div className="h-4 w-20 rounded bg-chip" />
                <div className="h-7 w-full rounded bg-well" />
                <div className="h-7 w-full rounded bg-well" />
                <div className="h-7 w-5/6 rounded bg-well" />
              </div>
            ))}
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs text-muted">
            {fieldSearch.trim() ? '无匹配的分面字段或值' : '当前时间范围内暂无分面排行数据'}
          </div>
        ) : (
          filteredGroups.map((group) => {
            const isCollapsed = collapsedFields.has(group.field);
            const hasActiveChip = chips.some((c) => c.field === group.field);
            const allZeroHits =
              group.values.length > 0 && group.values.every((v) => v.hits === 0);

            return (
              <section
                key={group.field}
                data-facet-field={group.field}
                className="rounded-lg border border-line-subtle/80 bg-well/40"
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(group.field)}
                  aria-expanded={!isCollapsed}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[13px] font-medium text-ink hover:bg-chip/60"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
                    )}
                    <span className="truncate">{getLogFieldLabel(group.field)}</span>
                    {hasActiveChip && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-chart-1" />
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
                    {allZeroHits && (
                      <span
                        title="该字段唯一值数量超过上限，日志引擎返回字典序采样列表，仍支持点击联动筛选"
                        className="rounded bg-chip px-1 py-px text-xs text-muted"
                      >
                        采样
                      </span>
                    )}
                    <span className="tabular-nums">{group.values.length}</span>
                  </span>
                </button>

                {!isCollapsed && (
                  <div className="space-y-1 border-t border-line-subtle/70 p-1.5">
                    {group.values.length === 0 ? (
                      <div className="px-2 py-2 text-xs text-muted">暂无值</div>
                    ) : (
                      group.values.map((item) => {
                        const selection = getFacetChipSelection(chips, group.field, item.value);
                        const barWidth =
                          item.hits > 0 && Number.isFinite(item.pct)
                            ? Math.max(2, Math.min(100, item.pct))
                            : 0;
                        const barClass = getBarColorClass(group.field, item.value);

                        return (
                          <div
                            key={item.value}
                            data-testid="facet-value-row"
                            className={`group relative rounded-md border px-2 py-1.5 transition-colors ${
                              selection === 'include'
                                ? 'border-info-line bg-info-soft'
                                : selection === 'exclude'
                                  ? 'border-err-line bg-err-soft'
                                  : 'border-transparent hover:border-line-subtle hover:bg-surface'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => onSelectFacet(group.field, item.value, 'include')}
                                title={`${getLogFieldLabel(group.field)} = ${item.value}（点击筛选）`}
                                className="min-w-0 flex-1 truncate text-left text-xs font-medium text-ink hover:text-info-ink"
                              >
                                {item.value}
                              </button>

                              <div className="flex shrink-0 items-center gap-1">
                                <span className="text-xs tabular-nums text-muted group-hover:hidden">
                                  {allZeroHits
                                    ? '—'
                                    : `${formatCompactCount(item.hits)} (${formatFacetPct(item.pct, item.hits, totalHits)})`}
                                </span>
                                <div className="hidden items-center gap-0.5 group-hover:flex">
                                  <button
                                    type="button"
                                    onClick={() => onSelectFacet(group.field, item.value, 'include')}
                                    title={`仅看 ${item.value}`}
                                    aria-label={`筛选 ${group.field} 等于 ${item.value}`}
                                    className={`ks-tap inline-flex h-5 w-5 items-center justify-center rounded border text-xs ${
                                      selection === 'include'
                                        ? 'border-info-line bg-info text-cta-fg'
                                        : 'border-line bg-surface text-ink-2 hover:border-info-line hover:text-info-ink'
                                    }`}
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onSelectFacet(group.field, item.value, 'exclude')}
                                    title={`排除 ${item.value}`}
                                    aria-label={`排除 ${group.field} 等于 ${item.value}`}
                                    className={`ks-tap inline-flex h-5 w-5 items-center justify-center rounded border text-xs ${
                                      selection === 'exclude'
                                        ? 'border-err-line bg-err text-cta-fg'
                                        : 'border-line bg-surface text-ink-2 hover:border-err-line hover:text-err-ink'
                                    }`}
                                  >
                                    <Minus className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            </div>

                            {!allZeroHits && (
                              <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-[var(--ks-track)]">
                                <div
                                  className={`h-full rounded-full transition-[width] duration-150 ${barClass}`}
                                  style={{ width: `${barWidth}%` }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
