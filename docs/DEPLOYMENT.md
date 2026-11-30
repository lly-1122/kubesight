# KubeSight v1.1 完整部署指南

本文档介绍如何在 **K3s** 或标准 **Kubernetes** 集群上从零部署 KubeSight v1.1 全栈组件，包括：

- **Prometheus + Alertmanager**（节点/容器指标采集 + 业务异常告警 Webhook）
- **kagent**（CNCF Sandbox AI SRE 智能体编排与人工审批引擎）
- **Headlamp**（集群只读代理，为 KubeSight 提供免 Token 原生资源视图与实时日志）
- **alert-dispatcher**（告警去重派发器 + `biz-test/demo-biz` 安全演练控制器）
- **KubeSight UI**（React SPA + Nginx 统一网关）

---

## 一、环境前置要求

| 项目 | 最低建议配置 | 说明 |
| --- | --- | --- |
| Kubernetes / K3s | `v1.28+` | 推荐单节点 K3s（自带 Traefik Ingress） |
| 节点规格 | `4 vCPU / 8 GB RAM / 30 GB 磁盘` | 含 Prometheus + kagent + Headlamp + UI |
| 命令行工具 | `kubectl`、`helm v3.14+` | 需具备 `cluster-admin` 权限 |
| 前端构建环境 | `Node.js 22+` 或 `Docker 24+` | 本地开发机或集群节点均可构建 |
| 大模型 API | 任意 OpenAI 兼容 / Anthropic / Gemini / Ollama | 推荐 DeepSeek、硅基流动、通义千问或本地 Ollama |

---

## 二、部署方式选择

- **方式 A（推荐，适合 K3s 单节点快速复现）**：使用 `deploy/install.sh` 一键拉起全栈组件。
- **方式 B（适合多节点 / 生产 Kubernetes 集群）**：通过 `Dockerfile` 打包独立镜像并分步应用 Manifest。

---

## 三、方式 A：K3s 单节点一键部署

### 1. 获取源码并构建前端产物

```bash
git clone <你的仓库地址> kubesight
cd kubesight

# 若集群节点未安装 Node.js，可先在本地开发机执行 npm ci && npm run build，
# 然后把整个目录（含 dist/）上传到 K3s 节点
npm ci
npm run build
```

### 2. 运行一键安装脚本

```bash
# 可直接传入大模型配置（也可以不传，装完后在网页左下角「模型与 API Key」中配置）
LLM_PROVIDER="OpenAI" \
LLM_BASE_URL="https://api.deepseek.com/v1" \
LLM_MODEL="deepseek-chat" \
LLM_API_KEY="sk-your-api-key" \
sudo -E bash deploy/install.sh
```

脚本常用可选环境变量：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `KUBECONFIG` | `/etc/rancher/k3s/k3s.yaml` | Kubernetes 配置文件路径 |
| `LLM_PROVIDER` | `OpenAI` | 模型供应商（`OpenAI` / `Anthropic` / `Gemini` / `Ollama`） |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容网关地址 |
| `LLM_MODEL` | `deepseek-chat` | 默认模型 ID |
| `LLM_API_KEY` | 空（跳过） | 若留空，部署后可在网页端填写 |
| `KUBESIGHT_IMAGE` | 空（使用 `hostPath` 挂载 `dist/`） | 若填写镜像名（如 `ghcr.io/you/kubesight-ui:v1.0`），则改用镜像部署 |
| `INSTALL_DRILL_SANDBOX` | `true` | 是否部署 `biz-test/demo-biz` 演练沙盒 |

### 3. 验证部署状态

```bash
kubectl get pods -n kagent
kubectl get pods -n monitoring
kubectl get pods -n headlamp
kubectl get pods -n biz-test
```

确认 `kubesight-ui`、`alert-dispatcher`、`kagent-controller`、`kagent-tools`、`headlamp` 与 Prometheus 相关 Pod 均为 `Running` 后，访问：

- 主控制台：`http://<节点IP>/`
- 原生集群资源台：`http://<节点IP>/#/cluster`
- 审批中心：`http://<节点IP>/#/approvals`

---

## 四、方式 B：多节点 / 生产集群分步部署（容器镜像模式）

如果你使用的是多节点集群（不适合使用单机 `hostPath`），按以下 6 步部署：

### Step 1：创建命名空间

