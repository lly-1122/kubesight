# KubeSight v1.0

**轻量云原生 Kubernetes 监控、原生资源管理与 AI 智能排障工作台**

KubeSight 基于 **kagent (CNCF Sandbox)** + **Prometheus** + **Headlamp K8s Proxy** 深度融合构建，把集群实时监控、原生资源浏览器、告警自动派发、AI 根因取证、人工审批门控（HITL）与标准《K8s 故障处置简报》整合到同一套极简深浅双主题界面中。

> 详细部署步骤与生产镜像发布请阅读：[完整部署指南（docs/DEPLOYMENT.md）](./docs/DEPLOYMENT.md)

---

## 核心特性

- **动态监控仪表盘 (`#/overview`)**
  - 节点 CPU / 内存 / 磁盘圆环水位计、Pod 状态分布环形图、命名空间负载密度条、Top 5 资源热点 Pod。
  - `15m / 1h / 6h` 双序列平滑面积趋势图（Fritsch-Carlson 单调三次贝塞尔曲线，圆润无过冲），支持悬停联动读数与右上角图例**独立开关单条曲线**。
  - 实时告警 + AI 自动排障联动记录，悬停任一异常 Pod 可一键拉起 AI 诊断。
- **原生融合集群资源台 (`#/cluster`)**
  - 直连 Headlamp 集群内认证代理（`/headlamp/clusters/main/...`），原生渲染 `Pods` / `Deployments` / `Nodes` / `Services & Ingress` / `Events` / `Namespaces`，**0ms 无白屏切换**。
  - 内置容器实时日志查看、YAML/JSON 配置抽屉、以及一键 **「AI 诊断」** 与 Headlamp 原版跳转。
- **AI 排障工作台与耗时透明 (`#/chat`)**
  - 预置 `SRE 总控编排`、`自动排障与自愈`、`交互式排障助手` 三个精简并行取证智能体。
  - 每一轮对话自动展示 **模型思考 + 工具调用耗时**（自动剔除人工审批等待时间）与流式实时秒表。
  - 抗刷屏结构化摘要卡片（3 秒看懂结论、根因与建议，原始长文按需展开）。
  - 一键生成并复制/下载脱敏（`[REDACTED]`）的 300 字以内 **《K8s 故障处置简报》**。
- **人工审批门控 & 故障演练沙盒 (`#/approvals`)**
  - 所有写操作（`patch` / `apply` / `delete`）强制挂起等待人工确认，支持批量同意/拒绝与理由回传。
  - 内置 **故障演练沙盒**（RBAC 严格隔离于 `biz-test/demo-biz`），可一键注入错误镜像或 `CrashLoopBackOff`，端到端验证 `告警 -> AI 自动取证 -> 审批 -> 自愈` 全闭环。
- **界面内快捷配置模型与 API Key**
  - 左侧栏底部内置「模型与 API Key」弹窗，一键切换 DeepSeek、硅基流动、通义千问、OpenAI、Claude、Gemini 或本地 Ollama，直写 Kubernetes `Secret` 与 `ModelConfig` 即时生效。
- **极简深浅双主题**
  - 左侧可折叠一体化导航栏 + `Ctrl + K` 全局搜索面板，支持浅色 / 深色无闪烁切换。

---

## 系统架构

```mermaid
flowchart LR
  User["浏览器 / 移动端"] --> Nginx["KubeSight Nginx 网关 (:80)"]
  Nginx -->|"静态 SPA"| UI["React 19 + Tailwind v4 + SVG Charts"]
  Nginx -->|"/api/*"| Kagent["kagent-controller (:8083)"]
  Nginx -->|"/prom/*"| Prom["Prometheus (:9090)"]
  Nginx -->|"/headlamp/*"| Headlamp["Headlamp Server (只读 SA 代理)"]
  Nginx -->|"/dispatcher/*"| Disp["alert-dispatcher (:8000)"]

  Prom -->|"Business.* 告警"| AM["Alertmanager"]
  AM -->|"Webhook /alert"| Disp
  Disp -->|"A2A 唤醒自动排障"| Kagent
  Disp -.->|"可选通知"| TG["Telegram Bot"]
  Kagent -->|"MCP 只读取证 / 审批写操作"| K8s["Kubernetes API Server"]
  Headlamp -->|"In-Cluster Proxy"| K8s
```

