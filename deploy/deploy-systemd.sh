#!/usr/bin/env bash
set -euo pipefail

# Repeatable bare-metal Linux VPS deployment script (Node 22 + pnpm + systemd + Caddy).
# Override defaults via environment variables if your layout differs.
APP_DIR="${APP_DIR:-/opt/curricula-skill-tutor}"
DATA_DIR="${DATA_DIR:-/var/lib/curricula-skill-tutor}"
SERVICE_NAME="${SERVICE_NAME:-curricula-skill-tutor}"
BRANCH="${BRANCH:-main}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8787/api/health}"

echo "[deploy] Deploying ${SERVICE_NAME} in ${APP_DIR} (branch: ${BRANCH})"

if [ ! -d "${APP_DIR}" ]; then
  echo "[deploy] Error: ${APP_DIR} does not exist. Clone or unzip the repo first." >&2
  exit 1
fi

cd "${APP_DIR}"

if [ -d ".git" ]; then
  git fetch origin "${BRANCH}"
  git checkout "${BRANCH}"
  git pull --ff-only origin "${BRANCH}"
fi

if [ ! -f "${APP_DIR}/apps/server/.env" ]; then
  echo "[deploy] Error: ${APP_DIR}/apps/server/.env is missing." >&2
  echo "[deploy] Copy apps/server/.env.example to apps/server/.env and fill in production secrets." >&2
  exit 1
fi

chmod 600 "${APP_DIR}/apps/server/.env"
mkdir -p "${DATA_DIR}"

echo "[deploy] Installing dependencies and building all workspace packages..."
pnpm install --frozen-lockfile
pnpm build

echo "[deploy] Restarting systemd service ${SERVICE_NAME}..."
sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

if command -v caddy >/dev/null 2>&1 && [ -f "/etc/caddy/Caddyfile" ]; then
  echo "[deploy] Validating and reloading Caddy..."
  sudo caddy validate --config /etc/caddy/Caddyfile
  sudo systemctl reload caddy
fi

echo "[deploy] Running health check against ${HEALTH_URL}..."
for attempt in 1 2 3 4 5; do
  if curl -fsS "${HEALTH_URL}" >/dev/null; then
    echo "[deploy] Health check passed."
    sudo systemctl status "${SERVICE_NAME}" --no-pager --lines=10
    exit 0
  fi
  sleep 1
done

echo "[deploy] Health check failed after 5 attempts. Recent logs:" >&2
sudo journalctl -u "${SERVICE_NAME}" -n 40 --no-pager >&2
exit 1
