# KubeSight v1.4.0

**轻量云原生多集群 Kubernetes 监控、结构化日志洞察、多渠道告警、指标探索、原生资源管理、安全研判与 AI 智能排障工作台**

KubeSight 基于 **kagent (CNCF Sandbox)** + **Prometheus / Alertmanager** + **VictoriaLogs & Go `kubesight-core` & Rust `Vector`** + **Headlamp K8s Proxy** 深度融合构建，把多集群实时监控、Cloudflare 风格结构化日志洞察、告警中心与 6 渠道通知路由、全屏监控指挥大屏、PromQL 指标探索器、原生资源浏览器、安全研判（AegisOps）、AI 根因取证、审批改前/改后 Diff 门控（HITL）与标准《K8s 故障处置简报》整合到同一套极简深浅双主题界面中，并内置面向公网与内网的网关强鉴权体系。

> 详细部署步骤与架构设计请阅读：[完整部署指南（docs/DEPLOYMENT.md）](./docs/DEPLOYMENT.md) ｜ [平台架构蓝图（docs/ARCHITECTURE_BLUEPRINT.md）](./docs/ARCHITECTURE_BLUEPRINT.md) ｜ [更新日志（CHANGELOG.md）](./CHANGELOG.md) ｜ [UI 规范（UI_GUIDELINES.md）](./UI_GUIDELINES.md)

---

## v1.4.0 核心升级亮点（Phase 1 日志洞察平台闭环）

> 完整历史版本变更明细请见 [CHANGELOG.md](./CHANGELOG.md)。

- **Cloudflare 风格三区联动「日志洞察」(`#/logs`)**：
  - 左侧可折叠分面 Top-N 占比排行（点击包含 `=` / 排除 `≠`，严格以当前筛选总日志数为分母且 `hits < total` 绝不误舍入成 100%）+ 顶部双降噪快捷芯片（**排除静态资源** / **排除自身轮询含 `kube-probe`**）、自定义筛选校验与支持鼠标框选缩放的 Nice Numbers 趋势图 + 底部结构化日志表（可展开 JSON 明细、属性检索、快照锁窗翻页与一键「询问 AI」）。
- **超轻量 Go 平台核心 (`services/kubesight-core`) + VictoriaLogs + Vector 边车**：
  - 纯 Go 1.23 标准库构建（2.94 MB `scratch` 镜像，实机空载仅 ~3 MiB RAM；整套 VictoriaLogs + Core + Vector 仅增耗 ~30 MiB 内存）；
  - 严格三层信任边界：`VictoriaLogs` 仅 ClusterIP（`10Gi` PVC + `14d` 自动清理）绝不暴露公网；`/ingest/v1/logs` 由 Go 侧完成 SHA-256 常量时间 Token 鉴权、O(1) LRU 双维限流（适配 `CF-Connecting-IP`）、防 Zip-Bomb 与服务端强制覆写 `host_id` / `source_type`；`/core/v1/logs/*` 由 Nginx `auth_request` 强鉴权保护并采用精确 LogsQL `stats by` Top-N 聚合。
- **告警通知北京时间化 & 多集群 `KubeletDown` 模板修复**：`alert-dispatcher` 自动格式化 `UTC+8` 北京时间；`cluster-mgr` 外部集群接入模板补齐 `kubelet /metrics` 采集；配套 k3s `HelmChartConfig/traefik` 持久化 `externalTrafficPolicy: Local` 保留局域网真实客户端 IP。

---

## 核心特性

- **动态监控仪表盘 (`#/overview`，顶栏可切换「总览与故障急救」「性能与容量预警」视图)**
  - 节点 CPU / 内存 / 根分区磁盘圆环水位计、Pod 状态分布环形图、命名空间负载 Top 分布，以及 `近 1h 重启 / OOMKilled / 副本不达标 / 异常 Pod` 健康卡片。
  - `15m / 1h / 6h` 双序列平滑面积趋势图（Fritsch-Carlson 单调三次贝塞尔曲线，圆润无过冲），Y 轴按峰值自适应、支持悬停联动读数与右上角图例**独立开关单条曲线**；含节点网络吞吐双序列趋势。
  - 原生「节点水位对比」矩阵（多节点 Ready/压力/CPU/内存/磁盘/Load/Pod 密度，点击行聚焦）、容器 CPU 限流 / 内存占 Limit Top 5、Pod 资源热点 Top 5、kagent 组件资源占用。
  - 支持基于 `react-grid-layout` 的可拖拽/缩放自定义视图、另存为、JSON 导入导出与卡片库；支持全局多集群切换。
  - 实时告警 + AI 自动排障联动记录，悬停任一异常 Pod 可一键拉起 AI 诊断。
