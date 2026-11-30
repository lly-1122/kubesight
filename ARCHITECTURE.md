# KubeSight 架构说明（ARCHITECTURE）

> 一句话：**KubeSight = 一个 React 单页前端 + Nginx 统一网关**，把「集群监控 / 原生资源浏览 / 告警自动派发 / AI 根因取证 / 人工审批改前改后 Diff」缝在一套界面里；AI 排障能力由 **kagent** 提供，集群读取走 **Headlamp 只读代理**，指标来自 **Prometheus**，而 AI 工具调用的**成本与安全护栏**主要由 **mcp-guard** 与 **alert-dispatcher** 两个 Python 服务兜底。

## 1. 架构图

```mermaid
flowchart LR
  User["浏览器"] --> GW["Nginx 网关 (:80)"]

  subgraph FE["前端 SPA (src/)"]
    UI["React 19 + Tailwind v4"]
  end
  GW -->|"静态资源"| UI

  GW -->|"/api/*"| KC["kagent-controller (:8083)<br/>Agent A2A"]
  GW -->|"/prom/*"| PROM["Prometheus"]
  GW -->|"/headlamp/*"| HL["Headlamp 只读代理"]
  GW -->|"/dispatcher/*"| DISP["alert-dispatcher (:8000)"]

  AM["Alertmanager"] -->|"Webhook /alert"| DISP
  DISP -->|"A2A 唤醒 auto-ops-agent"| KC
  DISP -.->|"可选 Telegram"| TG["Telegram Bot"]

  KC -->|"MCP tools/call"| GUARD["mcp-guard (:8084)"]
  GUARD -->|"截断/限流/熔断/413 后转发"| TOOLS["kagent-tools (MCP Server)"]
  TOOLS --> K8S["Kubernetes API Server"]
  HL -->|"In-Cluster 只读 SA"| K8S
  PROM --> K8S

  subgraph AGENTS["kagent 内的 3 个 SRE Agent"]
    ORC["sre-orchestrator（总控，可委派）"]
    AUTO["auto-ops-agent（告警自愈，带审批）"]
    FIRST["my-first-k8s-agent（交互诊断）"]
  end
  KC --- AGENTS
```

## 2. 组件职责

| 组件 | 目录/清单 | 职责 |
|---|---|---|
| **前端 SPA** | `src/` | 仪表盘、资源台、对话工作台、审批中心、演练沙盒；只做展示与发起，不直接改集群 |
| **Nginx 网关** | `deploy/nginx-configmap.yaml` | 同源反代：`/api→kagent`、`/prom→Prometheus`、`/headlamp→Headlamp`、`/dispatcher→alert-dispatcher` |
| **kagent-controller** | `deploy/kubesight-stack.yaml` | 托管 3 个声明式 Agent，提供 A2A(`message/stream`)，调用 LLM 生成排障动作 |
| **mcp-guard** | `deploy/mcp-guard.yaml` | kagent 与 `kagent-tools` 之间的透明 MCP 代理，**代码级护栏**（见 §4） |
| **alert-dispatcher** | `deploy/alert-dispatcher.yaml` | 接收 Alertmanager webhook→去重→A2A 唤醒 `auto-ops-agent`；`/alerts` 历史；`/drill` 演练沙盒控制器 |
| **Headlamp** | 外部 Helm | 提供 In-Cluster 只读 SA 代理，前端借此原生读取 K8s 资源 |
| **Prometheus** | kube-prometheus-stack | 指标与告警规则来源 |

前端 `src/` 内部分工：`components/`（页面与卡片，如 `OverviewPage`/`ClusterResourcesPage`/`ChatWorkspace`/`ApprovalsPage`/`FaultDrillModal`）、`lib/`（数据与算法：`kagentApi`=A2A/SSE、`k8sProxyApi`=Headlamp 代理、`promCustomApi`/`telemetryApi`=Prom、`taskParser`=事件解析、`reportGenerator`=简报、`approvalDiff`=改前改后 Diff、`truncation`=统一截断口径、`chartCurve`=平滑曲线）、`config/brand.ts`、`types/`。

## 3. 核心数据流

