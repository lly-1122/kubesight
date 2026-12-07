import {
  Activity,
  Bell,
  Bot,
  Boxes,
  Code2,
  CornerDownLeft,
  FlaskConical,
  KeyRound,
  MessageSquare,
  Moon,
  Radio,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Shield,
  ShieldAlert,
  Sparkles,
  Sun,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { QUICK_DIAGNOSTICS, getAgentProfile } from '@/config/brand';
import { extractAgentRef } from '@/lib/taskParser';
import type { ThemeMode } from '@/lib/theme';
import type { AgentResponse, Session } from '@/types/kagent';
import type { NavTab } from './SideNav';

interface CommandItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  icon: typeof Activity;
  keywords: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  theme: ThemeMode;
  onToggleTheme: (next?: ThemeMode) => void;
  agents: AgentResponse[];
  sessions: Session[];
  pendingSessionIds: Set<string>;
  getSessionTitle: (session: Session) => string;
  onChangeTab: (tab: NavTab) => void;
  onOpenAgentChat: (agent: AgentResponse) => void;
  onOpenSession: (session: Session) => void;
  onQuickDiagnose: (agentName: string, prompt: string, title?: string) => void;
  onRefresh: () => void;
  onOpenModelConfig: () => void;
  onOpenFaultDrill: () => void;
  onOpenClusterOnboarding?: () => void;
  onOpenCommandCenter?: () => void;
}

