# KubeSight v1.1

**轻量云原生 Kubernetes 监控、原生资源管理与 AI 智能排障工作台**

KubeSight 基于 **kagent (CNCF Sandbox)** + **Prometheus** + **Headlamp K8s Proxy** 深度融合构建，把集群实时监控、原生资源浏览器、告警自动派发、AI 根因取证、审批改前/改后 Diff 门控（HITL）与标准《K8s 故障处置简报》整合到同一套极简深浅双主题界面中。

> 详细部署步骤与生产镜像发布请阅读：[完整部署指南（docs/DEPLOYMENT.md）](./docs/DEPLOYMENT.md) ｜ [更新日志（CHANGELOG.md）](./CHANGELOG.md)

---

## 核心特性

- **动态监控仪表盘 (`#/overview`)**
  - 节点 CPU / 内存 / 磁盘圆环水位计、Pod 状态分布环形图、命名空间负载密度条、Top 5 资源热点 Pod。
  - `15m / 1h / 6h` 双序列平滑面积趋势图（Fritsch-Carlson 单调三次贝塞尔曲线，圆润无过冲），支持悬停联动读数与右上角图例**独立开关单条曲线**。
  - 实时告警 + AI 自动排障联动记录，悬停任一异常 Pod 可一键拉起 AI 诊断。
- **原生融合集群资源台 (`#/cluster`)**
  - 直连 Headlamp 集群内认证代理（`/headlamp/clusters/main/...`），原生渲染 `Pods` / `Deployments` / `StatefulSets` / `CronJobs` / `PVC 存储` / `ConfigMaps` / `Nodes` / `Services & Ingress` / `Events` / `Namespaces`，**0ms 无白屏切换**。
  - **增强日志抽屉**：支持切换上次崩溃容器日志（`--previous`）、关键词搜索高亮、`ERROR / WARN` 级别过滤与 `Auto-tail` 实时追尾刷新。
  - **单资源历史趋势**：Pod / Deployment / StatefulSet 抽屉内嵌 Prometheus 近 `15m / 1h / 6h` CPU 与内存平滑曲线。
  - **YAML / JSON 高亮配置 & 安全快捷操作**：配置抽屉支持语法高亮 YAML 与 JSON 一键切换；支持重启工作负载、调整副本数、删除异常 Pod 等快捷动作（一键生成精确指令交给 AI 走人工审批门控）。
- **AI 排障工作台与耗时透明 (`#/chat`)**
  - 预置 `SRE 总控编排`、`自动排障与自愈`、`交互式排障助手` 三个精简并行取证智能体。
  - 每一轮对话自动展示 **模型思考 + 工具调用耗时**（自动剔除人工审批等待时间）与流式实时秒表。
  - 抗刷屏结构化摘要卡片（3 秒看懂结论、根因与建议，原始长文按需展开）。
  - 一键生成并复制/下载脱敏（`[REDACTED]`）的 300 字以内 **《K8s 故障处置简报》**。
- **人工审批门控、Diff 对比 & 实时提醒 (`#/approvals`)**
  - 所有写操作（`patch` / `apply` / `delete` / `scale` / `restart`）强制挂起等待人工确认，审批卡片自动拉取线上资源状态并高亮展示 **改前 → 改后（Before → After）字段与行级 Diff 对比**。
  - 支持批量同意/拒绝与理由回传；新告警或新待审批到达时右上角弹出非侵入式 **实时 Toast 提醒**（支持一键直达审批中心）。
  - 告警自动排障记录支持 `alert-dispatcher` 重启后自动从 kagent 会话历史回填，不丢记录。
  - 内置 **故障演练沙盒**（RBAC 严格隔离于 `biz-test/demo-biz`），可一键注入错误镜像或 `CrashLoopBackOff`，端到端验证 `告警 -> AI 自动取证 -> 审批 -> 自愈` 全闭环。
- **界面内快捷配置模型与 API Key**
  - 左侧栏底部内置「模型与 API Key」弹窗，一键切换 DeepSeek、硅基流动、通义千问、OpenAI、Claude、Gemini 或本地 Ollama，直写 Kubernetes `Secret` 与 `ModelConfig` 即时生效。