1. **监控**：`OverviewPage` 轮询 `/prom/*` 拿指标 + `/dispatcher/alerts` 拿告警派发记录 → 平滑图表渲染。
2. **资源浏览**：`ClusterResourcesPage` 经 `/headlamp/clusters/main/*` 拉 K8s 列表（15s 轮询，页面隐藏暂停、可 abort、单请求 10s 超时）；详情抽屉按需拉单资源。
3. **AI 排障对话**：前端 `streamA2AMessage` 向 `/api/a2a/<ns>/<agent>/` 发 `message/stream`，SSE 流式回事件；`taskParser` 把事件解析成「思考 / 工具调用 / 审批 / 结论」；**空闲 150s 无数据自动中止**、最长 10 分钟、用户可随时 abort。
4. **告警自愈**：Prometheus 规则命中 → Alertmanager → `POST /dispatcher/alert`（`alert-dispatcher` 去重/限流/清洗）→ A2A 唤醒 `auto-ops-agent` 自动取证 → 需修复时发起 HITL 审批 → 前端审批中心展示 Before/After Diff → 人工放行后执行。
5. **AI 工具调用**：Agent 经 `mcp-guard` 调 `kagent-tools`；护栏在转发前**钳制参数**（`tail_lines`、列表 `limit`）、在响应后**截断/摘要**，超限/失败按策略熔断。

## 4. 三层护栏机制

| 层 | 位置 | 关键约束 |
|---|---|---|
| ① Agent 纪律层 | `kubesight-stack.yaml` 的 `systemMessage` | 并行取证、`tail_lines<=50`、`≤220/200 字`极简输出、失败不盲试、收到 `[已截断]/[熔断保护]/[护栏拦截]` 立即收敛 |
| ② 代码护栏层 | `mcp-guard.yaml` | 标准：单条 **4000 字** / 只读 **8 次/60s** / tail **50**；深排：**16000 字 / 18 次/300 行**（带 TTL 自动回落）；多段 **聚合上限=单条×2**；`structuredContent`/压缩/解析失败**硬截断兜底**；**失败熔断 2 次/90s（读+写都算）**；请求体 **>64KB→413**；去 `Accept-Encoding` 防 gzip 绕过；上游异常→**502 优雅返回** |
| ③ 前端约束层 | `src/lib/*` | A2A 超时(8s)/流空闲(150s)/最长(10min)+watchdog；快照 `managedFields` 清理、部分失败 `degraded` 提示；工具参数/返回/报告摘要统一截断（`truncation.ts`）；写操作一律 HITL |
| 旁路 | `alert-dispatcher.yaml` | webhook HMAC 鉴权(可选)+限流；回填字段长度/控制字符清洗；`/drill/trigger` 按 IP 限流(默认 10/分)；后台任务有限退避重试+结构化日志；`/alerts` 回填非阻塞 |

## 5. 常用排障命令

```bash
# 组件健康
kubectl -n kagent get pods
kubectl -n kagent logs deploy/kagent-mcp-guard   --tail=200
kubectl -n kagent logs deploy/alert-dispatcher   --tail=200
kubectl -n kagent get agents,modelconfigs

# mcp-guard 运行态（护栏上限 / 当前模式）
kubectl -n kagent port-forward svc/kagent-mcp-guard 18084:8084 &
curl -s http://127.0.0.1:18084/healthz ; echo
curl -s http://127.0.0.1:18084/guard/status
# 切深排模式(15m 后自动回落)：POST /guard/mode {"mode":"deep","ttlMinutes":15}

# alert-dispatcher
kubectl -n kagent port-forward svc/alert-dispatcher 18000:8000 &
curl -s http://127.0.0.1:18000/alerts | head -c 400
curl -s http://127.0.0.1:18000/drill/status
# 演练注入(CrashLoopBackOff) / 复位：POST /drill/trigger {"action":"crash_loop"|"reset"}

# 直接问 Agent（A2A）
curl -s -XPOST http://127.0.0.1:8083/api/a2a/kagent/sre-orchestrator/ \
  -H 'Content-Type: application/json' -H 'X-User-Id: admin@kagent.dev' \
  -d '{"jsonrpc":"2.0","id":"1","method":"message/send","params":{"message":{"role":"user","parts":[{"kind":"text","text":"检查集群异常"}]}}}'

# Prometheus 快查
kubectl -n monitoring port-forward svc/kube-prom-kube-prometheus-prometheus 9090 &
# 查询示例：sum(rate(container_cpu_usage_seconds_total[1m])) by (namespace)
```

## 6. 部署与验证

- 全栈一键部署见 `deploy/install.sh`；详细步骤见 `docs/DEPLOYMENT.md`。
- 前端：`npm ci && npm run build`（产物 `dist/`），单测 `npm test`。
- 部署护栏回归：`python -m unittest discover -s tests -p "test_deploy_*.py" -v`（详见 README「部署清单护栏测试」）。
- 改了 `mcp-guard.yaml` / `alert-dispatcher.yaml` 等 ConfigMap 后必须 `kubectl -n kagent rollout restart deploy/<name>` 才生效（ConfigMap 不会热加载进运行进程）。
