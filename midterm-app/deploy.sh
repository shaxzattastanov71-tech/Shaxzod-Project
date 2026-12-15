#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/event-board/midterm-app}"
cd "$APP_DIR"

git pull --ff-only origin main
npm --prefix api ci --omit=dev
npm --prefix api audit --omit=dev --audit-level=high
sudo systemctl restart event-board.service
sudo systemctl --no-pager --full status event-board.service