export function CommandPalette({
  open,
  onClose,
  theme,
  onToggleTheme,
  agents,
  sessions,
  pendingSessionIds,
  getSessionTitle,
  onChangeTab,
  onOpenAgentChat,
  onOpenSession,
  onQuickDiagnose,
  onRefresh,
  onOpenModelConfig,
  onOpenFaultDrill,
  onOpenClusterOnboarding,
  onOpenCommandCenter,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: 'nav-overview',
        group: '视图与外观',
        title: '监控仪表盘',
        subtitle: '查看资源圆环、时序趋势图、Pod 热点与实时告警',
        icon: Activity,
        keywords: 'overview dashboard 总览 监控 仪表盘 首页',
        onSelect: () => onChangeTab('overview'),
      },
      {
        id: 'nav-alerts',
        group: '视图与外观',
        title: '告警中心与多路径通知',
        subtitle: '认领/静默告警、配置钉钉/企微/飞书/邮件/Telegram 多渠道通知与模板',
        icon: Bell,
        keywords: 'alerts silence dingtalk wecom feishu email webhook 告警 静默 屏蔽 钉钉 企微 飞书 邮件 渠道 通知',
        onSelect: () => onChangeTab('alerts'),
      },
      {
        id: 'nav-metrics',
        group: '视图与外观',
        title: '指标查询与服务自动发现',
        subtitle: 'PromQL 表达式调试台、查询历史与按 Job 自动发现 Exporter 监控页',
        icon: Code2,
        keywords: 'metrics promql query history service exporter 指标 查询 表达式 历史 服务 自动发现',
        onSelect: () => onChangeTab('metrics'),
      },
      {
        id: 'nav-logs',
        group: '视图与外观',
        title: '日志洞察 (Log Insights)',
        subtitle: '分面排行、请求状态趋势图、双降噪筛选与结构化 JSON 日志检索',
        icon: ScrollText,
        keywords: 'logs insights nginx victorialogs logsql facet 日志 洞察 检索 流量 分面 趋势',
        onSelect: () => onChangeTab('logs'),
      },
      ...(onOpenCommandCenter
        ? [
            {
              id: 'action-command-center',
              group: '视图与外观',
              title: '进入监控指挥中心大屏',
              subtitle: '全屏暗色态势大屏：综合健康度评分、实时告警流与 24h 投递统计',
              badge: '大屏',
              icon: Radio,
              keywords: 'command center noc screen fullscreen 监控 指挥中心 大屏 全屏 态势',
              onSelect: onOpenCommandCenter,
            },
          ]
        : []),
      {
        id: 'nav-chat',
        group: '视图与外观',
        title: '对话排障',
        subtitle: '进入多智能体交互诊断与简报导出工作台',
        icon: MessageSquare,
        keywords: 'chat conversation 对话 排障 简报',
        onSelect: () => onChangeTab('chat'),
      },
      {
        id: 'nav-cluster',
        group: '视图与外观',
        title: '集群资源 (Headlamp)',
        subtitle: '浏览 Pod、Deployment、节点、事件并与 AI 联动诊断',
        icon: Boxes,
        keywords: 'cluster headlamp kubernetes k8s pods deployments 集群 资源 管理',
        onSelect: () => onChangeTab('cluster'),
      },
      {
        id: 'nav-approvals',
        group: '视图与外观',
        title: '审批中心',
        subtitle: '集中处理集群写操作审批工单',
        badge: pendingSessionIds.size > 0 ? `${pendingSessionIds.size} 待处理` : undefined,
        icon: ShieldAlert,
        keywords: 'approvals hitl 审批 工单',
        onSelect: () => onChangeTab('approvals'),
      },
      {
        id: 'nav-security',
        group: '视图与外观',
        title: '安全研判 · AegisOps 联动',
        subtitle: '一键启停 AegisOps 引擎、捕获网关攻击与 AI 自动研判',
        icon: Shield,
        keywords: 'security aegisops secops attack triage 安全 研判 攻击 御枢',
        onSelect: () => onChangeTab('security'),
      },
      {
        id: 'action-fault-drill',
        group: '视图与外观',
        title: '打开故障演练沙盒 (biz-test)',
        subtitle: '一键注入演练故障，完整测试 AI 自动排查、人工审批与自愈回滚',
        badge: '演练',
        icon: FlaskConical,
        keywords: 'drill chaos fault test 故障 演练 测试 审批 自愈 回滚',
        onSelect: onOpenFaultDrill,
      },
      ...(onOpenClusterOnboarding
        ? [
            {
              id: 'action-cluster-onboarding',
              group: '视图与外观',
              title: '接入新集群 / 多集群管理',
              subtitle: '生成 DaemonSet 全节点监控一键接入命令，或管理已接入集群',
              badge: '多集群',
              icon: Server,
              keywords: 'cluster onboard import k3d kubeconfig multi 接入 集群 多集群 添加 导入',
              onSelect: onOpenClusterOnboarding,
            },
          ]
        : []),
      {
        id: 'action-model-config',
        group: '视图与外观',
        title: '设置大模型与 API Key',
        subtitle: '一键切换 DeepSeek / OpenAI / 通义千问 / Claude 或轮换密钥',
        icon: KeyRound,
        keywords: 'apikey key token model llm openai deepseek 密钥 模型 设置 配置',
        onSelect: onOpenModelConfig,
      },
      {
        id: 'action-theme',
        group: '视图与外观',
        title: theme === 'dark' ? '切换为浅色（白色）主题' : '切换为深色（黑色）主题',
        subtitle: `当前：${theme === 'dark' ? '深色石墨主题' : '浅色极简主题'}`,
        icon: theme === 'dark' ? Sun : Moon,
        keywords: 'theme light dark white black 主题 浅色 深色 白色 黑色 夜间 日间',
        onSelect: () => onToggleTheme(),
      },
      {
        id: 'action-refresh',
        group: '视图与外观',
        title: '立即刷新监控指标与会话',
        subtitle: '同步最新 Prometheus 时序曲线与审批状态',
        icon: RefreshCw,
        keywords: 'refresh reload sync 刷新 同步',
        onSelect: onRefresh,
      },
    ];

    for (const ag of agents) {
      const { name } = extractAgentRef(ag);
      const prof = getAgentProfile(name);
      list.push({
        id: `agent-${ag.id}`,
        group: '智能体新对话',
        title: `与「${prof.displayName}」新建对话`,
        subtitle: name,
        badge: prof.roleTag,
        icon: Bot,
        keywords: `${prof.displayName} ${name} ${prof.roleTag} agent`,
        onSelect: () => onOpenAgentChat(ag),
      });
    }

    for (const preset of QUICK_DIAGNOSTICS) {
      list.push({
        id: `quick-${preset.id}`,
        group: '快捷排障指令',
        title: preset.title,
        subtitle: preset.subtitle,
        badge: preset.tag,
        icon: Zap,
        keywords: `${preset.title} ${preset.subtitle} ${preset.tag} ${preset.agentName}`,
        onSelect: () => onQuickDiagnose(preset.agentName, preset.prompt, preset.title),
      });
    }

    for (const sess of sessions.filter((s) => s.source !== 'agent').slice(0, 12)) {
      const title = getSessionTitle(sess);
      const isPending = pendingSessionIds.has(sess.id);
      list.push({
        id: `sess-${sess.id}`,
        group: '最近会话',
        title,
        badge: isPending ? '待审批' : undefined,
        icon: Sparkles,
        keywords: `${title} ${sess.name} session 会话`,
        onSelect: () => onOpenSession(sess),
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        (it.subtitle && it.subtitle.toLowerCase().includes(q)) ||
        it.keywords.toLowerCase().includes(q),
    );
  }, [
    agents,
    getSessionTitle,
    onChangeTab,
    onOpenAgentChat,
    onOpenClusterOnboarding,
    onOpenCommandCenter,
    onOpenFaultDrill,
    onOpenModelConfig,
    onOpenSession,
    onQuickDiagnose,
    onRefresh,
    onToggleTheme,
    pendingSessionIds,
    query,
    sessions,
    theme,
  ]);

  const safeIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1);

  if (!open) return null;

  const grouped = items.reduce<
    Array<{ group: string; entries: Array<{ item: CommandItem; flatIdx: number }> }>
  >((acc, item, flatIdx) => {
    let bucket = acc.find((g) => g.group === item.group);
    if (!bucket) {
      bucket = { group: item.group, entries: [] };
      acc.push(bucket);
    }
    bucket.entries.push({ item, flatIdx });
    return acc;
  }, []);

  const runItem = (item: CommandItem) => {
    setQuery('');
    setSelectedIndex(0);
    onClose();
    item.onSelect();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setQuery('');
          setSelectedIndex(0);
          onClose();
        }
      }}
    >
      <div className="ks-modal-panel w-full max-w-[580px] overflow-hidden rounded-xl border border-line bg-elevated">
        <div className="flex items-center gap-2.5 border-b border-line-subtle px-3.5 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                setQuery('');
                setSelectedIndex(0);
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) =>
                  items.length ? (i - 1 + items.length) % items.length : 0,
                );
              } else if (e.key === 'Enter' && items[safeIndex]) {
                e.preventDefault();
                runItem(items[safeIndex]);
              }
            }}
            placeholder="搜索智能体、会话、快捷巡检或切换主题..."
            className="w-full bg-transparent text-[13.5px] text-ink placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded border border-line-subtle bg-well px-1.5 py-0.5 font-mono text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {grouped.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-muted">
              未找到匹配的命令或会话
            </div>
          ) : (
            grouped.map((g) => (
              <div key={g.group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1 text-[10.5px] font-medium text-muted">
                  {g.group}
                </div>
                <div className="space-y-0.5">
                  {g.entries.map(({ item, flatIdx }) => {
                    const Icon = item.icon;
                    const active = flatIdx === safeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setSelectedIndex(flatIdx)}
                        onClick={() => runItem(item)}
                        className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'bg-chip-active text-ink'
                            : 'text-ink-2 hover:bg-chip hover:text-ink'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Icon className="h-3.5 w-3.5 shrink-0 text-muted" />
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-medium">{item.title}</div>
                            {item.subtitle && (
                              <div className="truncate text-[11px] text-muted">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {item.badge && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                item.badge.includes('待')
                                  ? 'bg-warn-soft text-warn-ink'
                                  : 'bg-chip text-muted'
                              }`}
                            >
                              {item.badge}
                            </span>
                          )}
                          {active && <CornerDownLeft className="h-3 w-3 text-muted" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