```bash
kubectl create namespace monitoring
kubectl create namespace kagent
kubectl create namespace headlamp
```

### Step 2：安装 Prometheus 与 Alertmanager Webhook 路由

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

helm upgrade --install kube-prom prometheus-community/kube-prometheus-stack \
  -n monitoring \
  -f deploy/kube-prom-values.yaml \
  --wait --timeout 10m
```

> `deploy/kube-prom-values.yaml` 已将所有匹配 `alertname =~ "Business.*"` 的告警自动转发到 `http://alert-dispatcher.kagent.svc.cluster.local:8000/alert`。

### Step 3：安装 kagent

```bash
helm upgrade --install kagent-crds oci://ghcr.io/kagent-dev/kagent/helm/kagent-crds -n kagent --wait
helm upgrade --install kagent oci://ghcr.io/kagent-dev/kagent/helm/kagent -n kagent --wait
```

### Step 4：安装 Headlamp（只读 ServiceAccount + `/headlamp` 子路径）

```bash
helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/
helm repo update

kubectl create serviceaccount headlamp-viewer -n headlamp
kubectl create clusterrolebinding headlamp-viewer-view \
  --clusterrole=view \
  --serviceaccount=headlamp:headlamp-viewer

helm upgrade --install headlamp headlamp/headlamp -n headlamp \
  --set config.inCluster=true \
  --set config.unsafeUseServiceAccountToken=true \
  --set config.baseURL=/headlamp \
  --set serviceAccount.create=false \
  --set serviceAccount.name=headlamp-viewer \
  --set clusterRoleBinding.create=false \
  --wait
```

> **安全说明**：此处为 Headlamp 绑定的是 Kubernetes 内置只读 `view` ClusterRole，保证浏览器端只能查看资源与容器日志，所有变更仍必须通过 kagent 人工审批门控执行。

### Step 5：部署告警派发器、SRE 智能体、RBAC 与演练沙盒

```bash
kubectl apply -f deploy/demo-biz-sandbox.yaml       # 可选：故障演练沙盒 (biz-test/demo-biz)
kubectl apply -f deploy/prometheus-rules.yaml       # 业务异常告警规则
kubectl apply -f deploy/nginx-configmap.yaml        # KubeSight 统一反向代理网关
kubectl apply -f deploy/alert-dispatcher.yaml       # 告警派发与演练控制器
kubectl apply -f deploy/kubesight-stack.yaml        # RBAC + 3 个 SRE Agent + Service + Ingress

# 设置 alert-dispatcher 生成通知链接时使用的外部访问地址
kubectl set env deploy/alert-dispatcher -n kagent KUBESIGHT_URL="http://<你的访问域名或IP>"
```

> **Ingress 提示**：`deploy/kubesight-stack.yaml` 默认使用 `ingressClassName: traefik`。若你的集群使用 `nginx` Ingress Controller，请将 `ingressClassName` 改为 `nginx` 并按需配置 `host` 与 TLS。

### Step 6：构建并部署 KubeSight UI 镜像

```bash
docker build -t <your-registry>/kubesight-ui:v1.1 .
docker push <your-registry>/kubesight-ui:v1.1
```

编辑 `deploy/kubesight-ui-deployment.yaml`，将 `image: kubesight-ui:v1.1` 替换为你的镜像地址，然后部署：

```bash
kubectl apply -f deploy/kubesight-ui-deployment.yaml
kubectl rollout status deploy/kubesight-ui -n kagent
```

---

## 五、部署后配置

### 1. 在网页中配置大模型与 API Key

打开 KubeSight 页面，点击左下角 **「模型与 API Key」**（或在对话页顶部点击模型按钮）：

1. 选择预设供应商（DeepSeek / 硅基流动 / 通义千问 / OpenAI / Claude / Gemini / Ollama）或自定义 OpenAI 兼容网关；
2. 填写 Model ID 与 API Key；
3. 点击保存即可自动更新集群中的 `ModelConfig` 与对应 `Secret`，无需重启 Pod。

### 2. 接入你自己的业务命名空间告警

编辑 [deploy/prometheus-rules.yaml](../deploy/prometheus-rules.yaml)，将 `namespace=~"biz-test"` 扩展为你自己的业务命名空间正则，例如：

