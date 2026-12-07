# Changelog

## v1.4.0 (2026-12-07)

### Phase 1：平台级日志洞察底座与 Cloudflare 风格三区联动工作区 (`#/logs`)
- **正式架构蓝图**：新增 [docs/ARCHITECTURE_BLUEPRINT.md](docs/ARCHITECTURE_BLUEPRINT.md)，确立 **VictoriaLogs + Go `kubesight-core` + Rust `Vector`** 统一日志与平台演进路线、Canonical Log Schema v1、双层降噪规范及三层写入/查询/存储信任边界。
- **零外部依赖 Go 平台核心 (`services/kubesight-core`)**：
  - 纯 Go 1.23 标准库构建（`scratch` 非 root 镜像 2.94 MB，空载内存 ~3 MiB），7 个核心包通过 `go vet` 与 `CGO_ENABLED=1 go test -race` 全量测试；
  - **写入安全边界 (`POST /ingest/v1/logs`)**：SHA-256 常量时间 Token 鉴权（Secret 仅存摘要）、O(1) LRU Token + 来源 IP 双维令牌桶限流（优先识别 `CF-Connecting-IP`）、Gzip 防 Zip-Bomb 双体积上限、单批上限与服务端强制覆写 `host_id` / 校验补齐 `source_type`；
  - **结构化规范化与防绕过降噪**：自动拆分 `request_uri` 为 `path` + `query_string`、归一化 `host`/`client_ip`/`status_class`/`latency_ms`（保留 `0.0ms`），内置静态资源与 KubeSight 自身轮询/`kube-probe/*` 探活标注（写操作与路径穿越探针永不隐藏）；
  - **查询 BFF (`POST/GET /api/v1/logs/{query,hits,facets,summary,schema}`) 与精确高基数分面**：严格字段白名单 + 参数化防注入 LogsQL 编译；`/facets` 升级为精确 LogsQL `stats by (<field>) count() as hits | sort by (hits desc, <field> asc) limit N`（彻底解决高基数 `path` 丢计数问题），排除空值并以全量命中数（`summary total`）为分母、严禁 `hits < total` 误舍入成 `100%`。
- **k3s 实机部署清单 (`deploy/logs/`) 与网关改造**：
  - 新增 ClusterIP-only `VictoriaLogs v1.55.0`（`10Gi` PVC + `-retentionPeriod=14d`）、`kubesight-core` Deployment/Secret 初始化脚本、`Vector 0.43.1` 边车配置与 k3s `HelmChartConfig/traefik`（持久化 `externalTrafficPolicy: Local` 保留局域网真实来源 IP）；
  - 更新 [deploy/nginx-configmap.yaml](deploy/nginx-configmap.yaml)：启用 `log_format kubesight_json`、新增免日志 `/nginx-healthz` Kubelet 探针、挂载 `/core/v1/logs/`（强鉴权 `auth_request`）与 `/ingest/v1/logs`（Go 侧 Token 鉴权）。
- **Cloudflare 风格三区联动前端 (`#/logs`)**：
  - 新增 `LogInsightsPage`、`LogFacetRail`、`LogHitsChart`、`LogEventsTable` 与 `logsApi.ts`：左侧可折叠分面 Top-N 占比条（点击包含/排除双向联动）+ 顶部 KPI、双降噪快捷芯片（「排除静态资源」「排除自身轮询」）、自定义筛选器校验与 Nice Numbers 纵轴可框选缩放趋势图 + 底部紧凑日志表（「采集主机」列对齐、可展开 JSON 明细检索、快照锁窗分页与青色微边框深底「询问 AI」）；
  - 全量验证：前端单测 **106 / 106 PASS**、Go 后端 **7 / 7 包 PASS**、Python 护栏单测 **49 / 49 PASS**、Playwright E2E **127 / 127 ALL GREEN**。

### 运维与告警联动优化
- **告警通知本地化与多集群模板补齐**：[deploy/alert-dispatcher.yaml](deploy/alert-dispatcher.yaml) 支持告警时间自动转北京时间（`UTC+8`，可通过 `ALERT_TZ_OFFSET_HOURS` 配置）；[deploy/cluster-mgr.yaml](deploy/cluster-mgr.yaml) 外部集群 Onboarding 模板补齐 `job_name: kubelet`（`metrics_path: /metrics`），消除外部集群 `KubeletDown` 误报。

