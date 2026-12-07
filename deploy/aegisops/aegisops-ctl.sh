#!/usr/bin/env bash
# KubeSight × AegisOps 一键启动 / 一键关闭宿主机控制脚本（笔记本省电友好：开机不自启，停止即释放全部内存）
set -euo pipefail

CONTAINER_NAME="${AEGISOPS_CONTAINER_NAME:-aegisops}"
IMAGE_NAME="${AEGISOPS_IMAGE:-aegisops:local}"
DATA_DIR="${AEGISOPS_DATA_DIR:-/opt/aegisops-data}"
BIND_ADDR="${AEGISOPS_BIND_ADDRESS:-0.0.0.0}"
PORT="${AEGISOPS_PORT:-5200}"
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
WAIT_SECONDS="${AEGISOPS_START_TIMEOUT:-90}"
# Optional outbound proxy for Threat Intel / external LLM (leave empty when offline/traveling)
PROXY_URL="${AEGISOPS_HTTP_PROXY:-}"

usage() {
  cat <<EOF
用法: $(basename "$0") <start|stop|restart|status|logs|init-token> [--json]

命令:
  start       一键启动 AegisOps 容器（restart=no，开机不自启；等待健康检查就绪）
  stop        一键关闭 AegisOps 容器（瞬间释放全部内存与 CPU，完整保留 ${DATA_DIR} 数据）
  restart     重启 AegisOps 容器
  status      查看运行状态、内存/CPU 占用与健康状态（支持 --json）
  logs        查看最近 100 行容器日志
  init-token  生成或查看用于 KubeSight 服务间鉴权的 server_api_token
EOF
}

image_exists() {
  docker image inspect "$IMAGE_NAME" >/dev/null 2>&1
}

container_exists() {
  docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1
}

container_running() {
  [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null || echo false)" == "true" ]]
}

check_health() {
  python3 - "$HEALTH_URL" <<'PY'
import json, sys, urllib.request
url = sys.argv[1]
try:
    with urllib.request.urlopen(url, timeout=2.5) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
        if resp.status == 200 and data.get("status") == "healthy":
            print(json.dumps(data, ensure_ascii=False))
            sys.exit(0)
except Exception:
    pass
sys.exit(1)
PY
}

ensure_data_dir() {
  mkdir -p "$DATA_DIR" "$DATA_DIR/config" "$DATA_DIR/data" "$DATA_DIR/workspace" "$DATA_DIR/plugins"
  # Container runs as uid 10001 (aegisops); ensure data subdirs are owned by 10001
  local needs_chown="false"
  for d in "$DATA_DIR" "$DATA_DIR/config" "$DATA_DIR/data" "$DATA_DIR/workspace" "$DATA_DIR/plugins"; do
    if [[ "$(stat -c '%u' "$d" 2>/dev/null || echo 0)" != "10001" ]]; then
      needs_chown="true"
      break
    fi
  done
  if [[ "$needs_chown" == "true" ]]; then
    if [[ "$(id -u)" == "0" ]]; then
      chown -R 10001:10001 "$DATA_DIR/config" "$DATA_DIR/data" "$DATA_DIR/workspace" "$DATA_DIR/plugins"
      chown 10001:10001 "$DATA_DIR"
    elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo chown -R 10001:10001 "$DATA_DIR/config" "$DATA_DIR/data" "$DATA_DIR/workspace" "$DATA_DIR/plugins"
      sudo chown 10001:10001 "$DATA_DIR"
    fi
  fi
}

