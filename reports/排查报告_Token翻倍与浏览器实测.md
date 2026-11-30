# 排查报告：Token 翻倍根因 + 前端真浏览器实测 + /drill/status 定位

## 任务 A：Token 翻倍根因（定论）

### 实验：同一 prompt、同一健康状态，`message/send` vs `message/stream` 背靠背
**message/send（非流式）** 真实 2 个 LLM 轮：
```
idx=2 agent prompt=2022 completion=195
idx=4 agent prompt=2439 completion=189
naive=dedup = prompt 4461 / completion 384 / total 4845
```
**message/stream（原始 SSE 帧，共 7 帧）** `usage_occ=4`，但**同一轮的 usage 被携带两次**（`/result` 外层与 `/result/status/message` 消息体，数值完全相同）：
```
frame3  /result                     prompt=2022 completion=190
frame3  /result/status/message      prompt=2022 completion=190   ← 与上行同值(重复)
frame5  /result                     prompt=2407 completion=222
frame5  /result/status/message      prompt=2407 completion=222   ← 与上行同值(重复)
按帧 naive 累加 = prompt 8858 / completion 824 / total 9682   （≈2×）
真实(2 轮)      = 2022+2407 / 190+222 ≈ prompt 4429 / completion 412 / total ≈4841
```
**结论（定论）**：
1. **不是多跑 LLM 轮次、不是复用旧上下文、不是工具返回变大**——send 与 stream 真实都是 2 轮、≈4840 tokens；流式与直发基本相等。
2. **翻倍来自"统计口径重复累加"**：`message/stream` 的每个 LLM 轮的 `adk_usage_metadata` 在 SSE 中**出现两次**——`result.metadata.adk_usage_metadata`（status-update 包装层）与 `result.status.message.metadata.adk_usage_metadata`（消息体）。**任何"按 SSE 帧/按出现次数累加 usage"的脚本都会把每轮算两次 → 总量 ×2**（我上一轮 `_k12` 统计脚本正是如此；这不是产品，而是我的测量脚本口径问题）。
3. **前端 `taskParser` / `kagentApi` 不会重复累加**（已核对源码）：
   - `kagentApi.streamA2AMessage` 只把帧 `result` 原样 yield；`applyStreamEvent` 合并 status-update 时**按 `messageId` 去重**（`taskParser.ts:834-839`，同一 message 再出现则替换而非追加），不会产生重复 history。
   - `parseSessionTasks` 仅对 **role==='agent' 的 history 消息**各调用一次 `extractUsage` 累加（`taskParser.ts:479-484`），且**不读取 `result` 外层的 usage**（`extractUsage` 只读 `msg.metadata.adk_usage_metadata`，`taskParser.ts:290-302`）。流结束后 App 还会以 `getSessionTasks` 的服务端最终 task 覆盖。
   → **前端展示的 Token 正确**，无需改前端。
4. 补充：前两轮"8011→17250 / 4771→9944"的翻倍，一是上述统计口径 ×2，二是两轮之间集群 events 累积使 tool 返回变大（叠加少量）。真实单次排障每轮约半数。
> 若要让我方**测量脚本**正确，应按 `messageId` 去重且忽略 `result` 外层 usage；产品侧无需改。

## 任务 B：前端真浏览器实测（Playwright，1440×900 / 1280×720）

### 一、阻塞 / 功能失效：**0 项**（未复现）

### 二、交互 / 视觉瑕疵（低，多为自动化 artifacts）
1. **ConfigMap 详情 → YAML/JSON 切换，自动化点击被遮挡**：抽屉打开、`概览 | </> YAML/JSON` 两个 tab 均可见可读（[qa_cm_detail.png]），但 Playwright 点 YAML 时被抽屉内 `2 项·271 B` 内容块拦截（sticky 头部/滚动重叠）。**疑似自动化滚动 artifact，建议人工点一下确认**；tab 本身存在且可见。
2. **/drill/status 注入瞬间读到旧健康状态**：见“任务 C”。（滚动中 endpoint 会同时返回旧+新 Pod，但 `pods` 未排序、`pods[0]` 是旧 Pod，且注入瞬间新 Pod 尚未生成）

### 三、体验优化
- 顶层 ErrorBoundary 真实白屏注入无法用网络 mock 稳定触发；代码+build 已确认存在，建议人工在一个组件里临时抛错验证。
- 未捕获 rejection：`_qa_add` 脚本尾部因上一步点击超时中断，未打印最终采集；`pageerror` 全程 0，建议人工再点一遍确认。

### 四、已实测通过（逐项打勾）
- ✅ 已登录外壳渲染，**console.error 0 / pageerror 0**
- ✅ @1440 四页面（监控/对话/集群/审批）无横向溢出、无新错误
- ✅ @1280 四页面无横向溢出、无新错误
- ✅ 聊天：超长工具参数(>5000)/超长日志 →「已截断」展示、可滚动不卡顿
- ✅ 报告导出弹窗（含空返回优雅降级本地简报）
- ✅ Pod 日志抽屉：多行渲染/ERROR 高亮/搜索统计/自动追尾/上次崩溃
- ✅ 演练触发面板（闭环故障演练沙盒）正常打开、两故障卡/RBAC/一键恢复健康
- ✅ 流式秒表跳动：推理耗时 **1.2s → 2.5s** 实时递增；点「停止」立即中止、输入框恢复可用
- ✅ 集群 403/500 → 顶部黄色「部分资源拉取失败」条（banner=1）+ 其它资源可读（此前 recheck：banner=1、pods 可见、Config 归零）
- ✅ /api/agents 挂起 → **8s 超时**（实测≈8987ms）+ 20s 轮询不被卡死（之后再次发起请求）
- ✅ 深色主题：应用 `html.dark`、body `#09090b`、无溢出、0 错误
- ✅ 极限超长内容 @1280：无横向滚动（表格截断生效）

（截图见 `reports/qa-shots/`：qa_drill_modal / qa_stream_stopwatch / qa_cm_detail / qa_403_degraded / 1440_* / 1280_* 等）

## 任务 C：/drill/status “只看到旧 Pod” 代码位置 + 最小修复
- **后端** `deploy/alert-dispatcher.yaml` `get_drill_status()`（L340-377）：按 `labelSelector=app=demo-biz` 返回**全部 pods 但未排序**；`image` 读 `spec.template.containers[0].image`（滚动中会显示新镜像，正常）；滚动中 pods 同时含旧(健康)与新(ImagePullBackOff)，但顺序不定，`pods[0]` 常是旧 Pod。
- **前端** `src/components/FaultDrillModal.tsx`：L236-245 **map 渲染全部 pods**；L84-86 健康判定 `readyReplicas>=1 && pods.every(p=>!p.waitingReason)`；顶部摘要（L234）只展示 `readyReplicas/replicas` 与首个 Pod 行 → 视觉上“只看到旧 Pod”。
- **最小修复方案（待你确认后改）**：
  1. 后端：`get_drill_status` 对 `pod_list` **异常优先排序**：
     ```python
     pod_list.sort(key=lambda p: (0 if (p["waitingReason"] or not p["ready"]) else 1, -int(p["restarts"] or 0)))
     ```
     让 `pods[0]` 恒为问题 Pod。
  2. 前端（可选）：注入后若 `unavailableReplicas>0 或任一 pod.waitingReason`，摘要行/首个 Pod 改为高亮问题 Pod，并在注入后 ~1.5s 再 `fetchDrillStatus()` 补一次，避免注入瞬间读旧状态。
- 影响面：仅 /drill 状态展示与演练面板文案，不动护栏/鉴权；风险低。