## v1.3.3 (2026-12-07)

### 新增核心模块
- **告警中心、6 渠道多路径通知与监控指挥大屏 (`#/alerts`)**：
  - 对接 Alertmanager v2 实时告警与静默规则（`/am/alerts`、`/am/silences`、`/am/alerts/action`），自动关联 Prometheus 告警规则 PromQL，支持告警认领/确认、快捷静默、24h 告警趋势、4 Tab 告警详情抽屉以及一键跳转 AI 排障 / 指标探索器。
  - 新增 **6 类多渠道告警路由**：钉钉机器人（支持 HMAC-SHA256 加签与 ActionCard/Markdown）、企业微信、飞书交互卡片（含签名校验）、SMTP/SMTPS HTML 邮件卡片、Telegram Bot（支持自定义反代 `apiBase` 与 `proxyUrl`）及通用 Webhook；支持按级别 / 集群 / 命名空间过滤、告警恢复通知（`send_resolved`）、5 套内置与自定义可复用消息模板、在线测试发送、凭据脱敏保存（`0600`）与投递审计日志。
  - 新增全屏 **监控指挥大屏（`CommandCenterOverlay`）**：展示 0–100 综合健康度评分圆弧、告警级别分布环、实时告警流、热点分布条与 24h 投递成功率统计。
- **指标与服务探索器 (`#/metrics`) 与高精度图表 (`ExplorerChart`)**：
  - 新增 PromQL 表达式探索器，支持指标自动补全、常用查询预设、查询历史、`折线 / 面积 / 多序列堆叠柱状图` 切换与按峰值降序展示 Top-12；内置 Prometheus Exporter / Service Job 自动发现监控视图。
  - 自研 `ExplorerChart` 采用 `ResizeObserver` 1:1 `viewBox` 渲染，升级为按时间戳精准对齐悬停读数（彻底解决稀疏 `topk()` 序列悬停偏移与边缘孤立点问题），并支持秒/毫秒时间戳自动归一化。
- **多集群纳管与隔离 (`cluster-mgr`)**：
  - 新增 [deploy/cluster-mgr.yaml](deploy/cluster-mgr.yaml) 与前端多集群接入向导（`ClusterOnboardingModal`），支持一键生成最小权限只读 Onboarding 清单、解析多 Context `kubeconfig` / Bearer Token / mTLS 凭据、SSRF 与回环地址拦截、顶栏多集群切换以及 PromQL 集群标签自动隔离。
- **安全研判工作台 (`#/security` · AegisOps Bridge)**：
  - 新增 [deploy/aegisops/](deploy/aegisops/) 仅绑定集群网桥的轻量宿主机桥接服务与前端 `SecurityOpsPage`，支持高频 40x 扫描、SQLi / 路径穿越 / 爆破等攻击检测、演练模拟注入、AI 安全研判及转交 KubeSight HITL 缓解处置。

### 鉴权、公网访问与测试加固
- **公网隧道真实 IP 识别与 3 次防爆破锁定**：[deploy/kubesight-auth.yaml](deploy/kubesight-auth.yaml) 优先提取 `CF-Connecting-IP`（适配 Cloudflare Tunnel 等反向代理公网访问场景，避免所有访客共享代理源 IP 触发误锁），并将 `(IP, username)` 阶梯锁定策略调整为 **3 次失败（5m）/ 6 次（30m）/ 10 次（60m）**。
- **全栈自动化测试升级**：前端单元测试扩展至 **97 / 97**，Python 后端安全与业务单测扩展至 **49 / 49**，Playwright E2E 巡检扩展至 **114 项**（覆盖 3 档视口 × 7 页面、稀疏 `topk` 悬停对齐、告警中心与监控指挥大屏交互）。

## v1.3.2 (2026-12-02)