cmd_init_token() {
  ensure_data_dir
  local secret_file="$DATA_DIR/config/.secret.json"
  local bridge_dir="$DATA_DIR/kubesight-bridge"
  local token_file="$bridge_dir/aegis_api_token"
  mkdir -p "$bridge_dir"
  local token=""
  if [[ -f "$token_file" ]]; then
    token="$(tr -d '\r\n' < "$token_file")"
  fi
  if [[ -z "$token" ]]; then
    token="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
    umask 077
    printf '%s\n' "$token" > "$token_file"
  fi
  python3 - "$secret_file" "$token" <<'PY'
import json, os, sys
path, token = sys.argv[1], sys.argv[2]
data = {}
if os.path.isfile(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
            if isinstance(raw, dict):
                data = raw
    except Exception:
        data = {}
if not data.get("server_api_token"):
    data["server_api_token"] = token
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
print(data["server_api_token"])
PY
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo chown 10001:10001 "$secret_file" 2>/dev/null || true
  fi
}

cmd_start() {
  if ! image_exists; then
    echo "错误: 镜像 ${IMAGE_NAME} 尚未构建，请先在 /opt/aegisops 执行 docker build -t ${IMAGE_NAME} ." >&2
    exit 2
  fi
  ensure_data_dir

  if container_running; then
    echo "[aegisops-ctl] AegisOps 已在运行中 (${HEALTH_URL})"
    return 0
  fi

  if container_exists; then
    echo "[aegisops-ctl] 正在唤醒已有 AegisOps 容器..."
    docker start "$CONTAINER_NAME" >/dev/null
  else
    echo "[aegisops-ctl] 正在首次创建并启动 AegisOps 容器（restart=no 省电模式）..."
    local extra_env=()
    if [[ -n "$PROXY_URL" ]]; then
      extra_env+=(-e "HTTP_PROXY=$PROXY_URL" -e "HTTPS_PROXY=$PROXY_URL" -e "NO_PROXY=localhost,127.0.0.1,10.0.0.0/8,192.168.0.0/16,host.docker.internal")
    fi
    docker run -d \
      --name "$CONTAINER_NAME" \
      --restart=no \
      --add-host=host.docker.internal:host-gateway \
      -p "${BIND_ADDR}:${PORT}:5200" \
      -v "${DATA_DIR}:/var/lib/aegisops" \
      -e "AEGISOPS_ROOT=/var/lib/aegisops" \
      "${extra_env[@]}" \
      "$IMAGE_NAME" >/dev/null
  fi

  echo "[aegisops-ctl] 等待 AegisOps 健康检查就绪（最长 ${WAIT_SECONDS}s）..."
  local deadline=$(( $(date +%s) + WAIT_SECONDS ))
  while (( $(date +%s) < deadline )); do
    if ! container_running; then
      echo "错误: AegisOps 容器启动后异常退出，最近日志：" >&2
      docker logs --tail 30 "$CONTAINER_NAME" >&2 || true
      exit 1
    fi
    if check_health >/dev/null 2>&1; then
      echo "[aegisops-ctl] AegisOps 已就绪 -> http://127.0.0.1:${PORT}"
      return 0
    fi
    sleep 1
  done

  echo "[aegisops-ctl] 容器已启动但健康检查仍在初始化中，稍后可通过 status 查看" >&2
  return 0
}

cmd_stop() {
  if ! container_exists; then
    echo "[aegisops-ctl] AegisOps 容器未创建，无需关闭（当前内存占用 0 MB）"
    return 0
  fi
  if ! container_running; then
    echo "[aegisops-ctl] AegisOps 已处于休眠关闭状态（当前内存占用 0 MB）"
    return 0
  fi
  echo "[aegisops-ctl] 正在优雅关闭 AegisOps 容器并释放内存..."
  docker stop -s SIGINT -t 8 "$CONTAINER_NAME" >/dev/null
  echo "[aegisops-ctl] AegisOps 已关闭（内存已释放，数据完整保留于 ${DATA_DIR}）"
}

cmd_status_json() {
  local installed="false"
  local running="false"
  local healthy="false"
  local version=""
  local started_at=""
  local mem_mib="0"
  local cpu_pct="0"
  local bootstrapped="null"

  if image_exists; then
    installed="true"
  fi
  if container_running; then
    running="true"
    started_at="$(docker inspect -f '{{.State.StartedAt}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    local health_out=""
    if health_out="$(check_health 2>/dev/null)"; then
      healthy="true"
      version="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("version",""))' "$health_out" 2>/dev/null || true)"
      bootstrapped="$(python3 - "$PORT" <<'PY'
import json, sys, urllib.request
try:
    with urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[1]}/api/auth/bootstrap-status", timeout=2) as r:
        d = json.loads(r.read().decode("utf-8", "replace"))
        val = d.get("bootstrapped")
        if val is None:
            val = d.get("initialized")
        if val is None and "has_users" in d:
            val = d.get("has_users")
        if isinstance(val, bool):
            print("true" if val else "false")
        else:
            print("null")
except Exception:
    print("null")
PY
)"
    fi
    local stats_line=""
    stats_line="$(docker stats --no-stream --format '{{.CPUPerc}}|{{.MemUsage}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    if [[ -n "$stats_line" ]]; then
      read -r cpu_pct mem_mib < <(python3 - "$stats_line" <<'PY'
import re, sys
raw = sys.argv[1]
cpu_s, _, mem_s = raw.partition("|")
cpu = 0.0
m_cpu = re.search(r"([0-9.]+)", cpu_s)
if m_cpu:
    cpu = float(m_cpu.group(1))
mem_used = mem_s.split("/")[0].strip()
mem_mib = 0.0
m_mem = re.match(r"([0-9.]+)\s*([A-Za-z]+)", mem_used)
if m_mem:
    v = float(m_mem.group(1))
    u = m_mem.group(2).lower()
    if u.startswith("g"):
        mem_mib = v * 1024.0
    elif u.startswith("m"):
        mem_mib = v
    elif u.startswith("k"):
        mem_mib = v / 1024.0
print(f"{cpu:.1f} {mem_mib:.1f}")
PY
)
    fi
  fi

  python3 - "$installed" "$running" "$healthy" "$version" "$started_at" "$mem_mib" "$cpu_pct" "$PORT" "$bootstrapped" "$DATA_DIR" <<'PY'
import json, sys
installed, running, healthy, version, started_at, mem_mib, cpu_pct, port, bootstrapped, data_dir = sys.argv[1:]
bval = None if bootstrapped == "null" else (bootstrapped == "true")
print(json.dumps({
    "installed": installed == "true",
    "running": running == "true",
    "healthy": healthy == "true",
    "version": version or None,
    "startedAt": started_at or None,
    "memoryMiB": float(mem_mib or 0),
    "cpuPercent": float(cpu_pct or 0),
    "port": int(port),
    "bootstrapped": bval,
    "dataDir": data_dir,
}, ensure_ascii=False))
PY
}

cmd_status() {
  if [[ "${1:-}" == "--json" ]]; then
    cmd_status_json
    return 0
  fi
  local info
  info="$(cmd_status_json)"
  python3 - "$info" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
state = "运行中 (健康)" if d["healthy"] else ("启动中..." if d["running"] else ("已休眠关闭 (0 MB)" if d["installed"] else "镜像未构建"))
print(f"AegisOps 状态: {state}")
print(f"端口:          :{d['port']}")
print(f"内存 / CPU:    {d['memoryMiB']:.1f} MiB / {d['cpuPercent']:.1f}%")
if d.get("version"):
    print(f"版本:          {d['version']}")
print(f"数据目录:      {d['dataDir']}")
PY
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_stop && cmd_start ;;
  status) cmd_status "${2:-}" ;;
  logs) docker logs --tail 100 "$CONTAINER_NAME" ;;
  init-token) cmd_init_token ;;
  -h|--help|help|"") usage ;;
  *) echo "未知命令: $1" >&2; usage; exit 1 ;;
esac
