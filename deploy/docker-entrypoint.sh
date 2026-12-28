#!/bin/sh
# Container entrypoint: apply environment-specific configuration, then start the server.
set -eu

if [ -z "${ADMIN_PASSWORD_HASH:-}" ]; then
  echo "[entrypoint] ADMIN_PASSWORD_HASH is empty: the request console is disabled (form submission still works)."
  echo "[entrypoint] generate one with: npm run admin:hash -- '<password>'"
fi
if [ -n "${ADMIN_PASSWORD:-}" ] && [ -z "${ADMIN_PASSWORD_HASH:-}" ]; then
  echo "[entrypoint] WARNING: ADMIN_PASSWORD is set in plain text; prefer ADMIN_PASSWORD_HASH."
fi

node /app/server/runtime.mjs

exec node /app/server/index.mjs
