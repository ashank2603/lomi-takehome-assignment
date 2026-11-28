#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-}" = "1" ]; then
  echo "Applying database migrations"
  pnpm --filter @lomi/db exec prisma migrate deploy
fi

exec "$@"
