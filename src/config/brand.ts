export interface AgentProfile {
  displayName: string;
  roleTag: string;
  shortDesc: string;
  suggestedPrompts: string[];
}

function resolveClusterLabel(): string {
  const configured = import.meta.env?.VITE_CLUSTER_LABEL?.trim();
  if (configured) return configured;
  if (typeof window !== 'undefined' && window.location?.hostname) {
    return `K8s · ${window.location.hostname}`;
  }
  return 'Kubernetes Cluster';
}

/**
 * 个人品牌与界面基础配置（后续想改名只需修改此处，或通过 .env 设置 VITE_CLUSTER_LABEL）
 */
export const BRAND = {
  name: 'KubeSight',
  subtitle: '轻量监控与排障台',
  version: 'v1.0',
  clusterLabel: resolveClusterLabel(),
  defaultUserId: 'admin@kagent.dev',
  defaultAgentName: 'sre-orchestrator',
} as const;

export const DEFAULT_INCIDENT_REPORT_PROMPT = `请根据本次完整会话记录（含工具调用和审批记录），生成一份简明扼要的《K8s 故障处置简报》。

要求：
1. 严格基于会话事实，未记录的信息写“未记录”，严禁编造。
2. 隐藏任何 Key、Token、密码，用 \`[REDACTED]\` 替代。
3. 不粘贴大段原始日志或 JSON，全文控制在 300 字以内，直接输出 Markdown，不要闲聊。

按以下 5 项输出：
- **故障对象**：命名空间 / 工作负载 / Pod
- **异常与根因**：一句话说明现象、最关键的 1 条报错证据及直接原因
- **处置与审批**：执行了什么修复操作及人工审批结果（无修改则写“仅只读排查”）
- **当前状态**：已恢复 / 待人工审批 / 仍异常（附复查结果）
- **后续建议**：1 句最关键的防复发建议`;

export const AGENT_PROFILES: Record<string, AgentProfile> = {
  'sre-orchestrator': {
    displayName: 'SRE 总控编排',
    roleTag: '总控调度',
    shortDesc: '对话式全局排障与团队协调：优先只读取证，确认根因后安全委派修复智能体执行审批。',
    suggestedPrompts: [
      '全面巡检当前集群节点、核心组件及业务命名空间健康状况',
      '排查 biz-test 命名空间下的 Pod、Deployment 与最近异常事件',
      '检查最近 1 小时内所有命名空间的 Warning 事件与容器重启情况',
    ],
  },
  'auto-ops-agent': {
    displayName: '自动排障与自愈',
    roleTag: '告警自愈',
    shortDesc: '事件驱动诊断引擎：联动 Prometheus 告警自动多维取证、定位根因，并经人工审批后完成止损。',
    suggestedPrompts: [
      '分析当前集群所有活跃告警，给出根因与止损建议',
      '检查 biz-test 命名空间历史发布版本，确认是否存在配置漂移',
      '检查 kagent 命名空间所有服务状态与日志是否健康',
    ],
  },
  'my-first-k8s-agent': {
    displayName: '交互式排障助手',
    roleTag: '交互诊断',
    shortDesc: '直接面向日常排查的 K8s 专家：查资源、看日志、追事件，并支持在审批门控下直接执行修复。',
    suggestedPrompts: [
      '查询集群节点运行状况、CPU 与内存水位详情',
      '列出所有命名空间中非 Running 状态的 Pod 及原因',
      '查看 monitoring 命名空间告警规则与 Prometheus 状态',
    ],
  },
};

export interface QuickActionPreset {
  id: string;
  title: string;
  subtitle: string;
  agentName: string;
  prompt: string;
  tag: string;
}

export const QUICK_DIAGNOSTICS: QuickActionPreset[] = [
  {
    id: 'cluster-health',
    title: '集群全面巡检',
    subtitle: '节点水位与异常 Pod',
    agentName: 'my-first-k8s-agent',
    tag: '巡检',
    prompt: '请帮我做一次集群全面体检：检查所有节点 Ready 状态与 CPU/内存资源水位、kube-system 核心组件、以及所有命名空间中是否存在非 Running/Ready 的 Pod 或最近 Warning 事件。',
  },
  {
    id: 'biz-test-check',
    title: 'biz-test 核查',
    subtitle: '排查示例业务与事件',
    agentName: 'sre-orchestrator',
    tag: '业务',
    prompt: '请检查 biz-test 命名空间中所有 Deployment、ReplicaSet、Pod、Service 和近期事件，确认业务是否健康运行；如有异常请定位根因并给出处置建议。',
  },
  {
    id: 'kagent-self-check',
    title: '控制面自检',
    subtitle: '检查智能体与工具服务',
    agentName: 'my-first-k8s-agent',
    tag: '平台',
    prompt: '请检查 kagent 命名空间下所有 Pod 的运行状况与最近事件，确认 alert-dispatcher、kagent-tools 和各 Agent 状态是否正常。',
  },
  {
    id: 'alert-triage',
    title: 'Warning 风险梳理',
    subtitle: '汇总近期重启与异常事件',
    agentName: 'auto-ops-agent',
    tag: '风险',
    prompt: '请排查全集群最近出现的 Warning 级别事件以及容器重启记录，按严重程度汇总异常摘要和潜在风险，如无需改动请仅输出只读巡检报告。',
  },
];

export const WRITE_TOOLS = new Set([
  'k8s_patch_resource',
  'k8s_apply_manifest',
  'k8s_delete_resource',
  'k8s_create_resource',
  'k8s_scale_deployment',
  'k8s_rollout_restart',
]);

export const SYSTEM_NOISE_ALERTS = new Set([
  'Watchdog',
  'KubeProxyDown',
  'KubeSchedulerDown',
  'KubeControllerManagerDown',
  'KubeEtcdDown',
]);

export function getAgentProfile(name: string): AgentProfile {
  return (
    AGENT_PROFILES[name] ?? {
      displayName: name,
      roleTag: '运维智能体',
      shortDesc: 'Kubernetes 智能运维与诊断助手',
      suggestedPrompts: [
        '查询当前集群节点与所有命名空间 Pod 状态',
        '列出最近 30 分钟内的 Warning 事件',
      ],
    }
  );
}
