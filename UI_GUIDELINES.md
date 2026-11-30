# KubeSight UI 规范（UI_GUIDELINES）

> 目标：把 KubeSight 现有「**克制暗黑 + 平滑实时图表 + 低干扰单入口**」的视觉语言沉淀成结构化规范。
> 后续让 AI 迭代/新增页面时，**直接把本文件投喂给模型**即可，避免改出花哨霓虹、重阴影叠影、乱动效。
> 令牌（token）唯一来源：`src/index.css`（`:root` 亮色 / `html.dark` 暗色）与 `src/config/brand.ts`。

## 1. 设计原则（硬约束，不可违背）
- **克制、干净、信息密度清爽**：禁止赛博霓虹、多重发光、重投影叠影、干扰性描边与花边。
- 深浅双主题共用同一套**语义 token**，组件内**禁止硬编码十六进制颜色 / 阴影**。
- **单入口、低干扰**：全局操作集中在左侧栏 + `Ctrl+K` 命令面板；**不在每张卡片堆重复操作按钮**。
- 一切写操作走**人工审批（HITL）**门控；界面只负责发起与展示「改前→改后 Diff」，不直接执行。
- 动效只服务于「跟手与连续」，短、快、克制：**120–200ms**，统一缓动 `cubic-bezier(0.22, 1, 0.36, 1)`。

## 2. 配色 token（语义变量，禁止绕过）
| 令牌 | 亮色 | 暗色 | 用途 |
|---|---|---|---|
| `--ks-canvas` | `#f6f7f9` | `#09090b` | 页面底色 |
| `--ks-surface` | `#ffffff` | `#121216` | 卡片 / 面板 |
| `--ks-surface-hover` | `#fafbfd` | `#17171d` | 卡片悬浮 |
| `--ks-well` | `#f2f4f7` | `#0c0c0f` | 内凹容器 / 预格式底 |
| `--ks-code-bg` | `#f4f6f9` | `#0d0d11` | 代码块 |
| `--ks-sidebar` | `#f0f2f5` | `#0d0d10` | 侧栏 |
| `--ks-border-subtle / --ks-border / --ks-border-strong` | `rgba(15,23,42,.075/.115/.22)` | `rgba(255,255,255,.08/.115/.22)` | 描边三级 |
| `--ks-ink` | `#0f131a` | `#f4f5f8` | 主文字 |
| `--ks-ink-2` | `#3b4454` | `#c2c5d3` | 次文字 |
| `--ks-muted` | `#5c6576` | `#9397a8` | 弱化 / 说明 |
| `--ks-cta / -hover / -fg` | `#111318 / #262a33 / #fff` | `#f0f0f3 / #fff / #09090b` | 主按钮（**暗色为浅底深字**） |
| `--ks-ok / -ink` | `#10b981 / #047857` | `#3ecf8e / #6ee7b7` | 正常 / 成功 |
| `--ks-warn / -ink` | `#d97706 / #b45309` | `#e5a93c / #f2c777` | 警戒 |
| `--ks-err / -ink` | `#e11d48 / #be123c` | `#e55353 / #f5a3a3` | 故障 |
| `--ks-info / -ink` | `#2563eb / #1d4ed8` | `#60a5fa / #93c5fd` | 信息 / 运行中 |
| `--ks-chart-1/2/3` | `#2563eb / #7c3aed / #0891b2` | `#60a5fa / #a78bfa / #22d3ee` | 图表主序列 |
| `--ks-chart-grid / --ks-track` | `rgba(15,23,42,.065/.08)` | `rgba(255,255,255,.065/.08)` | 网格 / 轨道 |

> 组件里请用 Tailwind 语义类（见 `@theme inline` 映射）：`bg-surface text-ink border-line text-muted bg-chip text-ok-ink bg-err-soft` 等。**不要写 `bg-[#fff]` 这类硬编码**。