### 监控仪表盘 (`#/overview`) 视觉与交互打磨
- **宽屏全铺满与单行顶栏瘦身**：移除外层 `max-w-*` 限制消除宽屏死黑边；合并为单行控制栏（左侧视图切换 + 显眼 `+ 新建` + 内联 Ready/Load/同步状态，右侧节点筛选 + 命名空间筛选 + `15m / 1h / 6h` + `⋯` 更多菜单收纳自定义布局/恢复默认/导出/导入/删除），移除与侧栏重复入口。
- **精细网格与 Schema 自动迁移 (`v6`)**：将 `react-grid-layout` 行高粒度细化至 `rowHeight=20`（`margin=14`），升级配置 Schema 至 `v6`（历史 `v1–v5` 自动迁移，内置预设视图刷新为新比例，用户自定义视图与自由指标卡按比例换算保留）。
- **「总览与故障急救」三行零裁切重构**：
  - 第一行三卡等高齐平（`292px`）：放大三连刻度圆表与核数/GiB 配额明细并补齐 `Load1 / 活跃 Pods` 底栏；放大 Pod 分布环形图并补齐占比与健康率底栏；命名空间负载卡片去重升级为 Top 5 负载与占比分布。
  - 第二行 4 张故障急救 KPI 卡采用紧凑双行方案（`88px`）：醒目 `24px` 等宽加粗数字 + 克制状态徽章 + 异常态左侧语义细条，阈值说明收纳进 hover tooltip。
  - 第三行两卡等高齐平（`326px`）：1–3 条告警零滚动条；智能体卡片补齐职责简介，底部 4 枚快捷巡检按钮完整展示无裁切。
- **「性能与容量预警」细节收口**：`节点水位对比` 按节点数自动适配高度（单节点紧凑 `122px`）并拉开 `CPU / 内存 / 磁盘` 列间距（`gap-x-6`）；`CPU 与内存趋势` Y 轴按峰值自适应缩放；`节点网络吞吐速率` Y 轴补全 `KB/s` / `MB/s` 单位；`容器 CPU 限流率 Top 5` 等进度条在 `0.0%` 时宽度严格为 `0`；同步扩大 Top 5 与热点排行卡片高度消除溢出。
- **E2E 硬断言升级**：`tests/e2e-smoke.mjs` 扩充 `1920×1080`、`1440×900`、`1280×720` 三档视口与双视图零裁切、KPI 高度、网络单位、0% 进度条断言（76/76 全部通过）。

## v1.3.1 (2026-12-01)

### 体验与工程优化
- **全站统一中英文同源字体**：改用 `@fontsource/noto-sans-sc`（400/500/600，本地打包、离线/局域网可用），移除纯英文字体；等宽字体 `JetBrains Mono` 仅用于 YAML/JSON、Pod 日志与工具原始返回；确立 **中文最小字号 12px** 底线（[UI_GUIDELINES.md](UI_GUIDELINES.md) 同步更新）。
- **会话栏瘦身与「问答 / 告警」分类**：新增问答/告警分类切换（严格按 dispatcher/告警来源判定，用户主动提问归问答）、会话标题精简（剥离前缀、提取告警名与命名空间、单行省略 hover 看全文）、删除重复归档区块、已归档高亮与返回活跃提示。
- **集群资源页**：资源 Tab 全宽单行布局；Events 支持 `实时 / 24h / 7天` 历史归档切换（由 `alert-dispatcher` 定期压缩归档，按 uid 去重、当天 jsonl 跨天 gzip、默认保留 30 天）。
- **新增常驻 Playwright E2E 巡检** `tests/e2e-smoke.mjs` 与 `npm run test:e2e`（加载真实部署产物 + 浏览器层 mock 后端，四页双分辨率回归，逐项 PASS/FAIL）。
- 测试：前端单测 84 用例 + 部署护栏 Python 用例全部通过。

## v1.3.0 (2026-11-30)

