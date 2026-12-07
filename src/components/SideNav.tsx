import {
  Activity,
  Bell,
  Boxes,
  Code2,
  FlaskConical,
  KeyRound,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sun,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { BRAND } from '@/config/brand';
import { DEFAULT_CLUSTER_ID, type ClusterInfo } from '@/lib/clusterRegistry';
import type { RouteTab } from '@/lib/routeHash';
import type { ThemeMode } from '@/lib/theme';

export type NavTab = RouteTab;

interface SideNavProps {
  activeTab: NavTab;
  onChangeTab: (tab: NavTab) => void;
  theme: ThemeMode;
  onToggleTheme: (next?: ThemeMode) => void;
  pendingApprovalCount: number;
  activeAlertCount: number;
  securityPendingCount?: number;
  clusterOnline: boolean;
  clusters?: ClusterInfo[];
  activeCluster?: string;
  onChangeCluster?: (clusterId: string) => void;
  onOpenClusterOnboarding?: (tab?: 'list' | 'add') => void;
  refreshing: boolean;
  activeModelLabel?: string;
  authUsername?: string;
  onLogout?: (allDevices?: boolean) => void;
  onRefresh: () => void;
  onOpenCommandPalette: () => void;
  onOpenModelConfig: () => void;
  onOpenFaultDrill: () => void;
}

const COLLAPSE_STORAGE_KEY = 'ks-sidenav-collapsed';

function readInitialCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function SideNav({
  activeTab,
  onChangeTab,
  theme,
  onToggleTheme,
  pendingApprovalCount,
  activeAlertCount,
  securityPendingCount = 0,
  clusterOnline,
  clusters = [],
  activeCluster = DEFAULT_CLUSTER_ID,
  onChangeCluster,
  onOpenClusterOnboarding,
  refreshing,
  activeModelLabel,
  authUsername,
  onLogout,
  onRefresh,
  onOpenCommandPalette,
  onOpenModelConfig,
  onOpenFaultDrill,
}: SideNavProps) {
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof Activity;
    badge?: number;
    badgeTone?: 'warn' | 'err';
  }> = [
    {
      id: 'overview',
      label: '监控仪表盘',
      icon: Activity,
    },
    {
      id: 'alerts',
      label: '告警中心',
      icon: Bell,
      badge: activeAlertCount > 0 ? activeAlertCount : undefined,
      badgeTone: 'err',
    },
    {
      id: 'metrics',
      label: '指标与服务',
      icon: Code2,
    },
    {
      id: 'logs',
      label: '日志洞察',
      icon: ScrollText,
    },
    {
      id: 'chat',
      label: '对话排障',
      icon: MessageSquare,
    },
    {
      id: 'cluster',
      label: '集群资源',
      icon: Boxes,
    },
    {
      id: 'approvals',
      label: '审批中心',
      icon: ShieldAlert,
      badge: pendingApprovalCount > 0 ? pendingApprovalCount : undefined,
      badgeTone: 'warn',
    },
    {
      id: 'security',
      label: '安全研判',
      icon: Shield,
      badge: securityPendingCount > 0 ? securityPendingCount : undefined,
      badgeTone: 'err',
    },
  ];

  const handleSelectNav = (tab: NavTab) => {
    onChangeTab(tab);
    setMobileOpen(false);
  };

  const renderRailBody = (isCompact: boolean) => (
    <div className="flex h-full flex-col justify-between select-none">
      {/* Top Section: Brand + Clean Search Input + Nav Links */}
      <div className="space-y-3 p-2.5">
        {/* Brand Row */}
        <div
          className={`flex items-center ${
            isCompact ? 'justify-center px-0.5' : 'justify-between px-1'
          } pt-0.5`}
        >
          <button
            type="button"
            onClick={() => handleSelectNav('overview')}
            title={`${BRAND.name} · ${BRAND.subtitle}`}
            className="ks-tap group flex min-w-0 items-center gap-2.5 text-left focus:outline-none"
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface shadow-2xs transition-colors group-hover:border-line-strong">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none">
                <path
                  d="M12 3.5L19.5 7.8V16.2L12 20.5L4.5 16.2V7.8L12 3.5Z"
                  className="stroke-ink"
                  strokeWidth="1.65"
                  strokeLinejoin="round"
                />
                <path
                  d="M12 8L15.8 10.2V14.8L12 17L8.2 14.8V10.2L12 8Z"
                  className="fill-chip stroke-muted"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="12.5" r="1.4" className="fill-ink" />
              </svg>
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="truncate text-[13.5px] font-semibold tracking-tight text-ink">
                  {BRAND.name}
                </div>
                <div className="truncate text-[10.5px] text-muted">{BRAND.subtitle}</div>
              </div>
            )}
          </button>

          {!isCompact && (
            <button
              type="button"
              onClick={toggleCollapsed}
              title="收起左侧导航栏"
              aria-label="收起左侧导航栏"
              className="ks-tap hidden rounded-md p-1 text-muted hover:bg-chip-hover hover:text-ink lg:inline-flex"
            >
              <PanelLeftClose className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Clean Global Search Trigger (replaces clunky ⌘ 跳转 pill) */}
        {isCompact ? (
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={toggleCollapsed}
              title="展开导航栏"
              aria-label="展开导航栏"
              className="ks-tap hidden h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-chip-hover hover:text-ink lg:inline-flex"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                onOpenCommandPalette();
              }}
              title="全局搜索与指令 (Ctrl+K)"
              aria-label="全局搜索与指令"
              className="ks-tap flex h-8 w-8 items-center justify-center rounded-lg border border-line-subtle bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setMobileOpen(false);
              onOpenCommandPalette();
            }}
            className="ks-tap group flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-line-subtle bg-surface px-2.5 text-sm text-muted transition-colors hover:border-line-strong hover:text-ink"
          >
            <span className="flex min-w-0 items-center gap-2 truncate">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted transition-colors group-hover:text-ink" />
              <span className="truncate">全局搜索</span>
            </span>
            <kbd className="shrink-0 rounded border border-line-subtle bg-well px-1.5 py-px font-mono text-[10px] text-muted">
              Ctrl K
            </kbd>
          </button>
        )}

        {/* Primary Navigation Links */}
        <nav className="space-y-1 pt-0.5" aria-label="主导航">
          {!isCompact && (
            <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted">
              工作区
            </div>
          )}
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={isCompact ? item.label : undefined}
                onClick={() => handleSelectNav(item.id)}
                className={`ks-tap group relative flex w-full items-center ${
                  isCompact ? 'justify-center px-0 py-2' : 'justify-between px-2.5 py-2'
                } rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line'
                    : 'text-ink-2 hover:bg-chip hover:text-ink'
                }`}
              >
                {isActive && (
                  <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-chart-1" />
                )}

                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors ${
                      isActive ? 'text-chart-1' : 'text-muted group-hover:text-ink'
                    }`}
                  />
                  {!isCompact && <span className="truncate">{item.label}</span>}
                </span>

                {item.badge !== undefined && !isCompact && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-[10.5px] font-semibold tabular-nums ${
                      item.badgeTone === 'err'
                        ? 'border-err-line bg-err-soft text-err-ink'
                        : 'border-warn-line bg-warn-soft text-warn-ink'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        item.badgeTone === 'err' ? 'animate-pulse bg-err' : 'bg-warn'
                      }`}
                    />
                    {item.badge}
                  </span>
                )}

                {item.badge !== undefined && isCompact && (
                  <span
                    className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                      item.badgeTone === 'err' ? 'bg-err' : 'bg-warn'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Section: Fault Drill + Quick Model/API Key Config + Theme Switch + Cluster Status */}
      <div className="space-y-2 border-t border-line-subtle p-2.5">
        {/* 1-Click Safe Fault Drill Button */}
        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            onOpenFaultDrill();
          }}
          title="闭环故障演练沙盒：模拟故障触发 AI 取证与人工审批修复"
          className={`ks-tap group flex w-full items-center ${
            isCompact ? 'justify-center p-2' : 'justify-between gap-2 px-2.5 py-2'
          } rounded-lg border border-line-subtle bg-surface text-left transition-colors hover:border-warn-line`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-warn-soft text-warn-ink">
              <FlaskConical className="h-3.5 w-3.5" />
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-ink">故障演练沙盒</div>
                <div className="truncate text-[10px] text-muted">
                  一键测试告警审批自愈
                </div>
              </div>
            )}
          </div>
        </button>

        {/* Quick Model & API Key Button */}
        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            onOpenModelConfig();
          }}
          title="快捷配置模型与 API Key"
          className={`ks-tap group flex w-full items-center ${
            isCompact ? 'justify-center p-2' : 'justify-between gap-2 px-2.5 py-2'
          } rounded-lg border border-line-subtle bg-surface text-left transition-colors hover:border-line-strong`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-info-soft text-info-ink">
              <KeyRound className="h-3.5 w-3.5" />
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-ink">模型与 API Key</div>
                <div className="truncate font-mono text-[10px] text-muted">
                  {activeModelLabel || '点击快捷配置'}
                </div>
              </div>
            )}
          </div>
        </button>

        {/* Dual Theme Toggle */}
        {isCompact ? (
          <button
            type="button"
            onClick={() => onToggleTheme()}
            title={theme === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
            className="ks-tap flex h-8 w-full items-center justify-center rounded-lg border border-line-subtle bg-surface text-ink-2 hover:border-line-strong hover:text-ink"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <div
            role="group"
            aria-label="主题切换"
            className="grid grid-cols-2 gap-1 rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]"
          >
            <button
              type="button"
              onClick={() => onToggleTheme('light')}
              aria-pressed={theme === 'light'}
              className={`ks-tap inline-flex items-center justify-center gap-1.5 rounded-md py-1 font-medium ${
                theme === 'light'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Sun className="h-3 w-3" />
              <span>浅色</span>
            </button>
            <button
              type="button"
              onClick={() => onToggleTheme('dark')}
              aria-pressed={theme === 'dark'}
              className={`ks-tap inline-flex items-center justify-center gap-1.5 rounded-md py-1 font-medium ${
                theme === 'dark'
                  ? 'bg-surface text-ink shadow-2xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <Moon className="h-3 w-3" />
              <span>深色</span>
            </button>
          </div>
        )}

        {/* Authenticated Operator & Logout Controls */}
        {authUsername && onLogout && (
          isCompact ? (
            <button
              type="button"
              onClick={() => onLogout(false)}
              title={`退出登录 (${authUsername})`}
              aria-label="退出登录"
              className="ks-tap flex h-8 w-full items-center justify-center rounded-lg border border-line-subtle bg-surface text-muted transition-colors hover:border-err-line hover:text-err-ink"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          ) : (
            <div className="flex items-center justify-between gap-1.5 rounded-lg border border-line-subtle bg-surface px-2.5 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5" title={`当前已认证账号：${authUsername}`}>
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-ok" />
                <span className="truncate font-mono text-[11.5px] font-medium text-ink">
                  {authUsername}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onLogout(true)}
                  title="注销全部设备的登录会话"
                  aria-label="注销全部设备"
                  className="ks-tap inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-err-soft hover:text-err-ink"
                >
                  <ShieldOff className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onLogout(false)}
                  title="退出当前登录"
                  aria-label="退出登录"
                  className="ks-tap inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-muted transition-colors hover:bg-chip-hover hover:text-ink"
                >
                  <LogOut className="h-3 w-3" />
                  <span>退出</span>
                </button>
              </div>
            </div>
          )
        )}

        {/* Cluster Status / Switcher & Refresh */}
        <div
          className={`flex items-center ${
            isCompact ? 'justify-center py-1' : 'justify-between gap-1.5 rounded-lg bg-well/70 px-2.5 py-1.5'
          }`}
        >
          {!isCompact && (
            <div className="flex min-w-0 flex-1 items-center gap-2" title={BRAND.clusterLabel}>
              <span className="relative flex h-2 w-2 shrink-0">
                {clusterOnline && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    clusterOnline ? 'bg-ok' : 'bg-muted'
                  }`}
                />
              </span>
              {clusters.length > 1 && onChangeCluster ? (
                <select
                  aria-label="侧边栏切换集群"
                  value={activeCluster}
                  onChange={(e) => onChangeCluster(e.target.value)}
                  className="min-w-0 flex-1 cursor-pointer truncate bg-transparent font-mono text-[12px] font-medium text-ink focus:outline-none"
                >
                  {clusters.map((c) => (
                    <option key={c.id} value={c.id} className="bg-surface text-ink">
                      {c.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="truncate font-mono text-[11px] text-ink-2">
                  {BRAND.clusterLabel}
                </span>
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center gap-0.5">
            {!isCompact && onOpenClusterOnboarding && (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenClusterOnboarding('add');
                }}
                title="接入新集群 / 多集群管理"
                aria-label="接入新集群"
                className="ks-tap inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-chart-1"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              title="立即刷新集群监控与会话"
              aria-label="立即刷新集群监控与会话"
              className="ks-tap inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-chart-1' : ''}`} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Left Sidebar Rail */}
      <aside
        className={`hidden h-full shrink-0 border-r border-line-subtle bg-sidebar transition-[width] duration-200 ease-out lg:block ${
          collapsed ? 'w-[60px]' : 'w-[216px]'
        }`}
      >
        {renderRailBody(collapsed)}
      </aside>

      {/* Mobile Top Bar (< lg) */}
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between border-b border-line-subtle bg-nav px-3 backdrop-blur-md lg:hidden">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航菜单"
            className="ks-tap rounded-lg border border-line bg-surface p-1.5 text-ink"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="text-[14px] font-semibold text-ink">{BRAND.name}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenModelConfig}
            aria-label="配置 API Key"
            className="ks-tap rounded-lg border border-line bg-surface p-1.5 text-ink-2"
          >
            <KeyRound className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="搜索"
            className="ks-tap rounded-lg border border-line bg-surface p-1.5 text-ink-2"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onToggleTheme()}
            aria-label="切换主题"
            className="ks-tap rounded-lg border border-line bg-surface p-1.5 text-ink-2"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          {authUsername && onLogout && (
            <button
              type="button"
              onClick={() => onLogout(false)}
              aria-label="退出登录"
              title={`退出登录 (${authUsername})`}
              className="ks-tap rounded-lg border border-line bg-surface p-1.5 text-ink-2 hover:text-err-ink"
            >
              <LogOut className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 flex h-full w-[240px] flex-col border-r border-line bg-sidebar">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="关闭菜单"
              className="absolute right-2.5 top-2.5 z-20 rounded-md p-1 text-muted hover:bg-chip hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
            {renderRailBody(false)}
          </div>
        </div>
      )}
    </>
  );
}
