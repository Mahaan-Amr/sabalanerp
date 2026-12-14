#!/bin/sh
set -eu
umask 077
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
case "$#" in 1|2) ;; *) exit 64 ;; esac
mode="${2:-apply}"
case "$mode" in apply|forecast) ;; *) exit 64 ;; esac
case "$1" in ''|*[!0-9]*) exit 64;; esac
[ "${#1}" -le 16 ] && [ "$(id -u)" -eq 0 ] || exit 64
exec 9>>/run/lock/sabalan-backup-storage.lock
flock -n 9 || exit 75
exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/node \
  /opt/sabalanerp-recovery/deploy/scripts/storage-preflight.mjs \
  --mode "$mode" --project sabalanerp-backup \
  --lock-file /run/lock/sabalan-backup-storage.lock --lock-fd 9 \
  --storage-root /srv/sabalanerp-recovery/checkpoints --required-bytes "$1" \
  --checkpoint-root /srv/sabalanerp-recovery/checkpoints \
  --audit /var/log/sabalanerp-backup/storage-cleanup.jsonl