- **告警中心、多渠道路由与监控指挥大屏 (`#/alerts`)**
  - 实时同步 Alertmanager v2 告警与静默规则，自动关联 Prometheus 告警规则 PromQL，支持认领/确认、快捷静默、24h 趋势图、4 Tab 详情抽屉，以及一键转交 AI 排障或指标下钻。
  - 支持钉钉、企业微信、飞书、SMTP 邮件、Telegram Bot 与通用 Webhook 6 类通知路径，支持按级别 / 集群 / 命名空间过滤、自定义消息模板、恢复通知、在线连通性测试、服务端 `0600` 凭据脱敏保存与投递审计日志。
  - 顶部一键打开全屏 **监控指挥大屏**，集中展示集群健康评分、告警级别占比、实时告警流与 24h 通知成功率。
- **指标与服务探索器 (`#/metrics`)**
  - PromQL 自由表达式探索器：指标自动补全、预设模板、历史记录、`折线 / 面积 / 堆叠柱状图` 一键切换，按峰值降序展示 Top-12，支持按时间戳精确对齐悬停与秒/毫秒自动归一化。
  - 自动发现 Prometheus Scrape Job / Exporter 服务，提供服务维度快速监控视图。
- **结构化日志洞察 (`#/logs` · VictoriaLogs + Go `kubesight-core` + Rust `Vector`)**
  - 复刻 Cloudflare 三区联动体验：左侧可折叠分面 Top-N 占比排行（点击包含/排除联动）+ 顶部 KPI、双降噪快捷芯片（排除静态资源 / 排除自身轮询含 `kube-probe`）与可框选缩放趋势图 + 底部结构化日志表（展开 JSON 明细、属性过滤、一键「询问 AI」）。
  - 严格隔离存储信任边界：`VictoriaLogs` 仅集群内部 `ClusterIP` 访问；所有写入经 `kubesight-core` `/ingest/v1/logs` 执行 SHA-256 常量时间 Token 鉴权、双维限流与服务端强制补齐 `host_id` / `source_type`。
- **原生融合集群资源台 (`#/cluster`)**
  - 直连 Headlamp 集群内认证代理（`/headlamp/clusters/<cluster>/...`），原生渲染 `Pods` / `Deployments` / `StatefulSets` / `CronJobs` / `PVC` / `ConfigMaps` / `Services & Ingress` / `Nodes` / `Events` / `Namespaces`，无白屏切换。
  - **Events 历史归档**：Events 支持 `实时 / 24h / 7天` 切换；历史由 `alert-dispatcher` 定期压缩归档（按 `uid` 去重、当天 `jsonl` 跨天 `gzip`、默认保留 30 天），避免 k8s 事件默认 TTL（约 1h）过期导致记录丢失。
  - **增强日志抽屉**：切换上次崩溃容器日志（`--previous`）、关键词搜索高亮、`ERROR / WARN` 级别过滤与 `Auto-tail` 实时追尾。
  - **YAML / JSON 高亮配置 & 安全快捷操作**：配置抽屉语法高亮 YAML / JSON 一键切换；重启工作负载、调整副本数、删除异常 Pod 等动作统一生成指令交由 AI 走人工审批门控。
- **安全研判工作台 (`#/security`)**
  - 通过集群内网桥接轻量安全服务（AegisOps），实时展示 Web 异常扫描、SQLi / 路径穿越 / 爆破事件，支持模拟攻击验证、AI 安全研判以及生成 HITL 缓解提案。