```yaml
expr: max_over_time(kube_pod_container_status_waiting_reason{namespace=~"biz-test|prod-api|orders",reason=~"CrashLoopBackOff|ImagePullBackOff|ErrImagePull"}[2m]) == 1
```

重新应用即可生效：

```bash
kubectl apply -f deploy/prometheus-rules.yaml
```

> **授权业务命名空间自愈权限（最小权限原则）**：默认 `deploy/kubesight-stack.yaml` 仅在 `biz-test` 中创建了 `Role/kagent-biz-remediation`。若希望 AI 审批通过后也能修复你自己的业务命名空间（如 `prod-api`），可将 `kagent-biz-remediation` 的 `Role` 与 `RoleBinding` 复制一份到对应命名空间即可（所有写操作仍强制经过 KubeSight 人工审批门控）。

### 3. 可选：开启 Telegram 告警通知

`alert-dispatcher` 内置可选的 Telegram 推送，默认不启用。如需开启：

```bash
kubectl create secret generic kagent-telegram -n kagent \
  --from-literal=TELEGRAM_BOT_TOKEN="<your-bot-token>" \
  --from-literal=TELEGRAM_CHAT_ID="<your-chat-id>"

kubectl rollout restart deploy/alert-dispatcher -n kagent
```

> 若服务器访问 Telegram API 需要出站代理，可为 `deploy/alert-dispatcher` 额外配置 `HTTPS_PROXY` 与 `NO_PROXY`（注意在 `NO_PROXY` 中保留 `127.0.0.1,localhost,.svc,.cluster.local` 以免影响集群内访问）。

### 4. 端到端验证：运行一次安全故障演练

1. 在页面左下角或仪表盘右上角点击 **「故障演练」**；
2. 点击 **「注入错误镜像」** 或 **「注入崩溃循环」**（仅影响 `biz-test/demo-biz`，绝不触碰其他业务）；
3. 约 30~60 秒后，Prometheus 触发 `BusinessPodCrashLooping` 告警 → `alert-dispatcher` 自动唤醒 `auto-ops-agent` 取证；
4. 在 **「审批中心」** 查看 AI 的根因结论与拟执行修复 Patch，点击 **「同意执行」**，等待 Pod 自动恢复 `1/1 Running`；
5. 点击会话右上角 **「导出简报」**，生成脱敏版《K8s 故障处置简报》。

---

## 六、本地开发与热同步

### 本地启动前端开发服务器

```bash
cp .env.example .env.local
# 修改 .env.local 中的 VITE_PROXY_TARGET=http://<你的集群IP>

npm ci
npm run dev
```

访问 `http://localhost:5173`，所有 `/api`、`/prom`、`/dispatcher`、`/headlamp` 请求会自动代理到目标集群。

### Windows PowerShell 一键热同步

在本地修改完前端或 `deploy/nginx-configmap.yaml` 后，可直接一键完成「单元测试 → 代码检查 → 生产构建 → 上传 → 滚动更新」：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\quick-sync.ps1 -TargetHost <user>@<node-ip>
```

也可提前设置环境变量 `$env:KUBESIGHT_SSH_HOST = "<user>@<node-ip>"` 后直接运行脚本。

---

## 七、常见问题排查

1. **仪表盘提示 Prometheus 指标为空 / 曲线一直加载**
   - 检查 `monitoring` 命名空间下 Prometheus Service 名称是否与 `deploy/nginx-configmap.yaml` 中的 `prom_backend` 一致（默认为 `kube-prom-kube-prometheus-prometheus.monitoring.svc.cluster.local:9090`）。
2. **「集群资源」页面加载失败或返回 404/401**
   - 确认 Headlamp 安装时启用了 `--set config.inCluster=true --set config.unsafeUseServiceAccountToken=true --set config.baseURL=/headlamp`，且 `headlamp-viewer` 已绑定 `view` ClusterRole。
3. **AI 对话长时间无响应或报错**
   - 点击左下角 **「模型与 API Key」** 检查 Base URL、Model ID 与 Key 是否有效，并检查 `kubectl logs -n kagent deploy/kagent-controller` 及对应 Agent Pod 日志。
4. **告警触发了但没有自动创建排障会话**
   - 查看 `kubectl logs -n kagent deploy/alert-dispatcher` 确认 Alertmanager Webhook 是否成功送达；默认同一指纹 300 秒内去重冷却（可在 `COOLDOWN_SECONDS` 中调整）。
