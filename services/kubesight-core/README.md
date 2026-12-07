# kubesight-core

`kubesight-core` 是 KubeSight 平台核心服务（Go 1.23 纯标准库、零第三方依赖、静态二进制约 9 MiB），当前承担 Phase 1 日志写入安全网关与查询 BFF 职责，并预留 Phase 2 多主机/Agent 管理扩展域。

详细架构与接口契约见仓库根目录 [`docs/ARCHITECTURE_BLUEPRINT.md`](../../docs/ARCHITECTURE_BLUEPRINT.md)。

## 目录结构

```text
services/kubesight-core/
├── cmd/kubesight-core/main.go    # 启动入口、配置加载与优雅停机
├── internal/
│   ├── config/                   # 环境变量与 Token 表加载（Fail-Closed）
│   ├── schema/                   # Canonical LogEvent v1 规范化 + 静态/轮询降噪分类器
│   ├── security/                 # SHA-256 常量时间 Token 鉴权 + Token/IP 双维令牌桶限流
│   ├── vlogs/                    # VictoriaLogs HTTP 客户端 + 防注入 LogsQL 编译器
│   ├── ingest/                   # POST /ingest/v1/logs 写入处理器
│   ├── query/                    # /api/v1/logs/* 查询 BFF 处理器
│   ├── hosts/                    # Phase 2 预留：主机注册与心跳领域契约
│   └── server/                   # HTTP Router、中间件与 /healthz /readyz
├── Dockerfile
└── go.mod
```

## 关键环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KUBESIGHT_CORE_LISTEN_ADDR` | `:8090` | HTTP 监听地址 |
| `KUBESIGHT_CORE_VLOGS_URL` | `http://victorialogs.kagent.svc.cluster.local:9428` | VictoriaLogs 内部 ClusterIP 地址 |
| `KUBESIGHT_CORE_TOKENS_FILE` | （空） | Ingest Token JSON 文件路径（推荐挂载 K8s Secret） |
| `KUBESIGHT_CORE_TOKENS_JSON` | （空） | 内联 Ingest Token JSON（与 `TOKENS_FILE` 二选一，缺失时 Fail-Closed 拒绝启动） |
| `KUBESIGHT_CORE_MAX_INGEST_BYTES` | `4194304` (4 MiB) | 单次写入请求体上限（同时约束 gzip 压缩前与解压后体积） |
| `KUBESIGHT_CORE_MAX_INGEST_BATCH` | `2000` | 单次请求最大日志条数 |
| `KUBESIGHT_CORE_INGEST_RPS` | `50` | 默认单 Token 每秒请求速率 |
| `KUBESIGHT_CORE_INGEST_BURST` | `150` | 默认单 Token 突发容量 |
| `KUBESIGHT_CORE_INGEST_IP_RPS` | `100` | 单来源 IP 每秒请求速率 |
| `KUBESIGHT_CORE_INGEST_IP_BURST` | `300` | 单来源 IP 突发容量 |
| `KUBESIGHT_CORE_TRUST_PROXY` | `true` | 是否信任反代 `CF-Connecting-IP` / `X-Real-IP` / `X-Forwarded-For` |
| `KUBESIGHT_CORE_QUERY_TIMEOUT` | `15s` | 单次 VictoriaLogs 查询超时 |
| `KUBESIGHT_CORE_MAX_QUERY_LIMIT` | `1000` | 单次查询最多返回条数 |
| `KUBESIGHT_CORE_MAX_QUERY_RANGE` | `720h` (30d) | 单次查询最大时间窗口 |

### Token 配置文件示例（切勿提交真实 Token 到 Git）

```json
[
  {
    "id": "local-k3s-nginx",
    "token": "replace-with-32-byte-random-secret",
    "host_id": "k3s-master-01",
    "default_source_type": "nginx_access",
    "allowed_source_types": ["nginx_access", "nginx_error"],
    "rate_limit_rps": 80,
    "rate_limit_burst": 240
  }
]
```

> 也支持直接配置 `"token_sha256": "<64-hex-sha256>"` 替代明文 `"token"`。

## 本地构建与测试

```bash
go vet ./...
go test -v -count=1 ./...
docker build -t kubesight-core:local .
```
