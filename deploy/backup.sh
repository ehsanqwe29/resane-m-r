#!/usr/bin/env bash
# Backup the Resane123 request store.
#
#   sudo ./deploy/backup.sh                       # uses /var/lib/resane123
#   DATA_DIR=/srv/resane123/data ./deploy/backup.sh
#
# Cron (root): 15 3 * * * /opt/resane123/deploy/backup.sh >> /var/log/resane123-backup.log 2>&1
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/lib/resane123}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/resane123}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="${BACKUP_DIR}/resane123-${STAMP}.tar.gz"

if [[ ! -d "$DATA_DIR" ]]; then
  echo "ERROR: data directory $DATA_DIR does not exist" >&2
  exit 1
fi

umask 077
mkdir -p "$BACKUP_DIR"

tar -czf "$ARCHIVE" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")"
chmod 600 "$ARCHIVE"

# Optional remote copy: set BACKUP_REMOTE to a user@host:/path destination.
if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  scp -q "$ARCHIVE" "$BACKUP_REMOTE/" || echo "WARN: remote copy failed" >&2
fi

find "$BACKUP_DIR" -name 'resane123-*.tar.gz' -type f -mtime +"$RETENTION_DAYS" -delete

echo "OK $(date -Is) archive=$ARCHIVE size=$(du -h "$ARCHIVE" | cut -f1)"
