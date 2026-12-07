#!/usr/bin/env bash
# Idempotently initializes ingest token Secrets for kubesight-core (SHA-256 hash only)
# and the local kubesight-ui Vector sidecar (Bearer token) in namespace kagent.
set -euo pipefail

NS="${KUBESIGHT_NAMESPACE:-kagent}"
HOST_ID="${KUBESIGHT_LOCAL_HOST_ID:-k3s-main}"
FORCE="${1:-}"

if ! command -v kubectl >/dev/null 2>&1; then
  echo "kubectl not found" >&2
  exit 1
fi

if [[ "$FORCE" != "--rotate" ]]; then
  if kubectl -n "$NS" get secret kubesight-core-tokens >/dev/null 2>&1 \
     && kubectl -n "$NS" get secret kubesight-vector-secret >/dev/null 2>&1; then
    echo "[init-ingest-tokens] Secrets kubesight-core-tokens and kubesight-vector-secret already exist in ns/${NS} (pass --rotate to regenerate)."
    exit 0
  fi
fi

RAW_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
TOKEN_SHA256="$(python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())' "$RAW_TOKEN")"

TOKENS_JSON="$(cat <<EOF
[
  {
    "id": "local-nginx-vector",
    "token_sha256": "${TOKEN_SHA256}",
    "host_id": "${HOST_ID}",
    "default_source_type": "nginx_access",
    "allowed_source_types": ["nginx_access", "nginx_error"],
    "rate_limit_rps": 100,
    "rate_limit_burst": 200
  }
]
EOF
)"

kubectl -n "$NS" create secret generic kubesight-core-tokens \
  --from-literal="tokens.json=${TOKENS_JSON}" \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl -n "$NS" create secret generic kubesight-vector-secret \
  --from-literal="KUBESIGHT_INGEST_TOKEN=${RAW_TOKEN}" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "[init-ingest-tokens] Ready: kubesight-core-tokens (SHA-256 digest only, host_id=${HOST_ID}) + kubesight-vector-secret in ns/${NS}."
