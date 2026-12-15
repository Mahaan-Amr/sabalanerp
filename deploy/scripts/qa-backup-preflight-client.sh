#!/bin/sh
set -eu
# Restricted SSH command for the QA operations key.
case "${SSH_ORIGINAL_COMMAND:-}" in
  'compatibility') exec /usr/bin/sudo -n /usr/local/sbin/sabalan-qa-backup-preflight compatibility ;;
  'retain') exec /usr/bin/sudo -n /usr/local/sbin/sabalan-qa-backup-retention ;;
  'preflight '*) mode=apply; required_bytes="${SSH_ORIGINAL_COMMAND#preflight }" ;;
  'forecast '*) mode=forecast; required_bytes="${SSH_ORIGINAL_COMMAND#forecast }" ;;
  *) exit 64 ;;
esac
case "$required_bytes" in ''|*[!0-9]*) exit 64;; esac
[ "${#required_bytes}" -le 16 ] || exit 64
set -- "$required_bytes"
[ "$mode" != forecast ] || set -- "$@" forecast
exec /usr/bin/sudo -n /usr/local/sbin/sabalan-qa-backup-preflight "$@"
