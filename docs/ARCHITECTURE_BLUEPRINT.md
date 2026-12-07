# KubeSight 平台演进与日志洞察正式架构蓝图

> **版本**：v1.0（Phase 1 基线蓝图）  
> **状态**：已定稿 — 对应架构选型 **A + 路线 1**（`VictoriaLogs` + `kubesight-core` Go 平台核心 + `Vector` Rust 采集器）  
> **适用仓库**：`e:\anti\kubesight-ui`（当前主干 `v1.3.3`）

---

## 1. 战略定位与演进原则

### 1.1 品牌与产品演进策略
- **短期保留 KubeSight 品牌与现有外壳**：在现有 KubeSight 监控 / 集群资源 / AI SRE 排障 / 审批中心 / AegisOps 安全研判五大工作区基础上，以一级导航模块形式生长 **「日志洞察（Log Insights）」** 及后续主机/基础设施支柱；待多支柱成熟后，再平滑升级为统一可观测与运维平台母品牌。
- **技术路线锁定（A + 路线 1）**：
  - **存储与查询引擎（A）**：采用 **VictoriaLogs** 作为统一日志引擎（单二进制、极低内存占用、原生结构化字段索引与 LogsQL 管道聚合，高度契合当前单节点 12C / 15GiB k3s 环境及后续扩展）。
  - **平台核心服务（路线 1）**：新建纯 Go 标准库服务 **`kubesight-core`** 作为未来平台核心（Phase 1 聚焦日志写入安全网关与查询 BFF，同时在领域层预留多主机注册、心跳与采集器管理接口；现有 `kubesight-auth`、`alert-dispatcher`、`mcp-guard`、`cluster-mgr`、`aegis-bridge` 等 Python 服务在 Phase 1 保持稳定运行，不强行重构）。
  - **采集代理**：采用 **Vector (Rust)** 作为集群内外统一日志采集器（极低资源占用、本地磁盘缓冲、Gzip 批量推送、原生 JSON/Nginx 解析）。

### 1.2 三条强制落地红线（不可妥协）
1. **数据写入安全边界**：
   - **VictoriaLogs 严禁暴露公网或 NodePort**，仅以集群内部 `ClusterIP` 运行，且不配置任何 Nginx 反向代理路由。
   - 所有集群内（k3s Nginx / 宿主机）与外部主机（VPS / 云主机）采集数据**统一推送至 `kubesight-core` 的 `POST /ingest/v1/logs`**。
   - 由 Go 侧统一执行 **Token 常量时间鉴权**、**Token + 来源 IP 双维度令牌桶限流**、**解压前后双体积上限防 Zip-Bomb**、以及 **强制覆写 `host_id` 与校验/补齐 `source_type`** 后，再转发入库 VictoriaLogs。
2. **分期交付控范围**：
   - **Phase 1（当前里程碑）**：跑通「Nginx JSON 访问日志 → Vector 采集 → `kubesight-core` 写入/查询 BFF → VictoriaLogs → Cloudflare 风格日志洞察页」完整闭环。
   - **Phase 2**：外部主机注册、Agent 心跳管理、采集配置下发、Token 轮换管理，以及按收益逐步迁移现有 Python 服务能力至 `kubesight-core`。
   - **Phase 3**：跨支柱联动（日志异常 → AI SRE 根因分析 / AegisOps 安全研判 / 告警联动）。
3. **统一数据字段与降噪**：
   - 确立 **Canonical Log Schema v1**（至少包含 `timestamp`、`host_id`、`source_type`、`host`、`method`、`path`、`status`、`latency_ms`、`client_ip` 等核心字段，并派生 `status_class`、`is_static`、`is_internal_poll`）。
   - 在写入侧自动标记静态资源与 KubeSight 自身轮询流量，并在查询 BFF 与前端预留 **「排除静态资源」** 与 **「排除自身轮询接口」** 一键快捷开关，确保 Top 路径排行与状态趋势图干净可读。

---

## 2. 系统总体拓扑与信任边界

