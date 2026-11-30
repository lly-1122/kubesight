#!/usr/bin/env bash
# ==============================================================================
# KubeSight 管理员凭据与 TOTP 2FA 初始化 / 重置工具
# - 仅将 scrypt 加盐哈希、随机 SESSION_SECRET 写入 K8s Secret (kagent/kubesight-auth-secret)
# - 绝不把明文密码写入 ConfigMap 或 Git 仓库
#
# 用法示例：
#   1) 自动生成高强度随机密码（用户名 admin）：
#      sudo bash deploy/set-auth-credentials.sh
#   2) 指定用户名与密码（建议通过环境变量传入避免留在 shell history）：
#      AUTH_USERNAME=admin AUTH_PASSWORD='YourStrongPassword!' sudo -E bash deploy/set-auth-credentials.sh
#   3) 开启手机 TOTP 动态验证码（2FA）：
#      ENABLE_TOTP=true sudo -E bash deploy/set-auth-credentials.sh
#   4) 关闭 TOTP 2FA（仅保留密码）：
#      DISABLE_TOTP=true sudo -E bash deploy/set-auth-credentials.sh
# ==============================================================================
set -euo pipefail

export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
NAMESPACE="${KUBESIGHT_NAMESPACE:-kagent}"
SECRET_NAME="kubesight-auth-secret"

AUTH_USERNAME="${AUTH_USERNAME:-admin}"
AUTH_PASSWORD="${AUTH_PASSWORD:-}"
ENABLE_TOTP="${ENABLE_TOTP:-false}"
DISABLE_TOTP="${DISABLE_TOTP:-false}"
KEEP_EXISTING_PASSWORD="${KEEP_EXISTING_PASSWORD:-false}"

GENERATED_PASSWORD=""
if [[ -z "${AUTH_PASSWORD}" && "${KEEP_EXISTING_PASSWORD}" != "true" ]]; then
  GENERATED_PASSWORD="$(python3 -c 'import secrets, string; alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*_-"; print("".join(secrets.choice(alphabet) for _ in range(20)))')"
  AUTH_PASSWORD="${GENERATED_PASSWORD}"
fi

if [[ -n "${AUTH_PASSWORD}" && ${#AUTH_PASSWORD} -lt 8 ]]; then
  echo "ERROR: 密码长度至少为 8 位" >&2
  exit 1
fi

EXISTING_HASH=""
EXISTING_TOTP=""
if kubectl -n "${NAMESPACE}" get secret "${SECRET_NAME}" >/dev/null 2>&1; then
  EXISTING_HASH="$(kubectl -n "${NAMESPACE}" get secret "${SECRET_NAME}" -o jsonpath='{.data.AUTH_PASSWORD_HASH}' | base64 -d 2>/dev/null || true)"
  EXISTING_TOTP="$(kubectl -n "${NAMESPACE}" get secret "${SECRET_NAME}" -o jsonpath='{.data.AUTH_TOTP_SECRET}' | base64 -d 2>/dev/null || true)"
fi

if [[ -n "${AUTH_PASSWORD}" ]]; then
  PASSWORD_HASH="$(AUTH_RAW_PWD="${AUTH_PASSWORD}" python3 -c '
import base64, hashlib, os, secrets
pwd = os.environ["AUTH_RAW_PWD"].encode("utf-8")
salt = secrets.token_bytes(16)
dk = hashlib.scrypt(pwd, salt=salt, n=16384, r=8, p=1, maxmem=32*1024*1024, dklen=32)
print(f"scrypt$16384$8$1${base64.urlsafe_b64encode(salt).decode()}${base64.urlsafe_b64encode(dk).decode()}")
')"
else
  if [[ -z "${EXISTING_HASH}" ]]; then
    echo "ERROR: 未找到既有密码哈希，请提供 AUTH_PASSWORD 或取消 KEEP_EXISTING_PASSWORD" >&2
    exit 1
  fi
  PASSWORD_HASH="${EXISTING_HASH}"
fi

# Always rotate SESSION_SECRET so old sessions are immediately invalidated on credential updates
SESSION_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"

TOTP_SECRET="${EXISTING_TOTP}"
if [[ "${DISABLE_TOTP}" == "true" ]]; then
  TOTP_SECRET=""
elif [[ "${ENABLE_TOTP}" == "true" ]]; then
  TOTP_SECRET="$(python3 -c 'import base64, secrets; print(base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("="))')"
fi

kubectl create secret generic "${SECRET_NAME}" -n "${NAMESPACE}" \
  --from-literal=AUTH_USERNAME="${AUTH_USERNAME}" \
  --from-literal=AUTH_PASSWORD_HASH="${PASSWORD_HASH}" \
  --from-literal=SESSION_SECRET="${SESSION_SECRET}" \
  --from-literal=AUTH_TOTP_SECRET="${TOTP_SECRET}" \
  --dry-run=client -o yaml | kubectl apply -f - >/dev/null

if kubectl -n "${NAMESPACE}" get deploy kubesight-auth >/dev/null 2>&1; then
  kubectl -n "${NAMESPACE}" rollout restart deploy/kubesight-auth >/dev/null
  kubectl -n "${NAMESPACE}" rollout status deploy/kubesight-auth --timeout=60s >/dev/null
fi

echo "================================================================"
echo "KubeSight 管理员凭据已安全更新至 Secret ${NAMESPACE}/${SECRET_NAME}"
echo "  用户名: ${AUTH_USERNAME}"
if [[ -n "${GENERATED_PASSWORD}" ]]; then
  echo "  初始随机密码 (仅显示一次，请妥善保存): ${GENERATED_PASSWORD}"
elif [[ -n "${AUTH_PASSWORD}" ]]; then
  echo "  密码: [已按指定值完成 scrypt 加盐哈希写入]"
fi
if [[ -n "${TOTP_SECRET}" ]]; then
  echo "  TOTP 2FA: 已开启"
  echo "  TOTP Secret (Base32): ${TOTP_SECRET}"
  echo "  otpauth URI: otpauth://totp/KubeSight:${AUTH_USERNAME}?secret=${TOTP_SECRET}&issuer=KubeSight"
else
  echo "  TOTP 2FA: 未开启（如需开启可执行 ENABLE_TOTP=true KEEP_EXISTING_PASSWORD=true sudo -E bash deploy/set-auth-credentials.sh）"
fi
echo "  所有既有会话密钥已轮换（旧会话已全部失效）。"
echo "================================================================"
