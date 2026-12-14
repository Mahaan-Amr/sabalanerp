#!/bin/sh
set -eu
umask 077
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
case "$#" in 1|2) ;; *) exit 64 ;; esac
[ "$(id -u)" -eq 0 ] || exit 64
case "$1" in
  compatibility) [ "$#" -eq 1 ] || exit 64; mode=compatibility ;;
  ''|*[!0-9]*) exit 64 ;;
  *)
    [ "${#1}" -le 16 ] || exit 64
    mode="${2:-apply}"
    case "$mode" in apply|forecast) ;; *) exit 64 ;; esac
    ;;
esac
lock=/run/lock/sabalan-backup-storage.lock
[ ! -L "$lock" ] || exit 1
exec 9>>"$lock"
[ "$(stat -Lc '%d:%i:%u:%h' "$lock")" = "$(stat -Lc '%d:%i:%u:%h' /proc/self/fd/9)" ] || exit 1
[ "$(stat -c %u "$lock")" -eq 0 ] && [ "$(stat -c %h "$lock")" -eq 1 ] || exit 1
[ -z "$(find "$lock" -prune -perm /022 -print)" ] || exit 1
flock -n 9 || exit 75
if [ "$mode" = compatibility ]; then
  exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/node \
    /opt/sabalanerp-recovery/deploy/scripts/backup-checkpoint-retention.cjs --compatibility
fi
exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/node \
  /opt/sabalanerp-recovery/deploy/scripts/storage-preflight.mjs \
  --mode "$mode" --project sabalanerp-backup \
  --lock-file /run/lock/sabalan-backup-storage.lock --lock-fd 9 \
  --storage-root /srv/sabalanerp-recovery/checkpoints --required-bytes "$1" \
  --checkpoint-root /srv/sabalanerp-recovery/checkpoints \
  --audit /var/log/sabalanerp-backup/storage-cleanup.jsonl