```mermaid
flowchart TB
    subgraph External["外部主机 / 边缘节点 (不可信网络)"]
        ExtNginx["外部 Nginx JSON 日志"] --> ExtVec["Vector (Rust)<br/>gzip + Bearer Token"]
    end

    subgraph Cluster["k3s 集群 (12C / 15GiB)"]
        subgraph Edge["统一入口层 (Nginx :80)"]
            Browser["浏览器 (LAN / CF Tunnel)"] --> GW["kubesight-ui Nginx 网关"]
            GW -->|"auth_request /_auth_verify"| Auth["kubesight-auth (:8085)"]
        end

        LocalNginx["kubesight-ui Nginx JSON 日志"] --> LocalVec["Vector DaemonSet/Sidecar<br/>Bearer Token"]

        subgraph CorePlane["平台核心层 (kagent ns, ClusterIP Only)"]
            Core["kubesight-core (Go 1.23, :8090)<br/>────────────────────<br/>写入平面: /ingest/v1/logs<br/>  · Token 鉴权 (SHA-256 常量时间)<br/>  · Token + IP 双维限流<br/>  · 防 Zip-Bomb / 批量上限<br/>  · 强制补齐/覆写 host_id & source_type<br/>  · 降噪标注 + Schema 规范化<br/>────────────────────<br/>查询平面: /api/v1/logs/*<br/>  · 参数化安全 LogsQL 编译<br/>  · 禁止原始管道注入<br/>  · 聚合/分面/时序/详情 BFF"]
        end

        subgraph StoragePlane["内部存储层 (绝对隔离，禁止外部直连)"]
            VL["VictoriaLogs (:9428)<br/>ClusterIP Only / PVC 持久化<br/>retention=14d~30d"]
        end

        ExtVec -->|"HTTPS /ingest/v1/logs<br/>Bearer Token"| GW
        GW -->|"/ingest/v1/logs<br/>(直通 Go 侧鉴权与限流)"| Core
        LocalVec -->|"ClusterIP :8090<br/>/ingest/v1/logs"| Core
        GW -->|"/core/v1/logs/*<br/>(强制 auth_request 会话鉴权)"| Core
        Core -->|"内网 HTTP<br/>/insert/jsonline<br/>/select/logsql/*"| VL
    end
```

### 2.1 三层信任域划分

| 信任域 | 包含组件 | 准入控制 | 禁止事项 |
|---|---|---|---|
| **写入入口域（Ingest Plane）** | `POST /ingest/v1/logs` | Go 侧 `Authorization: Bearer` / `X-Ingest-Token` 鉴权（Fail-Closed）；Token 级与 IP 级双令牌桶限流；Body 与 Gzip 解压上限 4 MiB；单批上限 2000 条 | 禁止 URL Query 传 Token；禁止未鉴权写入；禁止客户端伪造 `host_id` 或越权 `source_type` |
| **查询入口域（Query BFF Plane）** | `GET/POST /api/v1/logs/*` | Nginx 强制 `auth_request /_auth_verify` 校验 KubeSight 登录会话；Go 侧严格白名单字段校验与参数化 LogsQL 转义；时间跨度上限 30 天、单次条数上限 1000 条 | 禁止前端直接透传任意 LogsQL 管道；禁止直连 VictoriaLogs `:9428` |
| **存储引擎域（Storage Plane）** | `VictoriaLogs` (`:9428`) | 仅 ClusterIP 可达，仅 `kubesight-core` 访问（后续可配 NetworkPolicy 限制 Pod Selector） | 禁止 NodePort / LoadBalancer / Ingress / Nginx 反代暴露 |

---

## 3. 统一仓库目录结构（Monorepo）

在不影响现有前端 SPA（`src/`）、现有 Python 微服务（`deploy/*.yaml`）及全部自动化测试（`tests/`）的前提下，引入清晰的 `services/` 服务目录与 `docs/` 架构文档目录：

