#!/usr/bin/env bash
# Restore the Resane123 request store from a backup archive.
#
#   sudo ./deploy/restore.sh /var/backups/resane123/resane123-20260101-031501.tar.gz
#
# The service is stopped during the restore so no half-written records are kept.
set -euo pipefail

ARCHIVE="${1:-}"
DATA_DIR="${DATA_DIR:-/var/lib/resane123}"
SERVICE="${SERVICE:-resane123}"

if [[ -z "$ARCHIVE" || ! -f "$ARCHIVE" ]]; then
  echo "usage: $0 <archive.tar.gz>" >&2
  exit 1
fi

echo "This will replace the contents of $DATA_DIR with $ARCHIVE"
read -r -p "Type 'restore' to continue: " confirm
[[ "$confirm" == "restore" ]] || { echo "aborted"; exit 1; }

if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
  systemctl stop "$SERVICE"
  START_AFTER=1
fi

mkdir -p "$DATA_DIR"
cp -a "$DATA_DIR" "${DATA_DIR}.before-restore.$(date +%Y%m%d-%H%M%S)" || true
rm -rf "${DATA_DIR:?}"/*
tar -xzf "$ARCHIVE" -C "$(dirname "$DATA_DIR")"

chown -R resane123:resane123 "$DATA_DIR" 2>/dev/null || true
chmod 750 "$DATA_DIR"

if [[ "${START_AFTER:-0}" == "1" ]]; then
  systemctl start "$SERVICE"
fi

echo "OK restored $DATA_DIR from $ARCHIVE"