## 3. 字体与数字
## 3. 字体与数字（全站单一同源字体，禁外网 CDN）
- **唯一 UI 字体**：`"Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", sans-serif`（本地打包 `@fontsource/noto-sans-sc` 400/500/600，离线/局域网可用）。中文、英文、数字统一同一字形；**彻底禁用 Inter / Plus Jakarta 等纯英文字体，禁止 `fonts.googleapis` 等外部字体 CDN 链接**。
- **等宽字体仅限代码/日志/原始参数返回**：YAML/JSON 视图、Pod 日志终端、工具原始参数/返回代码块用 `JetBrains Mono`。普通 UI（导航、会话标题、时间、数量徽章、状态文字、按钮、普通资源名）**一律不用 `font-mono`**，数字对齐只用 `tabular-nums`。
- 字重基准 **450**（标题可用 500/600）。
- **字号底线（正文下限 12px，禁止偏小发虚的蚂蚁字）**：
  - 主导航 / 会话标题 / 按钮文案 / 输入框正文 / 推荐指令：**14px（`text-sm`）**；
  - 次级说明 / 智能体简介 / 工具列表项 / 分组标题：**13px（`text-[13px]`）+ `leading-relaxed`**；
  - 时间戳 / 数量徽章 / 辅助提示：**12px（`text-xs`）** 底线；全站不得出现 < 12px 的中文；中文正文 `tracking-normal`。
- 所有会变动/对齐的数字加 `tabular-nums`（等宽数字），避免跳动。

## 4. 圆角 / 间距 / 阴影
- 圆角：卡片 `rounded-xl ~ 2xl`；chip/输入 `rounded-md ~ lg`；状态胶囊 `rounded-full`；缩略块 `rounded`。
- 间距：容器内边距 `px-2.5~4 / py-2~3`；卡片间距 `gap-2~4`；区块间距 `space-y-6~8`。
- 阴影只用 token：`--ks-card-shadow`（静）、`--ks-card-shadow-hover`（悬浮）、`--ks-modal-shadow`（弹窗）。暗色阴影含 1px 内高光。

## 5. 实时图表与动效规范
- 过渡统一：`transform / background / border / box-shadow` **120–180ms**，缓动 `cubic-bezier(0.22,1,0.36,1)`。
- 卡片悬浮 `translateY(-1px)` + 悬浮阴影；按下 `scale(0.97)`（`.ks-tap`）/ `scale(0.992)`（`.ks-card-interactive`）。
- 弹窗 `ks-pop` 170ms `cubic-bezier(0.16,1,0.3,1)`；列表进场 `animate-fade-in` 160ms。
- 主题切换时给 `html[data-theme-switching]` **全局禁用过渡**，避免闪烁。
- **实时曲线用 Fritsch-Carlson 单调三次贝塞尔**（`src/lib/chartCurve.ts`）：平滑、圆润、无过冲、不造假峰。
- 数值刷新建议 **≥1s 节流** + `useAnimatedNumber` 平滑过渡，**禁止逐帧跳变闪烁**导致视觉疲劳。
- 图表：细网格（`--ks-chart-grid`）、面积渐变、悬停联动读数、图例支持**单曲线独立开关**；环形/条形只用语义色。

## 6. 低干扰交互约定
- 全局入口唯一：左侧栏 + `Ctrl+K` 命令面板；卡片内**最多一个主操作**，其余收进详情抽屉 / 右键菜单。
- 长文本一律「**截断 + 按需展开/复制**」：工具参数预览 ≤4000 字、返回 ≤5000 字（统一在 `src/lib/truncation.ts` 的 `TRUNC`）。
- 非侵入提醒用右上角 Toast（可一键直达），不用模态打断。
- 写操作只发起「审批请求」，界面展示改前/改后 Diff，不静默执行。

## 7. 给 AI 的「红线」清单（逐条自检）
1. 只用语义 token 类，不硬编码颜色/阴影。
2. 深/浅两套主题都要一致、都要适配（不要只改暗色）。
3. 新增动效 ≤200ms、统一缓动；不引入霓虹 / 多重发光。
4. 数字加 `tabular-nums`；实时值平滑过渡、不跳变。
5. 不堆重复按钮；遵守单入口与 HITL。
6. 文案用简洁中文，标点统一；新增组件补一行中文用途注释。