```text
e:\anti\kubesight-ui\
├── docs/
│   ├── DEPLOYMENT.md                     # 现有全栈部署说明
│   └── ARCHITECTURE_BLUEPRINT.md         # [新增] 正式架构蓝图（本文档）
├── services/
│   └── kubesight-core/                   # [新增] Go 1.23 平台核心服务（零外部依赖，纯标准库）
│       ├── go.mod                        # module github.com/lly-1122/kubesight/services/kubesight-core
│       ├── Dockerfile                    # 多阶段构建（golang:1.23-alpine -> scratch 非 root，约 9MB）
│       ├── README.md                     # 本地构建、配置、API 与测试速查
│       ├── cmd/
│       │   └── kubesight-core/
│       │       └── main.go               # 入口：配置加载、依赖装配、信号监听与优雅停机
│       └── internal/
│           ├── config/
│           │   ├── config.go             # 环境变量 / Token JSON 配置加载与 Fail-Closed 校验
│           │   └── config_test.go
│           ├── schema/
│           │   ├── log_event.go          # Canonical Schema v1 定义、Nginx/Vector 规范化、VL 行反序列化
│           │   ├── noise.go              # 静态资源 + KubeSight 自身轮询降噪分类器（安全方法判定）
│           │   └── log_event_test.go
│           ├── security/
│           │   ├── token_auth.go         # SHA-256 常量时间 Token 鉴权（绑定 host_id / source_type 白名单）
│           │   ├── ratelimit.go          # 并发安全令牌桶限流（Token + IP 双维，带 LRU/TTL 防 OOM）
│           │   └── security_test.go
│           ├── vlogs/
│           │   ├── client.go             # VictoriaLogs HTTP 读写客户端（jsonline / query / hits / field_values / ready）
│           │   ├── query_builder.go      # 结构化筛选 -> 防注入 LogsQL 编译器（字段白名单 + 引号/正则安全转义）
│           │   └── client_test.go
│           ├── ingest/
│           │   ├── handler.go            # POST /ingest/v1/logs（鉴权/限流/防 Zip-Bomb/批量规范化/转发 VL）
│           │   └── handler_test.go
│           ├── query/
│           │   ├── handler.go            # 日志查询 BFF（/query, /hits, /facets, /summary, /schema）
│           │   └── handler_test.go
│           ├── hosts/                    # [Phase 2 预留] 主机注册表与心跳域契约（Phase 1 仅接口定义）
│           │   └── registry.go
│           └── server/
│               ├── server.go             # HTTP 路由、安全头/RequestID/Recover/访问日志中间件、/healthz /readyz
│               └── server_test.go        # 端到端 HTTP 集成测试（覆盖鉴权/限流/写入/查询/错误映射）
├── deploy/                               # 现有 K8s 清单（Phase 1 后续补充 deploy/logs/ 部署 VictoriaLogs + Vector + kubesight-core）
├── src/                                  # 现有 React 19 前端（Phase 1 后续补充 LogInsightsPage 与 logsApi.ts）
└── tests/                                # 现有前端单测、E2E 与 Python 护栏单测
```

---

## 4. 统一结构化日志 Schema v1 与降噪规范

### 4.1 Canonical LogEvent v1 字段定义

所有经过 `POST /ingest/v1/logs` 的日志都会被 `internal/schema` 规范化为以下统一模型再写入 VictoriaLogs：