- **AI 排障工作台与耗时透明 (`#/chat`)**
  - 预置 `SRE 总控编排`、`自动排障与自愈`、`交互式排障助手` 三个精简并行取证智能体。
  - **问答 / 告警分类切换**：严格区分「告警分析」（来自 alert-dispatcher 或明确告警来源）与「问答」（用户手动提问/巡检），避免误判刷屏；会话标题精简（剥离冗长前缀、提取告警名与命名空间、单行省略 hover 看全文）。
  - 每轮对话自动展示 **模型思考 + 工具调用耗时**（剔除人工审批等待）与流式实时秒表；抗刷屏结构化摘要卡片；一键生成并复制/下载脱敏（`[REDACTED]`）的 300 字以内 **《K8s 故障处置简报》**。
- **人工审批门控、Diff 对比 & 实时提醒 (`#/approvals`)**
  - 所有写操作（`patch` / `apply` / `delete` / `scale` / `restart`）强制挂起等待人工确认，审批卡片自动拉取线上状态并高亮 **改前 → 改后（Before → After）字段与行级 Diff**。
  - 批量同意/拒绝与理由回传；新告警或新待审批到达时右下角弹出非侵入式实时 Toast；告警排障记录支持 `alert-dispatcher` 重启后自动回填。
  - 内置 **故障演练沙盒**（RBAC 严格隔离于 `biz-test/demo-biz`），可一键注入错误镜像或 `CrashLoopBackOff`，端到端验证 `告警 -> 多渠道通知 + AI 自动取证 -> 审批 -> 自愈` 全闭环。
- **安全与鉴权（网关 + 独立微服务 + 公网反代适配）**
  - Nginx 网关对 `/api/`、`/prom/`、`/core/v1/logs/`、`/dispatcher/`、`/guard/`、`/cluster-mgr/`、`/aegis/`、`/headlamp/clusters/` 统一 `auth_request` 强鉴权（未认证 401 / 跳登录），严格 CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 等安全头。
  - 独立零权限鉴权微服务 `kubesight-auth`：`scrypt` 加盐哈希 + HMAC 会话表实时吊销 + `CF-Connecting-IP` 真实访客 IP 识别 + 3/6/10 次渐进防爆破锁定 + 可选 TOTP 2FA；前端 `LoginPage` + 全局 `401` 拦截器。
- **界面内快捷配置模型与 API Key & 统一克制界面**
  - 左侧栏底部「模型与 API Key」弹窗，一键切换 DeepSeek、硅基流动、通义千问、OpenAI、Claude、Gemini 或本地 Ollama，直写 Kubernetes `Secret` 与 `ModelConfig` 即时生效。
  - 全站中英文同源字体 **Noto Sans SC**（本地打包 `@fontsource/noto-sans-sc` 400/500/600，离线/局域网可用，深/浅双主题），等宽 **JetBrains Mono** 仅用于 YAML/JSON、Pod 日志与工具原始参数返回等代码区；**全站中文最小 12px、数字统一 `tabular-nums`**。
  - 左侧可折叠一体化导航栏 + `Ctrl + K` 全局搜索面板；浅色 / 深色无闪烁切换；右下角悬浮 AI 诊断探针（投放/拾取双模式）。

---

## 系统架构

```mermaid
flowchart LR
  User["浏览器 / 公网隧道"] --> Nginx["KubeSight Nginx 网关 (:80)"]
  Nginx -->|"静态 SPA"| UI["React 19 + Tailwind v4 + SVG Charts"]
  Nginx -->|"/api/*"| Kagent["kagent-controller (:8083)"]
  Nginx -->|"/prom/*"| Prom["Prometheus (:9090)"]
  Nginx -->|"/core/v1/logs/* (强鉴权)<br/>/ingest/v1/logs (Token 鉴权)"| Core["kubesight-core (Go 1.23, :8090)"]
  Nginx -->|"/headlamp/*"| Headlamp["Headlamp Server (多集群只读代理)"]
  Nginx -->|"/dispatcher/*"| Disp["alert-dispatcher (:8000)"]
  Nginx -->|"/cluster-mgr/*"| CM["kubesight-cluster-mgr"]
  Nginx -->|"/aegis/*"| Aegis["aegis-bridge (可选安全研判)"]
  Nginx -->|"/auth/*"| Auth["kubesight-auth (零权限鉴权)"]

  Nginx -.->|"JSON 访问日志"| Vector["Vector (Rust 边车)"]
  Vector -->|"Gzip + Bearer Token"| Core
  Core -->|"仅 ClusterIP 内部读写"| VL["VictoriaLogs (:9428, 14d PVC)"]

  Prom -->|"告警规则"| AM["Alertmanager v2"]
  AM -->|"Webhook /alert"| Disp
  Disp -->|"A2A 唤醒自动排障"| Kagent
  Disp -->|"6 渠道路由通知"| Notify["钉钉 / 企微 / 飞书 / 邮件 / TG / Webhook"]
  Kagent -->|"MCP Guard 只读取证 / HITL 审批写"| K8s["Kubernetes API Server"]
  Headlamp -->|"In-Cluster / Multi-Cluster Proxy"| K8s
```

