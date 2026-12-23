#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${1:-/opt/card-crm}"
SERVICE_USER="${SUDO_USER:-$(whoami)}"

echo "==> 1. 更新系统并安装基础依赖 (Node.js 22, Python3 venv, Tesseract 备用 OCR, 编译工具)..."
sudo apt-get update -y
sudo apt-get install -y curl ca-certificates gnupg build-essential python3 python3-venv python3-pip tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-chi-tra

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "==> 2. 安装项目 npm 依赖与高精度 RapidOCR 引擎..."
cd "$APP_DIR"
mkdir -p data uploads
npm ci --omit=dev || npm install --omit=dev

if [ ! -d "$APP_DIR/.ocr-venv" ]; then
  python3 -m venv "$APP_DIR/.ocr-venv"
fi
"$APP_DIR/.ocr-venv/bin/pip" install --quiet --upgrade pip
"$APP_DIR/.ocr-venv/bin/pip" install --quiet rapidocr-onnxruntime pillow numpy
"$APP_DIR/.ocr-venv/bin/pip" uninstall -y -q opencv-python opencv-contrib-python 2>/dev/null || true
"$APP_DIR/.ocr-venv/bin/pip" install --quiet opencv-python-headless

echo "==> 3. 配置 systemd 后台常驻服务 (card-crm.service)..."
sudo tee /etc/systemd/system/card-crm.service >/dev/null <<EOF
[Unit]
Description=CardCRM Business Card & Customer Database
After=network.target

[Service]
Type=simple
User=${SERVICE_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=HOST=0.0.0.0
ExecStart=$(command -v node) ${APP_DIR}/src/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable card-crm
sudo systemctl restart card-crm
sleep 2
sudo systemctl status card-crm --no-pager -l