| 字段名 | 类型 | 必填/权威来源 | VictoriaLogs 映射 | 说明 |
|---|---|---|---|---|
| `timestamp` | `string` (RFC3339Nano UTC) | 自动解析/兜底当前 UTC | `_time_field=timestamp` | 兼容 RFC3339、Nginx `$time_iso8601`、Unix 秒/毫秒；统一转 UTC |
| `host_id` | `string` | **Go 侧按 Token 强制覆写** | `_stream_fields` (1/2) | 采集主机/网关唯一标识（如 `k3s-master-01`、`hk-vps-edge`），客户端无法伪造 |
| `source_type` | `string` | **Go 侧强制补齐/白名单校验** | `_stream_fields` (2/2) | 日志源类型（如 `nginx_access`、`nginx_error`、`systemd`、`app_json`） |
| `host` | `string` | Payload 归一化 | 普通索引字段 | HTTP `Host` 域名或目标服务主机名（自动去端口与控制字符） |
| `method` | `string` | Payload 归一化（大写） | 普通索引字段 | HTTP 方法（`GET`/`POST`/`PUT`/`DELETE` 等） |
| `path` | `string` | Payload 归一化（剥离 Query） | 普通索引字段 | 纯 URL 路径（自动拆分 `path` 与 `query_string`，防止 Top Path 基数爆炸） |
| `query_string` | `string` | 可选（截断 ≤1024） | 普通索引字段 | URL 查询参数部分（便于排障同时不污染 `path` 分面排行） |
| `status` | `int` | Payload 归一化 | 普通索引字段 | HTTP 状态码（如 `200`、`404`、`502`） |
| `status_class` | `string` | **Go 侧派生** | 普通索引字段 | `1xx` / `2xx` / `3xx` / `4xx` / `5xx` / `other`（支撑状态趋势图与快捷筛选） |
| `latency_ms` | `float64` | Payload 归一化（保留 3 位小数） | 普通索引字段 | 请求耗时（毫秒）；若仅传入 Nginx 秒级 `request_time`，自动换算 `×1000` |
| `client_ip` | `string` | Payload 归一化（`netip` 校验） | 普通索引字段 | 真实客户端 IP（优先 `cf_connecting_ip` / `http_cf_connecting_ip`，回退 `client_ip` / `x_forwarded_for` 首跳 / `remote_addr`） |
| `level` | `string` | Payload 归一化 / 状态码派生 | 普通索引字段 | `debug`/`info`/`warn`/`error`/`fatal`（HTTP 无显式级别时：`>=500→error`，`>=400→warn`，其余 `info`） |
| `message` | `string` | Payload 或自动合成 | `_msg_field=message` | 全文检索主字段；HTTP 日志缺省时自动合成 `"GET /api/agents 200 12.4ms"` |
| `bytes_sent` | `int64` | 可选 | 普通索引字段 | 响应字节数（Nginx `$body_bytes_sent` / `$bytes_sent`） |
| `user_agent` | `string` | 可选（截断 ≤512） | 普通索引字段 | 客户端 UA |
| `referer` | `string` | 可选（截断 ≤512） | 普通索引字段 | Referer 来源 |
| `request_id` | `string` | 可选（截断 ≤128） | 普通索引字段 | 链路追踪 / Nginx `$request_id` / Cloudflare `Ray-ID` |
| `protocol` | `string` | 可选 | 普通索引字段 | 协议版本（`HTTP/1.1`、`HTTP/2.0`） |
| `upstream_addr` | `string` | 可选 | 普通索引字段 | 上游后端地址 |
| `upstream_status` | `string` | 可选 | 普通索引字段 | 上游响应状态码 |
| `upstream_latency_ms` | `float64` | 可选 | 普通索引字段 | 上游耗时（毫秒；兼容秒级 `upstream_response_time` 自动换算） |
| `country` | `string` | 可选 | 普通索引字段 | 国家/地区码（如 Cloudflare `CF-IPCountry`） |
| `cache_status` | `string` | 可选 | 普通索引字段 | 缓存状态（如 `dynamic`/`HIT`/`MISS`） |
| `service` | `string` | 可选 | 普通索引字段 | 逻辑服务名（如 `kubesight-ui`、`kagent`） |
| `is_static` | `bool` | **Go 侧降噪分类器计算** | 普通索引字段 | 是否为静态资源请求 |
| `is_internal_poll` | `bool` | **Go 侧降噪分类器计算** | 普通索引字段 | 是否为 KubeSight 自身探活/轮询请求 |
| `attrs` | `map[string]string` | 可选（≤32 键，值 ≤1024） | `attrs.<key>` | 受限扩展字段，自动过滤 `_time`/`_msg`/`_stream`/`host_id`/`source_type` 等保留键 |

> **为什么 `_stream_fields` 仅选择 `host_id,source_type`？**  
> VictoriaLogs 官方要求 `_stream_fields` 必须保持**低基数**（避免高基数流碎片化影响压缩与查询性能）。将 `host_id` 与 `source_type` 设为流字段，既能按主机与数据源实现极速流剪枝，又能确保即使单节点有数万个不同 `path` 或 `client_ip` 也不会造成流膨胀。

### 4.2 双层降噪规则（Noise Classifier）

1. **静态资源判定（`is_static=true`）**：
   - 仅针对安全只读方法（`GET` / `HEAD` / `OPTIONS` / 空方法）。
   - 命中静态路径前缀：`/assets/`、`/static/`、`/fonts/`、`/icons/`、`/favicon`。
   - 或命中静态扩展名（忽略大小写，基于剥离 Query 后的纯 `path`）：`.js`、`.mjs`、`.css`、`.map`、`.png`、`.jpg`、`.jpeg`、`.gif`、`.svg`、`.ico`、`.webp`、`.avif`、`.woff`、`.woff2`、`.ttf`、`.eot`、`.otf`、`.wasm`。
