# Changelog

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
