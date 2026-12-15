#!/bin/sh
set -eu
# This is the forced SSH command for the operations key, not an interactive shell.
case "${SSH_ORIGINAL_COMMAND:-}" in
  'retain') exec /usr/bin/sudo -n /usr/local/sbin/sabalan-backup-retention ;;
  'compatibility') exec /usr/bin/sudo -n /usr/local/sbin/sabalan-backup-preflight compatibility ;;
  'preflight '*) mode=apply; required_bytes="${SSH_ORIGINAL_COMMAND#preflight }" ;;
  'forecast '*) mode=forecast; required_bytes="${SSH_ORIGINAL_COMMAND#forecast }" ;;
  *) exit 64 ;;
esac
case "$required_bytes" in ''|*[!0-9]*) exit 64;; esac
[ "${#required_bytes}" -le 16 ] || exit 64
set -- "$required_bytes"
[ "$mode" != forecast ] || set -- "$@" forecast
exec /usr/bin/sudo -n /usr/local/sbin/sabalan-backup-preflight "$@"