2. **自身轮询与探活判定（`is_internal_poll=true`）**：
   - **安全铁律**：
     - 含路径穿越特征（`..`、`%2e`、`\`、`%5c`）的请求**永不**被标记为静态资源或轮询噪声（防止攻击探测借 `/assets/../../` 隐藏）。
     - 除 KubeSight 自身只读日志查询接口的 `POST`（精确匹配 `/core/v1/logs/{query,hits,facets,summary}` 与 `/api/v1/logs/{query,hits,facets,summary}`）外，仅 `GET` / `HEAD` / `OPTIONS` 可被判定为轮询噪声；任何其他 `POST` / `PUT` / `PATCH` / `DELETE` 写操作永不隐藏。
   - 默认命中路径（直接对应 KubeSight 真实高频轮询）：
     - 精确路径：`/_auth_verify`、`/auth/status`、`/healthz`、`/readyz`、`/livez`、`/metrics`、`/prom/api/v1/query`、`/prom/api/v1/query_range`、`/prom/api/v1/alerts`、`/prom/api/v1/rules`、`/prom/api/v1/targets`、`/dispatcher/alerts`、`/dispatcher/am/alerts`、`/dispatcher/am/silences`、`/guard/status`、`/aegis/status`
     - 前缀路径：`/headlamp/clusters/`、`/core/v1/logs/`、`/api/v1/logs/`
   - 支持通过配置追加自定义静态前缀与轮询路径。
3. **查询侧一键降噪**：
   - 查询请求参数 `exclude_static=true` 编译为 `-is_static:="true"`；
   - `exclude_internal_poll=true` 编译为 `-is_internal_poll:="true"`；
   - 前端日志洞察页默认提供两个独立切换芯片（Chip），并可与路径、状态码、来源 IP、主机等筛选条件自由叠加。

---

## 5. `kubesight-core` HTTP API 契约

### 5.1 写入接口（Ingest Plane）

#### `POST /ingest/v1/logs`
- **认证**：`Authorization: Bearer <token>` 或 `X-Ingest-Token: <token>`（缺失/无效一律 `401 Unauthorized`）。
- **限流**：Token 级与来源 IP 级双维令牌桶，超限返回 `429 Too Many Requests` + `Retry-After` + `X-RateLimit-Remaining`。
- **请求体格式**：
  - 支持 `Content-Encoding: gzip`（严格限制解压后体积 ≤ `MaxIngestBodyBytes`，默认 `4 MiB`，超限返回 `413 Payload Too Large`）。
  - 自动兼容 **JSON Array**（`[{...},{...}]`，Vector `http` sink 默认格式）、**NDJSON**（每行一个 JSON）、以及 **单条 JSON 对象**（`{...}`）。
  - 单批最多 `MaxIngestBatchEvents` 条（默认 `2000`，超限返回 `413`）。
- **响应（`202 Accepted`）**：
  ```json
  {
    "status": "accepted",
    "ingested": 128,
    "host_id": "k3s-master-01",
    "source_types": ["nginx_access"],
    "duration_ms": 4.21
  }
  ```
- **错误语义**：
  - `400 Bad Request`：JSON 非法、空批、非法参数
  - `401 Unauthorized`：缺少或无效 Token
  - `403 Forbidden`：Token 尝试写入不在 `allowed_source_types` 白名单内的 `source_type`
  - `413 Payload Too Large`：请求体/解压后体积或批量条数超限
  - `429 Too Many Requests`：触发 Token 或 IP 限流
  - `502 Bad Gateway` / `503 Service Unavailable`：VictoriaLogs 不可达或返回错误

### 5.2 查询 BFF 接口（Query Plane，对应 Cloudflare 风格日志洞察页）

所有查询接口均支持 `POST`（JSON Body，推荐前端使用）与 `GET`（URL Query，便于 `curl` 调试），共用同一套结构化筛选模型 `LogQueryRequest`：

```json
{
  "start": "1h",
  "end": "now",
  "host_ids": ["k3s-master-01"],
  "source_types": ["nginx_access"],
  "hosts": ["kubesight.example.com"],
  "methods": ["GET", "POST"],
  "status_classes": ["4xx", "5xx"],
  "statuses": [],
  "levels": [],
  "client_ips": [],
  "path_prefix": "/api/",
  "path_exact": "",
  "exclude_paths": [],
  "min_latency_ms": 100,
  "search": "timeout",
  "exclude_static": true,
  "exclude_internal_poll": true,
  "filters": [
    { "field": "cache_status", "op": "eq", "value": "dynamic" }
  ],
  "limit": 100,
  "offset": 0,
  "sort": "desc"
}
```

| 端点 | 对应 UI 区域 | VictoriaLogs 底层调用 | 核心返回结构 |
|---|---|---|---|
| `POST/GET /api/v1/logs/query` | 主日志表格 + 展开 JSON 详情抽屉 | `POST /select/logsql/query` (`sort by (_time desc)`) | `{ items: LogEvent[], count, has_more, limit, offset, start, end, compiled_query, duration_ms }` |
| `POST/GET /api/v1/logs/hits` | 顶部时间序列趋势图（按 `status_class`/`method`/`host_id` 分组） | `POST /select/logsql/hits` | `{ step, group_by, total, series: [{ key, fields, timestamps, values, total }], duration_ms }` |
| `POST/GET /api/v1/logs/facets` | 左侧分面排行栏（Top Path / Status / Method / Host / Client IP，含占比进度条） | 并发 `POST /select/logsql/query`（`-<field>:="" \| stats by (<field>) count() as hits \| sort by (hits desc, <field> asc) limit N`）+ 轻量 `stats count()`（受限并发 + 错即取消） | `{ total_hits, facets: [{ field, values: [{ value, hits, pct }] }], duration_ms }` |
| `POST/GET /api/v1/logs/summary` | 顶部 KPI 概览卡（总请求、4xx/5xx、错误率、P50/P95/P99、独立 IP/路径） | `POST /select/logsql/query` + `stats` 管道 | `{ total, ok_2xx, redir_3xx, err_4xx, err_5xx, error_rate_pct, avg_latency_ms, p50_latency_ms, p95_latency_ms, p99_latency_ms, unique_ips, unique_paths }` |
| `GET /api/v1/logs/schema` | 前端筛选器字段元数据与默认降噪配置 | 内存元数据 | `{ schema_version: "v1", filterable_fields, facet_fields, group_by_fields, default_noise_rules, limits }` |
| `GET/HEAD /healthz` / `/readyz` | K8s Liveness / Readiness 探针 | `/readyz` 探活 VictoriaLogs `/health` | `/healthz`: `{ status: "ok", service, version }`；`/readyz`: `{ status: "ready", service, victorialogs: "ok" }` |

---

## 6. Nginx JSON 日志格式与 Vector 采集配置蓝图

### 6.1 Nginx JSON `log_format` 规范（Phase 1 实机配置参考）

```nginx
log_format kubesight_json escape=json '{'
    '"timestamp":"$time_iso8601",'
    '"host":"$http_host",'
    '"method":"$request_method",'
    '"request_uri":"$request_uri",'
    '"query_string":"$args",'
    '"status":$status,'
    '"request_time":$request_time,'
    '"upstream_response_time":"$upstream_response_time",'
    '"upstream_status":"$upstream_status",'
    '"upstream_addr":"$upstream_addr",'
    '"bytes_sent":$body_bytes_sent,'
    '"cf_connecting_ip":"$http_cf_connecting_ip",'
    '"client_ip":"$ks_client_ip",'
    '"remote_addr":"$remote_addr",'
    '"user_agent":"$http_user_agent",'
    '"referer":"$http_referer",'
    '"protocol":"$server_protocol",'
    '"request_id":"$request_id",'
    '"country":"$http_cf_ipcountry"'
