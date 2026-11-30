#!/usr/bin/env bash
# ==============================================================================
# KubeSight v1.1 一键快速部署脚本 (K3s / Kubernetes)
# 集成组件：Prometheus + Alertmanager + kagent + Headlamp + alert-dispatcher + KubeSight UI
# 用法示例：
#   LLM_API_KEY="sk-xxx" LLM_BASE_URL="https://api.deepseek.com/v1" LLM_MODEL="deepseek-chat" \
#     sudo -E bash deploy/install.sh
# 若未传 LLM_API_KEY，脚本同样可完整部署，安装后可在网页左侧栏「模型与 API Key」里直接填写。
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"

LLM_PROVIDER="${LLM_PROVIDER:-OpenAI}"
LLM_MODEL="${LLM_MODEL:-deepseek-chat}"
LLM_BASE_URL="${LLM_BASE_URL:-https://api.deepseek.com/v1}"
LLM_API_KEY="${LLM_API_KEY:-}"
KUBESIGHT_IMAGE="${KUBESIGHT_IMAGE:-}"
INSTALL_DRILL_SANDBOX="${INSTALL_DRILL_SANDBOX:-true}"

echo "==> [1/7] 检查集群连接与命名空间..."
kubectl get nodes
kubectl create namespace monitoring --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace kagent --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace headlamp --dry-run=client -o yaml | kubectl apply -f -
kubectl create namespace biz-test --dry-run=client -o yaml | kubectl apply -f -

echo "==> [2/7] 检查并安装基础 Helm 依赖 (Prometheus / kagent / Headlamp)..."
if command -v helm >/dev/null 2>&1; then
  echo " -> 安装/更新 kube-prometheus-stack (含 Alertmanager Webhook 路由)..."
  helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null 2>&1 || true
  helm repo update >/dev/null 2>&1 || true
  helm upgrade --install kube-prom prometheus-community/kube-prometheus-stack \
    -n monitoring -f "${SCRIPT_DIR}/kube-prom-values.yaml" --wait --timeout 10m

  if ! helm status kagent -n kagent >/dev/null 2>&1; then
    echo " -> 安装 kagent-crds 与 kagent..."
    helm upgrade --install kagent-crds oci://ghcr.io/kagent-dev/kagent/helm/kagent-crds -n kagent --wait
    helm upgrade --install kagent oci://ghcr.io/kagent-dev/kagent/helm/kagent -n kagent --wait
  fi

  echo " -> 安装/更新 Headlamp (/headlamp 子路径 + 只读 ServiceAccount 代理)..."
  helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/ >/dev/null 2>&1 || true
  kubectl create serviceaccount headlamp-viewer -n headlamp --dry-run=client -o yaml | kubectl apply -f -
  kubectl create clusterrolebinding headlamp-viewer-view \
    --clusterrole=view --serviceaccount=headlamp:headlamp-viewer \
    --dry-run=client -o yaml | kubectl apply -f -
  helm upgrade --install headlamp headlamp/headlamp -n headlamp \
    --set config.inCluster=true \
    --set config.unsafeUseServiceAccountToken=true \
    --set config.baseURL=/headlamp \
    --set serviceAccount.create=false \
    --set serviceAccount.name=headlamp-viewer \
    --set clusterRoleBinding.create=false \
    --wait
else
  echo "WARN: 未检测到 helm，跳过依赖自动安装（请确保 Prometheus / kagent / Headlamp 已就绪）"
fi

echo "==> [3/7] 配置默认大模型与 API Key (后续可在网页端随时修改)..."
if [[ -n "${LLM_API_KEY}" ]]; then
  kubectl create secret generic kubesight-llm-secret -n kagent \
    --from-literal=OPENAI_API_KEY="${LLM_API_KEY}" \
    --dry-run=client -o yaml | kubectl apply -f -
  cat <<EOF | kubectl apply -f -
apiVersion: kagent.dev/v1alpha2
kind: ModelConfig
metadata:
  name: default-model-config
  namespace: kagent
spec:
  provider: ${LLM_PROVIDER}
  model: ${LLM_MODEL}
  apiKeySecret: kubesight-llm-secret
  apiKeySecretKey: OPENAI_API_KEY
  openAI:
    baseUrl: ${LLM_BASE_URL}
    apiFormat: chatCompletions
EOF
elif ! kubectl get modelconfig default-model-config -n kagent >/dev/null 2>&1; then
  echo " -> 未传入 LLM_API_KEY，创建占位 ModelConfig 以确保智能体 Pod 正常就绪；部署后请在左下角「模型与 API Key」填入真实 Key。"
  kubectl create secret generic kubesight-llm-secret -n kagent \
    --from-literal=OPENAI_API_KEY="sk-placeholder-configure-in-kubesight-ui" \
    --dry-run=client -o yaml | kubectl apply -f -
  cat <<EOF | kubectl apply -f -
apiVersion: kagent.dev/v1alpha2
kind: ModelConfig
metadata:
  name: default-model-config
  namespace: kagent
spec:
  provider: ${LLM_PROVIDER}
  model: ${LLM_MODEL}
  apiKeySecret: kubesight-llm-secret
  apiKeySecretKey: OPENAI_API_KEY
  openAI:
    baseUrl: ${LLM_BASE_URL}
    apiFormat: chatCompletions