---

## 目录结构

```text
kubesight/
├── src/                         # 前端源码 (React 19 + TypeScript + Tailwind CSS v4)
│   ├── components/              # 仪表盘、告警中心、监控大屏、指标探索器、日志洞察(#/logs)、集群资源、安全研判、AI 对话、审批中心、多集群接入、登录页
│   ├── config/brand.ts          # 品牌名称、Agent 角色配置、默认简报 Prompt
│   ├── lib/                     # kagent A2A、Prometheus/PromQL、Log Insights BFF、Alertmanager/多渠道、Headlamp Proxy、多集群隔离、AegisOps、平滑曲线等
│   └── types/                   # TypeScript 类型定义
├── services/
│   └── kubesight-core/          # 零外部依赖 Go 1.23 平台核心服务（日志写入安全网关、降噪规范化、防注入 LogsQL BFF、7 包单测）
├── tests/                       # Node 单元测试 (106) + Python 后端/安全单测 (49) + Playwright E2E 巡检 (127)
├── deploy/                      # 完整 Kubernetes 部署清单与自动化脚本
│   ├── logs/                    # Phase 1 日志底座清单（ClusterIP VictoriaLogs、kubesight-core、Vector 边车、Token 初始化、Traefik HelmChartConfig）
│   ├── install.sh               # K3s / K8s 一键全栈部署脚本（支持无 Key 占位启动）
│   ├── quick-sync.ps1           # Windows 开发机一键测试、构建与热同步脚本
│   ├── kube-prom-values.yaml    # kube-prometheus-stack Helm 参数（含 Alertmanager Webhook）
│   ├── prometheus-rules.yaml    # 业务 Pod 异常告警规则（CrashLoopBackOff / OOMKilled）
│   ├── alert-dispatcher.yaml    # 告警派发器、Alertmanager v2 代理、6 渠道路由、UTC+8 模板与 Events 压缩归档
│   ├── cluster-mgr.yaml         # 多集群 Onboarding 清单生成（含 kubelet /metrics）与凭据管理服务
│   ├── aegisops/                # 可选安全研判桥接服务与宿主机安装脚本
│   ├── mcp-guard.yaml           # kagent MCP 工具调用透明代理（限流/截断/熔断/深排模式）
│   ├── kubesight-auth.yaml      # 独立零权限鉴权微服务（含 CF-Connecting-IP 与 3/6/10 渐进锁定）
│   ├── set-auth-credentials.sh  # 登录凭据初始化/重置脚本
│   ├── demo-biz-sandbox.yaml    # 可选演练沙盒工作负载（biz-test/demo-biz）
│   ├── kubesight-stack.yaml     # RBAC、3 个 SRE 智能体、UI Service 与 Traefik Ingress
│   ├── nginx-configmap.yaml     # KubeSight 统一反向代理网关配置（含 kubesight_json 日志、auth_request 与 /core/v1/logs/）
│   └── kubesight-ui-deployment.yaml # 独立容器镜像部署清单（多节点生产集群推荐）
├── docs/
│   ├── ARCHITECTURE_BLUEPRINT.md # Phase 1+ 平台演进与日志洞察正式架构蓝图
│   └── DEPLOYMENT.md            # 完整部署与运维指南
├── Dockerfile                   # 多阶段前端容器镜像构建文件
├── .dockerignore                # Docker 构建忽略规则
├── .env.example                 # 本地开发代理环境变量示例
├── UI_GUIDELINES.md             # UI 设计规范（配色 token / 字体 / 字号底线 / 交互）
├── ARCHITECTURE.md              # 架构说明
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

部署完成后，浏览器访问 `http://<节点IP>/` 即可使用（首次需用 `deploy/set-auth-credentials.sh` 初始化登录凭据）。如需公网安全访问，可搭配 Cloudflare Tunnel 指向本机网关，`kubesight-auth` 已原生兼容 `CF-Connecting-IP` 真实访客防爆破计数。