'}';
```

> **Cloudflare Tunnel 真实客户端 IP 说明**：在 `Cloudflare Tunnel -> Nginx` 链路中，Nginx 侧 `$remote_addr` 为集群内 `cloudflared` Pod IP，真实外网来源 IP 位于 `CF-Connecting-IP` 请求头（`$http_cf_connecting_ip`）。因此：
> - `log_format kubesight_json` 同步输出 `cf_connecting_ip` 与 `$ks_client_ip`，`kubesight-core` 入库规范化（`NormalizeRawEvent`）优先采信 `cf_connecting_ip` / `http_cf_connecting_ip`，缺失时再回退 `client_ip` → `x_forwarded_for` 首跳 → `x_real_ip` → `remote_addr`。
> - `POST /ingest/v1/logs` 的 IP 维度限流（`ExtractClientIP`，`trustProxy=true`）与 `kubesight-auth` 同样优先读取 `CF-Connecting-IP`（其后按 `X-Real-IP` → `X-Forwarded-For` → `RemoteAddr` 回退，在直连 LAN→Nginx 场景下比优先信任 `X-Forwarded-For` 更抗伪造），避免外网采集节点经由同一 `cloudflared` Pod 碰撞到单个 IP 令牌桶。
> - **Phase 1B Nginx 防伪造提示**：若 Nginx 同时承接 LAN 直连与 Cloudflare Tunnel 流量，应在 Nginx 侧仅对来自 `cloudflared` Pod 网段/受信任代理的请求透传或采信 `CF-Connecting-IP`（或对直连 LAN 入口清除客户端自填的 `CF-Connecting-IP`），防止 LAN 客户端伪造该请求头绕过 IP 限流或污染日志 `client_ip`。

### 6.2 Vector (Rust) Sink 推送配置蓝图

```toml
[sources.nginx_access]
type = "file"
include = ["/var/log/nginx/kubesight_access.json.log"]
read_from = "end"