### 安全与认证体系升级
- **Nginx 网关全路径强鉴权 (`auth_request`)**：[nginx-configmap.yaml](deploy/nginx-configmap.yaml) 在 `/api/`、`/prom/`、`/dispatcher/`、`/guard/` 与 `/headlamp/clusters/` 统一挂载内部子请求 `auth_request /_auth_verify`，未认证请求在网关层直接拦截返回 `401`（浏览器直访 `/headlamp/` 自动 `302` 跳转登录页）；关闭 `server_tokens`，补齐严格 `Content-Security-Policy`（`script-src 'self'`、`object-src 'none'`、`frame-ancestors 'self'`）、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 与 `Permissions-Policy`，并将主题防闪烁脚本外置为 `public/theme-init.js` 实现零 CSP 违规。
- **独立零权限鉴权微服务 (`kubesight-auth`)**：新增 [kubesight-auth.yaml](deploy/kubesight-auth.yaml) 与凭据管理脚本 [set-auth-credentials.sh](deploy/set-auth-credentials.sh)：
  - 零 K8s RBAC（`automountServiceAccountToken: false`）、非 root 只读文件系统容器加固；
  - `scrypt (N=16384, r=8, p=1)` 随机加盐哈希 + 恒定时间校验 + 防用户名枚举填充计算；
  - HMAC-SHA256 签名 + 服务端会话表实时吊销（支持单设备退出与「注销全部设备」）、`HttpOnly; SameSite=Lax` Cookie（HTTPS 下自动启用 `Secure`）、12h 绝对过期 / 4h 空闲过期、密钥缺失默认 Fail-Closed；
  - 双维度防爆破锁定（`(IP, username)` 组合键 5 次阶梯锁定避免 NAT 同网段误伤，辅以纯 IP 25 次防扫描兜底）、统一错误文案、最小化 `/auth/status` 未登录响应；
  - 强制自定义头 `X-KubeSight-Auth: 1` + 同源 `Origin/Referer` CSRF 防护；内置可选 RFC 6238 TOTP 2FA（含 30s 时间步防重放）。
- **极简安全登录页与前端无泄漏门控**：新增 `LoginPage.tsx` 与 `authApi.ts`，采用零开销静态渐变光晕 + 渐隐网格 + 云原生拓扑环背景，不暴露内网 IP；未通过 `/auth/status` 校验前不挂载主控制台、不发起任何业务请求；新增全局 `401` 会话失效拦截器与左侧栏退出/注销全部设备入口。
- **告警分发器与前端纵深加固**：
  - `deploy/alert-dispatcher.yaml` 新增 `ALERT_WEBHOOK_TOKEN` Bearer 鉴权、64 KB 请求体上限、每分钟 20 次限流、告警字段清洗与 `<untrusted_alert_data>` 防 Prompt 注入隔离边界；
  - `MarkdownView.tsx` 叠加 `safeMarkdownUrl.ts` 协议白名单双保险，显式阻断 `javascript:` / `data:` / `vbscript:` 链接。
- 自动化测试扩充至 **75 个 JS/TS 用例 + 18 个 Python 安全用例**全部通过，`oxlint` 0 警告 0 错误。

## v1.2.0 (2026-11-28)

### 新增功能
- **轻量级自定义监控仪表盘**：基于 `react-grid-layout` 升级为可拖拽、可缩放网格布局，内置「总览与故障急救」与「性能与容量预警」2 套预设视图，支持新建/另存自定义视图、卡片库抽屉、自由 PromQL 卡片构建与实时测试、JSON 导入导出及 `localStorage` 配置平滑迁移（`schemaVersion: 1 → 2`）。
- **真正的多节点 Kubernetes 监控架构**：
  - 顶部新增全局「节点筛选器」（`全部节点 (N)`，超 5 节点支持搜索），建立 `nodeName ↔ internalIP ↔ instance (IP:9100)` 映射并修复 PromQL 双引号内正则转义，实现 `node_*`、`kube_*`、`container_*` 三类指标精确下钻；支持自由 PromQL 中的 `$namespace` / `$node` / `$instance` / `$range` 占位符。
  - 遵循 **SRE 木桶原则（防均值掩盖）**：多节点全局态下容量与高水位卡片主数值与警戒阈值取最高水位节点 (`max`) 并附 `最高 <nodeName> · 集群均值 XX%` 副标题；单节点态简洁呈现无冗余文案；趋势图支持叠加最高节点峰值参考线。
  - 新增原生 **「节点水位对比」** 卡片：单行紧凑展示各节点 Ready/Pressure 状态、角色、IP、CPU/内存/磁盘进度条、Load1 与 Pod 计数，按异常与负载排序，点击任意行一键切换全局节点聚焦。
