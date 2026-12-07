#!/usr/bin/env bash
# 在 k3s 宿主机上安装 AegisOps 一键启停命令 (aegisops-ctl) 与轻量级 KubeSight 安全联动桥接服务
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_HOST="${AEGIS_BRIDGE_HOST:-10.42.0.1}"
BRIDGE_PORT="${AEGIS_BRIDGE_PORT:-5209}"
DATA_DIR="${AEGISOPS_DATA_DIR:-/opt/aegisops-data}"

echo "[1/4] 安装 /usr/local/bin/aegisops-ctl 与 /usr/local/sbin/kubesight-aegis-bridge.py ..."
sudo install -m 0755 "${SCRIPT_DIR}/aegisops-ctl.sh" /usr/local/bin/aegisops-ctl
sudo install -m 0755 "${SCRIPT_DIR}/aegis-bridge.py" /usr/local/sbin/kubesight-aegis-bridge.py

echo "[2/4] 初始化持久化数据目录与 AegisOps API Token (${DATA_DIR}) ..."
sudo mkdir -p "${DATA_DIR}/kubesight-bridge"
sudo chown -R 10001:10001 "${DATA_DIR}"
sudo chmod 0755 "${DATA_DIR}" "${DATA_DIR}/kubesight-bridge"
sudo /usr/local/bin/aegisops-ctl init-token >/dev/null

echo "[3/4] 写入并启动 systemd 服务 kubesight-aegis-bridge.service（仅监听 ${BRIDGE_HOST}:${BRIDGE_PORT}）..."
sudo tee /etc/systemd/system/kubesight-aegis-bridge.service >/dev/null <<EOF
[Unit]
Description=KubeSight x AegisOps Security Linkage Bridge
After=network-online.target docker.service k3s.service
Wants=network-online.target docker.service

[Service]
Type=simple
User=root
Environment=AEGIS_BRIDGE_HOST=${BRIDGE_HOST}
Environment=AEGIS_BRIDGE_PORT=${BRIDGE_PORT}
Environment=AEGISOPS_CTL_PATH=/usr/local/bin/aegisops-ctl
Environment=AEGISOPS_DATA_DIR=${DATA_DIR}
Environment=KUBECONFIG=/etc/rancher/k3s/k3s.yaml
ExecStart=/usr/bin/python3 /usr/local/sbin/kubesight-aegis-bridge.py
Restart=on-failure
RestartSec=3
MemoryMax=128M

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now kubesight-aegis-bridge.service

echo "[4/4] 校验健康检查..."
sleep 1
curl -fsS "http://${BRIDGE_HOST}:${BRIDGE_PORT}/aegis/healthz" && echo ""
echo "安装完成！日常终端可随时使用："
echo "  aegisops-ctl start    # 一键启动 AegisOps"
echo "  aegisops-ctl stop     # 一键关闭 AegisOps（释放全部内存，笔记本出差省电）"
echo "  aegisops-ctl status   # 查看状态与内存占用"