[transforms.parse_nginx]
type = "remap"
inputs = ["nginx_access"]
source = '''
. = parse_json!(.message)
.source_type = "nginx_access"
.service = "kubesight-ui"
'''

[sinks.kubesight_core]
type = "http"
inputs = ["parse_nginx"]
uri = "http://kubesight-core.kagent.svc.cluster.local:8090/ingest/v1/logs"
compression = "gzip"
encoding.codec = "json"
batch.max_events = 200
batch.timeout_secs = 2
auth.strategy = "bearer"
auth.token = "${KUBESIGHT_INGEST_TOKEN}"
buffer.type = "disk"
buffer.max_size = 268435488 # 256 MiB 本地防丢缓冲
```

---

## 7. 单节点资源预算与分期路线图

### 7.1 k3s 单节点（12C / 15GiB）资源预算

| 组件 | CPU Request / Limit | Memory Request / Limit | 磁盘预算 | 说明 |
|---|---|---|---|---|
| `VictoriaLogs` | `50m / 500m` | `128Mi / 512Mi` | `PVC 10Gi`（保留 `14d`） | 仅 ClusterIP；启用 `-retentionPeriod=14d` |
| `kubesight-core` | `20m / 300m` | `32Mi / 128Mi` | 无状态 | 纯 Go 静态二进制，空闲内存 ~10–20 MiB |
| `Vector` | `20m / 200m` | `48Mi / 128Mi` | `256Mi` 缓冲 | 仅采集 Nginx JSON 日志，Phase 1 不扫全集群容器stdout |
| **Phase 1 增量总计** | **`90m` 请求** | **`~208Mi` 请求（上限 `768Mi`）** | **`~10.3Gi`** | 不影响现有 15GiB 节点稳定运行 |

### 7.2 分期交付里程碑

- **Phase 1A（本次交付）**：正式架构蓝图 + 仓库目录结构 + `kubesight-core` 完整读写核心代码（配置/Schema/降噪/鉴权/限流/安全 LogsQL 编译/VictoriaLogs 客户端/Ingest & Query Handlers/全套 Go 单测与集成测试）。
- **Phase 1B（下一步）**：编写 `deploy/logs/` 清单（VictoriaLogs ClusterIP + `kubesight-core` Deployment/Secret + Nginx JSON 日志与 Vector 配置 + Nginx `/core/v1/logs/` 路由），完成容器镜像构建与实机联调。
- **Phase 1C**：在 KubeSight 前端落地 Cloudflare 风格 **「日志洞察（`#/logs`）」** 工作区（左侧分面排行 + 顶部筛选与双降噪快捷芯片 + 状态趋势图 + 日志列表与可展开 JSON 详情抽屉）及 E2E 验收。
- **Phase 2**：启用 `internal/hosts` 域，实现外部主机注册、Agent 心跳巡检、Ingest Token 生命周期管理，并逐步收编现有 Python 旁路微服务。