- **全局悬浮 AI 诊断探针（`AiProbeFab`）**：移除各卡片标题栏重复星星图标，改为页面右下角唯一悬浮星星按钮（Pointer Events 拖拽投放 + 轻点拾取双模式，`Esc` 退出，编辑模式自动隐藏）；投放至任意监控卡即携带节点视角、PromQL、当前值与阈值上下文预填至「对话排障」页。
- **MCP Guard 防护与会话归档**：新增 MCP 工具调用限流/深度模式切换接口与部署清单（`deploy/mcp-guard.yaml`），以及会话自动/手动归档与月份台账管理（保护待审批 HITL 会话）。

### 体验与工程优化
- **交互细节修复**：仪表盘下钻至「集群资源」时自动重置残留搜索词与命名空间筛选并支持按状态筛选；自研 SVG 趋势图升级为 `ResizeObserver` 1:1 坐标映射与自动避让浮层，解决边缘悬停偏移问题；优化节点核心水位圆形仪表盘字号与多节点标签排版。
- **网关安全加固**：`deploy/nginx-configmap.yaml` 为 `/prom/` 实施 `GET/HEAD` 只读路径白名单限制，阻断非只读 Prometheus 管理端点。
- 单元测试扩充至 **72 个 JS/TS 用例 + 9 个 Python 用例**全部通过，`oxlint` 0 警告 0 错误。

## v1.1.0 (2026-11-27)

### 新增功能
- **日志抽屉增强**：支持切换上一次崩溃容器日志（`--previous`）、关键词搜索高亮、`异常 / Error` 级别过滤与 `Auto-tail` 3 秒实时追尾刷新。
- **审批卡片「改前 vs 改后」Diff 对比**：针对 `k8s_patch_resource`（含 Strategic Merge / RFC 6902 JSON Patch / YAML）、`k8s_apply_manifest`、`k8s_create_resource`、`k8s_delete_resource`、`k8s_scale_deployment`、`k8s_rollout_restart` 自动拉取线上当前资源状态，高亮展示字段级与行级 Before → After 变更。
- **单资源历史趋势图**：Pod / Deployment / StatefulSet 详情抽屉内嵌 Prometheus 容器级 CPU（mCores）与内存（MiB）平滑曲线（`15m / 1h / 6h`）。
- **集群资源扩展至 10 类 + YAML 高亮 + 安全快捷运维**：新增 `StatefulSets`、`CronJobs`、`PVC`、`ConfigMaps` 视图；配置抽屉默认展示语法高亮 YAML（支持一键切换 JSON）；抽屉内置重启、调整副本数、删除异常 Pod 快捷入口（统一交由 AI 走人工审批门控）。
- **告警排障历史自动回填 & 实时 Toast 提醒**：`alert-dispatcher` 重启后自动从 kagent 历史会话回填告警记录并后台刷新状态；新告警或新待审批到达时右下角弹出非侵入式实时 Toast 卡片。

### 体验与工程优化
- **离线可变字体与排版升级**：内置 `Plus Jakarta Sans Variable` 与 `JetBrains Mono Variable` 字体，优化 Windows 字体平滑与深浅主题文字对比度；精简趋势图头部副标题、集群资源 10 标签栏与抽屉控件，消除中等屏宽下的换行与裁切。
- **部署完备性加固**：
  - 在 `deploy/kubesight-stack.yaml` 补齐 `headlamp-crd-viewer`（支持原生 Nodes/PV/StorageClass/CRD 只读视图）与 `biz-test/kagent-biz-remediation`（保证沙盒演练审批放行后具备最小权限执行 Patch）。
  - 在 `deploy/install.sh` 中补齐无 `LLM_API_KEY` 时的占位 `ModelConfig` 启动兜底。
  - 新增 `.dockerignore`，避免 `docker build` 带入 `node_modules` 与本地 `.env.*`。
- 单元测试扩充至 **53 / 53** 全部通过（20 个测试套件）。

## v1.0.0 (2026-11-26)
- KubeSight 首个完整可用版本：动态监控仪表盘（平滑曲线 + 独立图例开关）、Headlamp K8s Proxy 原生集群资源台、kagent SRE 多智能体对话与 UUIDv7 耗时分解、界面内模型与 API Key 快捷配置、人工审批门控、一键导出脱敏《K8s 故障处置简报》与 `biz-test/demo-biz` 故障演练沙盒。
