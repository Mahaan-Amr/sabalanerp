#!/bin/sh
set -eu
umask 077
[ "$(id -u)" = 0 ] && [ "$#" -ge 1 ] && [ "${#1}" = 40 ] || exit 64
[ "$#" = 1 ] || { [ "$#" = 2 ] && [ "$2" = --manage ]; } || exit 64
case "$1" in *[!0-9a-f]*) exit 64 ;; esac
operations=/opt/sabalanerp-storage-$1
repository=/opt/sabalanerp
cd "$repository"

# Refuse redirected paths and any code another account could replace.
for dir in /opt "$operations" "$repository" "$repository/.deploy-state" "$repository/deploy"; do
  [ -d "$dir" ] && [ "$(realpath -e "$dir")" = "$dir" ] || exit 1
  unsafe="$(find "$dir" -maxdepth 0 \( ! -uid 0 -o -perm /022 \) -print)"
  [ -z "$unsafe" ] || exit 1
done
unsafe="$(find "$operations" docker-compose.prod.yml deploy/.env.prod .deploy-state/deployment.lock \
  \( ! -uid 0 -o -perm /022 -o ! \( -type d -o \( -type f -links 1 \) \) \) -print -quit)"
[ -z "$unsafe" ] || { echo STORAGE_WATCH_UNSAFE_INSTALL >&2; exit 1; }

exec 9<.deploy-state/deployment.lock
flock -n -E 75 9 || {
  status=$?
  [ "$status" = 75 ] || exit 1
  echo STORAGE_WATCH_BUSY
  exit 0
}
node "$operations/scripts/deployment-storage.mjs" --engine-idle "$repository"
export SABALAN_STORAGE_WATCH=1 DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only DEPLOYMENT_STORAGE_STAGE=forecast
if [ "$#" = 2 ]; then
  exec sh "$operations/deploy/scripts/storage-manage.sh" "$repository" "$operations"
fi
# Keep the three original receipts private. Never pipe a failed probe into a successful consumer.
receipts="$(sh "$operations/deploy/scripts/storage-preflight.sh" \
  "$repository/deploy/.env.prod" "$repository" "$operations" 0 0 docker-compose.prod.yml 2>/dev/null)" || {
  echo STORAGE_FORECAST_UNAVAILABLE >&2
  exit 1
}
printf '%s\n' "$receipts" | node "$operations/deploy/scripts/storage-preflight.mjs" --watch
