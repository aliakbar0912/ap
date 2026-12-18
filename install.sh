#!/usr/bin/env bash
# VeoBridge installer — Linux / macOS / VPS
# Usage: ./install.sh [--systemd]
set -euo pipefail
cd "$(dirname "$0")"

echo "── VeoBridge installer ───────────────────────────────────────────"

# 1. Check Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "✗ Node.js is not installed. Install Node.js >= 20 from https://nodejs.org"
  echo "  (Debian/Ubuntu: curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs)"
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "✗ Node.js >= 20 required (found $(node --version))."
  exit 1
fi
echo "✓ Node.js $(node --version)"

# 2. Install dependencies
echo "→ Installing dependencies…"
npm install --no-audit --no-fund

# 3. Build server + dashboard
echo "→ Building…"
npm run build

# 4. Environment file
if [ ! -f .env ]; then
  cp .env.example .env
  KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  sed -i.bak "s/^VEOBRIDGE_ENCRYPTION_KEY=$/VEOBRIDGE_ENCRYPTION_KEY=$KEY/" .env && rm -f .env.bak
  echo "✓ Created .env with a fresh encryption key"
fi

# 5. Start
if [ "${1:-}" = "--systemd" ]; then
  SERVICE=/etc/systemd/system/veobridge.service
  sudo tee "$SERVICE" >/dev/null <<EOF
[Unit]
Description=VeoBridge gateway
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$(pwd)
ExecStart=$(command -v node) dist/server/index.js
EnvironmentFile=$(pwd)/.env
Restart=on-failure
User=$USER

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable --now veobridge
  echo "✓ systemd service installed: sudo systemctl status veobridge"
  sleep 2
  sudo journalctl -u veobridge --no-pager | tail -5
else
  echo "→ Starting VeoBridge on http://localhost:8080 (Ctrl+C to stop)…"
  echo "  Admin password: see data/admin_password.txt after first start"
  npm start
fi
