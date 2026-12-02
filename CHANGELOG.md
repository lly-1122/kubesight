# Changelog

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
