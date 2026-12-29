#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
UNIT_SRC="${PROJECT_DIR}/systemd/aethermesh.service"
UNIT_DST="${HOME}/.config/systemd/user/aethermesh.service"

mkdir -p "${HOME}/.config/systemd/user"
sed "s|@PROJECT_DIR@|${PROJECT_DIR}|g" "${UNIT_SRC}" > "${UNIT_DST}"

systemctl --user daemon-reload
systemctl --user enable --now aethermesh.service
systemctl --user status --no-pager aethermesh.service