EOF
else
  echo " -> 未传入 LLM_API_KEY，保留集群已有 default-model-config 配置。"
fi

echo "==> [4/7] 部署故障演练沙盒与业务告警规则..."
if [[ "${INSTALL_DRILL_SANDBOX}" == "true" ]]; then
  kubectl apply -f "${SCRIPT_DIR}/demo-biz-sandbox.yaml"
fi
kubectl apply -f "${SCRIPT_DIR}/prometheus-rules.yaml"

echo "==> [5/7] 部署网关鉴权服务、Nginx 网关、MCP 防爆护栏、告警派发器、SRE 多智能体与 RBAC..."
if ! kubectl -n kagent get secret kubesight-auth-secret >/dev/null 2>&1; then
  bash "${SCRIPT_DIR}/set-auth-credentials.sh"
fi
kubectl apply -f "${SCRIPT_DIR}/kubesight-auth.yaml"
kubectl rollout status deploy/kubesight-auth -n kagent --timeout=90s
kubectl apply -f "${SCRIPT_DIR}/nginx-configmap.yaml"
kubectl apply -f "${SCRIPT_DIR}/mcp-guard.yaml"
kubectl rollout status deploy/kagent-mcp-guard -n kagent --timeout=90s
if kubectl get remotemcpserver kagent-tool-server -n kagent >/dev/null 2>&1; then
  kubectl patch remotemcpserver kagent-tool-server -n kagent --type=merge \
    -p '{"spec":{"url":"http://kagent-mcp-guard.kagent:8084/mcp"}}'
fi
kubectl apply -f "${SCRIPT_DIR}/alert-dispatcher.yaml"
kubectl apply -f "${SCRIPT_DIR}/kubesight-stack.yaml"

NODE_IP="$(kubectl get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}')"
if [[ -n "${NODE_IP}" ]]; then
  kubectl set env deploy/alert-dispatcher -n kagent "KUBESIGHT_URL=http://${NODE_IP}" >/dev/null || true
fi

echo "==> [6/7] 发布 KubeSight 前端..."
if [[ -n "${KUBESIGHT_IMAGE}" ]]; then
  echo " -> 使用自定义容器镜像模式: ${KUBESIGHT_IMAGE}"
  kubectl apply -f "${SCRIPT_DIR}/kubesight-ui-deployment.yaml"
  kubectl set image deploy/kubesight-ui -n kagent "nginx=${KUBESIGHT_IMAGE}"
else
  if [[ -d "${PROJECT_ROOT}/dist" ]]; then
    echo " -> 检测到预构建 dist/ 目录，同步至 /opt/kubesight-ui/dist..."
  elif command -v npm >/dev/null 2>&1; then
    (cd "${PROJECT_ROOT}" && npm ci && npm run build)
  else
    echo "ERROR: 未找到 dist/ 目录且当前节点未安装 npm。请先运行 npm run build，或设置 KUBESIGHT_IMAGE 镜像地址。" >&2
    exit 1
  fi

  mkdir -p /opt/kubesight-ui/dist
  find /opt/kubesight-ui/dist -mindepth 1 -delete
  cp -r "${PROJECT_ROOT}/dist/." /opt/kubesight-ui/dist/
  find /opt/kubesight-ui/dist -type d -exec chmod 0755 {} +
  find /opt/kubesight-ui/dist -type f -exec chmod 0644 {} +

  cat <<'EOF' | kubectl apply -f -
apiVersion: apps/v1
kind: Deployment
metadata:
  name: kubesight-ui
  namespace: kagent
  labels:
    app: kubesight-ui
spec:
  replicas: 1
  selector:
    matchLabels:
      app: kubesight-ui
  template:
    metadata:
      labels:
        app: kubesight-ui
    spec:
      containers:
        - name: nginx
          image: nginx:1.27-alpine
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 80
          readinessProbe:
            httpGet:
              path: /
              port: 80
            initialDelaySeconds: 2
            periodSeconds: 5
          volumeMounts:
            - name: dist
              mountPath: /usr/share/nginx/html
              readOnly: true
            - name: nginx-conf
              mountPath: /etc/nginx/conf.d/default.conf
              subPath: default.conf
              readOnly: true
      volumes:
        - name: dist
          hostPath:
            path: /opt/kubesight-ui/dist
            type: Directory
        - name: nginx-conf
          configMap:
            name: kubesight-ui-nginx
EOF
fi

echo "==> [7/7] 滚动更新核心组件并等待就绪..."
kubectl rollout restart deploy/kubesight-ui deploy/alert-dispatcher -n kagent
kubectl rollout status deploy/kubesight-ui -n kagent --timeout=90s
kubectl rollout status deploy/alert-dispatcher -n kagent --timeout=90s

echo ""
echo "=================================================================="
echo " KubeSight v1.1 部署完成！"
echo " 访问地址:        http://${NODE_IP:-<node-ip>}/"
echo " 原生集群资源台:  http://${NODE_IP:-<node-ip>}/#/cluster"
echo " 审批中心:        http://${NODE_IP:-<node-ip>}/#/approvals"
echo " 模型与 API Key:  点击页面左下角「模型与 API Key」即可随时修改"
echo "=================================================================="
