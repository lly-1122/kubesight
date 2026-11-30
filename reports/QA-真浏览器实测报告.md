# KubeSight 前端 · 真浏览器实测报告（QA）

- 测试方式：Playwright(playwright-core 1.65) 驱动**本机真实 Chrome**（headless），Vite dev（`http://localhost:5173`）；后端全部经 `context.route` 拦截 mock（鉴权 mock 为已登录），可精确注入故障。
- 分辨率：1440×900 与 1280×720。
- 全程监听：`console.error` / `pageerror` / `requestfailed` / 未捕获 Promise。
- 截图目录：`reports/qa-shots/`；原始结果：`reports/qa-results.json`。

## 总览
- 自动化断言：**14 PASS / 0 真失败 / 2 INFO**（其中 1 条最初 FAIL 经隔离复测为**测试夹具未重载**导致，复测 PASS）。后续追加复测：403 降级 PASS、ConfigMap 详情 PASS、深色主题 PASS、极限超长内容 PASS。
- **未复现任何「阻塞 / 功能失效」级问题。** 站点核心流程在真实浏览器中表现稳定、无 console 报错、双分辨率无横向滚动、深浅色对比度正常、护栏相关的超时/降级/截断/中止均按预期工作。

---

## 一、阻塞 / 功能失效（0 项）
未复现。

> 说明：首轮脚本中「events/configmaps 403 → 降级横幅」曾判 FAIL，经排查是测试脚本对同一 `#/cluster` 的 `page.goto` 未真正重载、403 未生效所致（截图里 Config 仍为 1、无横幅）。改为**干净隔离重载**后：[recheck_403_degraded.png] 出现黄色横幅「部分资源拉取失败（configmaps、events），下方为其余可用数据…」、Config 计数归零、Pods 仍正常显示 → **PASS，产品行为正确**。

## 二、交互 / 视觉瑕疵（低严重度，1 项；其余未发现）
1. **工具「返回结果」对复杂嵌套响应以 JSON 字面量展示（`\n` 转义），可读性一般**
   - 复现：对话排障 → 打开含 `k8s_apply_manifest` 调用的会话 → 展开「查看过程」→ 展开该工具 → 看「返回结果」。
   - 现象：返回块表现为 `{"status":"completed","output":{"content":[{"type":"text","text":"...\n..."}]}}`，换行是字面量 `\n`，非格式化文本。
   - 截图：[1440_chat_tool_truncation.png]
   - 置信度：中（取决于后端返回结构；纯日志/纯文本返回通常可读）。**非阻断**，属体验优化。

> 双分辨率 1440 / 1280 四个主页面均**无横向滚动条/文字溢出/按钮遮挡**；深浅色对比正常；深色 body `rgb(9,9,11)`。极限超长 Pod 名（90 字符）+ 超长镜像（无空格 80 字符）+ 超长事件消息（600 字符无空格）在 1280 下也**未撑出横向滚动**（表格 `truncate` 生效）[long_pods_1280.png]。

## 三、体验优化建议（非缺陷）
1. 工具返回渲染：优先提取 `result.content[].text` 纯文本分段展示（日志/文本类更友好），仅对结构化数据回退 JSON pretty 视图。
2. （nice-to-have）集群表格长字段悬停已有 `title` 提示；可再补「列宽自适应 / 一键复制整行键值」。

## 四、已实测通过清单（证据见 qa-shots/）
| # | 测试项 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 已登录外壳渲染，0 console.error / pageerror | PASS | boot_overview_1440.png |
| 2 | @1440 四个主页面（监控/对话/集群/审批）无横向溢出、无新错误 | PASS | 1440_overview/chat/cluster/approvals.png |
| 3 | @1280 四个主页面同上 | PASS | 1280_overview/chat/cluster/approvals.png |
| 4 | 超长工具参数(>5000)/超长日志 → 「已截断」+ 可滚动，不卡顿 | PASS | 1440_chat_tool_truncation.png（"共 9047 字符…已截断"） |
| 5 | 报告导出弹窗；模型空返回时优雅降级为本地简报 | PASS | 1440_report_modal.png（含橙色降级提示） |
| 6 | Pod 日志抽屉：多行渲染、ERROR 高亮、搜索统计、自动追尾/上次崩溃 | PASS | 1440_pod_logs_drawer.png |
| 7 | ConfigMap 详情抽屉：概览 + YAML/JSON 标签，data 与关联事件 | PASS | recheck_cm_detail.png |
| 8 | events/configmaps 返回 403 → 顶部黄色降级提示 + 其它资源仍可读 | PASS | recheck_403_degraded.png |
| 9 | /api/agents 挂起 → **8s 超时**生效 + 20s 轮询不被卡死（实测超时=8882ms，之后再次发起请求） | PASS | fault_agents_timeout.png |
| 10 | A2A 流建连后卡住 → 显示"停止/推理耗时/正在取证" → 点停止恢复输入 | PASS | fault_sse_streaming.png / fault_sse_after_stop.png |
| 11 | 深色主题切换：应用 `html.dark`、body #09090b、无溢出、0 错误 | PASS | dark_overview.png / dark_cluster.png |
| 12 | 极限超长 Pod 名/镜像 @1280 无横向溢出（表格截断） | PASS | long_pods_1280.png |

## 五、覆盖盲区 / 未完全验证（如实说明）
1. **ErrorBoundary 真实白屏注入**：纯网络 mock 无法稳定触发"组件渲染期 throw"；代码与构建已确认存在（`src/components/ErrorBoundary.tsx` + 全量 build 通过），但本次未能在浏览器稳定复现"整树渲染抛错→降级界面"。建议人工在 DevTools 里对某组件临时注入 throw，或临时把某个 props 改成会触发渲染异常的值来验证。
2. **A2A 空闲 150s 全时长自动中止**：本次用"流挂起 + 手动停止"验证了中止/恢复链路（PASS）；150s 空闲自动中止逻辑由单元测试覆盖（`tests/kagentApiStream.test.ts`），未在浏览器等待满 150s 实时验证。
3. **真实后端联调**：鉴权 TOTP 正确/错误、Prometheus 真实数据、kagent 真实 A2A 对话等依赖真实集群，本次以 mock 覆盖前端 UI 行为，未连真实后端。

## 附：截图索引（reports/qa-shots/）
boot_overview_1440 · 1440_overview/chat/cluster/approvals · 1440_chat_tool_truncation · 1440_report_modal · 1440_pod_logs_drawer · 1280_overview/chat/cluster/approvals · recheck_403_degraded · recheck_cm_detail · fault_agents_timeout · fault_sse_streaming · fault_sse_after_stop · dark_overview · dark_cluster · long_pods_1280