- **极简深浅双主题 & 离线可变字体**
  - 左侧可折叠一体化导航栏 + `Ctrl + K` 全局搜索面板，内置离线 `Plus Jakarta Sans Variable` 与 `JetBrains Mono Variable` 字体，支持浅色 / 深色无闪烁切换。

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
├── tests/                       # Node 单元测试 + 部署护栏测试（mcp-guard / alert-dispatcher）
├── deploy/                      # 完整 Kubernetes 部署清单与自动化脚本
│   ├── install.sh               # K3s / K8s 一键全栈部署脚本（支持无 Key 占位启动）
│   ├── quick-sync.ps1           # Windows 开发机一键测试、构建与热同步脚本
│   ├── kube-prom-values.yaml    # kube-prometheus-stack Helm 参数（含 Alertmanager Webhook）
│   ├── prometheus-rules.yaml    # 业务 Pod 异常告警规则（CrashLoopBackOff / OOMKilled）
│   ├── alert-dispatcher.yaml    # 告警派发器 & 故障演练控制器（含重启自动回填）
│   ├── demo-biz-sandbox.yaml    # 可选演练沙盒工作负载（biz-test/demo-biz）
│   ├── kubesight-stack.yaml     # RBAC、3 个 SRE 智能体、UI Service 与 Traefik Ingress
│   ├── nginx-configmap.yaml     # KubeSight 统一反向代理网关配置
│   └── kubesight-ui-deployment.yaml # 独立容器镜像部署清单（多节点生产集群推荐）
├── docs/
│   └── DEPLOYMENT.md            # 完整部署与运维指南
├── Dockerfile                   # 多阶段前端容器镜像构建文件
├── .dockerignore                # Docker 构建忽略规则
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
docker build -t <your-registry>/kubesight-ui:v1.1 .
docker push <your-registry>/kubesight-ui:v1.1
```

随后修改 [deploy/kubesight-ui-deployment.yaml](./deploy/kubesight-ui-deployment.yaml) 中的镜像地址并应用清单，详细步骤见 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。

### 3. 本地开发与测试

```bash
cp .env.example .env.local
# 编辑 .env.local，将 VITE_PROXY_TARGET 指向已部署 KubeSight 的集群地址

npm ci
npm test      # 运行前端单元测试（node --test tests/*.test.ts）
npm run lint  # 运行 oxlint 代码检查
npm run dev   # 启动 Vite 热更新开发服务 (http://localhost:5173)
```

#### 部署清单护栏测试（mcp-guard / alert-dispatcher）

纯逻辑单测，**无需集群**；仅需 Python 3 + PyYAML（`pip install pyyaml`，与 `tests/test_mcp_guard.py` 一致）：

```bash
pip install pyyaml
python -m unittest discover -s tests -p "test_deploy_*.py" -v
# 或直接：
python tests/test_deploy_hardening.py
```

- `tests/test_deploy_hardening.py` 覆盖：`mcp-guard.yaml` 的请求体 **413** 上限、多段 content **聚合截断**、**structuredContent 兜底**、**写工具失败熔断**；`alert-dispatcher.yaml` 的**回填字段清洗**（长度+去控制字符）、**`/drill/trigger` 限流**。
- 前端逻辑单测：`npm test`（等价 `node --test tests/*.test.ts`）。
- 既有 `tests/test_mcp_guard.py` 覆盖 mcp-guard 的截断/限流/熔断/深排模式等核心行为。

#### 前端 E2E 巡检（Playwright 一键回归）

`tests/e2e-smoke.mjs` 常驻巡检脚本：加载**目标站点的真实部署静态资源**，并在浏览器网络层 **mock 全部后端 API**（`/auth /api /prom /dispatcher /guard /headlamp`），因此**无需登录**即可验证真实产物的字体、布局与交互，并能确定性注入错误/历史/超时等场景。

```bash
npm run test:e2e                                        # 默认目标 http://192.168.1.150
E2E_BASE_URL=http://localhost:4173 npm run test:e2e     # 指向本地 vite preview
E2E_CHROME=/path/to/chrome npm run test:e2e             # 指定 Chrome 可执行文件
```

覆盖项：`#/overview`、`#/chat`、`#/cluster`、`#/approvals` 四页在 `1440×900` / `1280×720` 下渲染正常、`console.error`/`pageerror` 为 0、无页面级横向滚动、字体统一且无外网字体请求；仪表盘「命名空间负载分布」无裁切；对话「问答/告警」切换；集群 10 个英文 Tab 单行、ConfigMap 详情 YAML/JSON 切换、403 黄色降级条、Events `24h` 历史切换与徽章同步；接口挂起 8s 超时恢复且轮询不卡死。逐项输出 PASS/FAIL，任一失败退出码为 1。失败截图写入系统临时目录（不落仓库）。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