---

## 目录结构

```text
kubesight-ui/
├── src/                         # 前端源码 (React 19 + TypeScript + Tailwind CSS v4)
│   ├── components/              # 仪表盘图表、原生集群资源页、对话工作台、审批中心、演练沙盒等
│   ├── config/brand.ts          # 品牌名称、Agent 角色配置、默认简报 Prompt
│   ├── lib/                     # kagent A2A、Prometheus、Headlamp Proxy、平滑曲线、耗时解析等
│   └── types/                   # TypeScript 类型定义
├── tests/                       # Node 原生单元测试（37 个用例）
├── deploy/                      # 完整 Kubernetes 部署清单与自动化脚本
│   ├── install.sh               # K3s / K8s 一键全栈部署脚本
│   ├── quick-sync.ps1           # Windows 开发机一键测试、构建与热同步脚本
│   ├── kube-prom-values.yaml    # kube-prometheus-stack Helm 参数（含 Alertmanager Webhook）
│   ├── prometheus-rules.yaml    # 业务 Pod 异常告警规则（CrashLoopBackOff / OOMKilled）
│   ├── alert-dispatcher.yaml    # 告警派发器 & 故障演练控制器（ConfigMap + Deployment + Service）
│   ├── demo-biz-sandbox.yaml    # 可选演练沙盒工作负载（biz-test/demo-biz）
│   ├── kubesight-stack.yaml     # RBAC、3 个 SRE 智能体、UI Service 与 Traefik Ingress
│   ├── nginx-configmap.yaml     # KubeSight 统一反向代理网关配置
│   └── kubesight-ui-deployment.yaml # 独立容器镜像部署清单（多节点生产集群推荐）
├── docs/
│   └── DEPLOYMENT.md            # 完整部署与运维指南
├── Dockerfile                   # 多阶段前端容器镜像构建文件
├── .env.example                 # 本地开发代理环境变量示例
└── LICENSE                      # MIT License
```

---

## 快速开始

### 1. K3s 单节点一键部署（最快）

在已安装 `k3s`（及 `helm`）的 Linux 节点上克隆仓库后执行：

```bash
git clone <你的仓库地址> kubesight
cd kubesight

# 构建前端静态产物（若节点已装 Node.js 22+ 可跳过，install.sh 会自动构建）
npm ci && npm run build

# 一键部署全栈组件（LLM_API_KEY 可选，也可部署后在网页左下角直接填写）
LLM_API_KEY="sk-your-api-key" \
LLM_BASE_URL="https://api.deepseek.com/v1" \
LLM_MODEL="deepseek-chat" \
sudo -E bash deploy/install.sh
```

部署完成后，浏览器访问 `http://<节点IP>/` 即可使用。

### 2. Docker 镜像构建（多节点 / 生产集群）

```bash
docker build -t <your-registry>/kubesight-ui:v1.0 .
docker push <your-registry>/kubesight-ui:v1.0
```

随后修改 [deploy/kubesight-ui-deployment.yaml](./deploy/kubesight-ui-deployment.yaml) 中的镜像地址并应用清单，详细步骤见 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。

### 3. 本地开发与测试

```bash
cp .env.example .env.local
# 编辑 .env.local，将 VITE_PROXY_TARGET 指向已部署 KubeSight 的集群地址

npm ci
npm test      # 运行单元测试
npm run lint  # 运行 oxlint 代码检查
npm run dev   # 启动 Vite 热更新开发服务 (http://localhost:5173)
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