### 2. Docker 镜像构建（多节点 / 生产集群）

```bash
docker build -t <your-registry>/kubesight-ui:v1.4.0 .
docker push <your-registry>/kubesight-ui:v1.4.0
```

随后修改 [deploy/kubesight-ui-deployment.yaml](./deploy/kubesight-ui-deployment.yaml) 中的镜像地址并应用清单，详细步骤见 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。

### 3. 本地开发与测试

```bash
cp .env.example .env.local
# 编辑 .env.local，将 VITE_PROXY_TARGET 指向已部署 KubeSight 的集群地址

npm ci
npm test      # 前端单元测试（node --test tests/*.test.ts，当前 106 用例）
npm run lint  # oxlint 代码检查
npm run dev   # Vite 热更新开发服务 (http://localhost:5173)
npm run build # tsc -b && vite build 生产构建
```

#### Go 平台核心单测（`services/kubesight-core`）

零外部依赖，仅需 Go 1.23+（或 Docker `golang:1.23-alpine`）：

```bash
cd services/kubesight-core
go vet ./...
go test -race -count=1 ./...
```

#### 后端服务与部署清单单测（auth / alert-dispatcher / cluster-mgr / aegis-bridge / mcp-guard）

纯逻辑单测，**无需集群**；仅需 Python 3 + PyYAML（`pip install pyyaml`）：

```bash
pip install pyyaml
python -B -m unittest discover -s tests -p "test_*.py" -v
```

当前共 **49 项 Python 单测**，覆盖：
- `test_kubesight_auth.py`：`scrypt` 哈希、会话签名/吊销、TOTP 2FA、`CF-Connecting-IP` 与 3/6/10 渐进防爆破锁定；
- `test_alert_dispatcher_channels.py`：6 类告警渠道 CRUD 与脱敏、路由过滤、认领/确认持久化、SSRF 拦截与模板渲染投递；
- `test_cluster_mgr.py`：多集群 Onboarding 清单生成、多 Context `kubeconfig` 解析与 SSRF 拦截；
- `test_aegis_bridge.py`：Web 扫描/SQLi/路径穿越检测、AI 研判边界与模拟演练生命周期；
- `test_deploy_hardening.py` & `test_mcp_guard.py`：`mcp-guard` 413 上限、智能截断、写失败熔断与 Events 压缩归档。

#### 前端 E2E 巡检（Playwright 一键回归）

`tests/e2e-smoke.mjs` 常驻巡检脚本：加载**目标站点的真实部署静态资源**，并在浏览器网络层 **mock 全部后端 API**（`/auth /api /prom /dispatcher /guard /cluster-mgr /aegis /headlamp`），因此**无需登录**即可验证真实产物的字体、布局与交互，并能确定性注入错误/历史/超时等场景。

```bash
E2E_BASE_URL=http://<节点IP> npm run test:e2e
E2E_BASE_URL=http://localhost:4173 npm run test:e2e     # 指向本地 vite preview
E2E_CHROME=/path/to/chrome npm run test:e2e             # 指定 Chrome 可执行文件
```

覆盖 **127 项检查**：`#/overview`、`#/alerts`、`#/metrics`、`#/logs`、`#/chat`、`#/cluster`、`#/approvals`、`#/security` 八页在 `1920×1080` / `1440×900` / `1280×720` 下渲染正常、`console.error`/`pageerror` 为 0、无横向滚动、字体统一且无外网字体请求；日志洞察三区联动、双降噪开关与框选缩放；稀疏 `topk()` 曲线时间戳悬停对齐；告警中心与全屏监控指挥大屏交互；集群 10 个 Tab 单行、Events `24h` 历史归档与接口超时恢复。逐项输出 PASS/FAIL，任一失败退出码为 1；失败截图写入系统临时目录（不落仓库）。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
