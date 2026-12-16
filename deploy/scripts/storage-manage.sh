#!/bin/sh
# Invoked by the pinned launcher with the deployment lock still held on fd 9.
set -eu
repository=$1
operations=$2
export SABALAN_STORAGE_MANAGE=1
preflight() {
  DEPLOYMENT_STORAGE_STAGE="$1" sh "$operations/deploy/scripts/storage-preflight.sh" \
    "$repository/deploy/.env.prod" "$repository" "$operations" 0 0 docker-compose.prod.yml 2>/dev/null
}
forecast() {
  receipts="$(preflight forecast)" || { echo STORAGE_FORECAST_UNAVAILABLE >&2; return 1; }
  printf '%s\n' "$receipts" | node "$operations/deploy/scripts/storage-preflight.mjs" "$1"
}

status=0
forecast --manage-plan || status=$?
[ "$status" = 3 ] || exit "$status"

# The retirement owner checks both checkpoint inventories and rechecks
# references at removal. Always measure again, including after partial work.
failed=0
preflight retire >/dev/null || { echo STORAGE_RETIREMENT_FAILED >&2; failed=1; }
status=0
forecast --watch || status=$?
[ "$failed" = 0 ] || exit 1
exit "$status"
