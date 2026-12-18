#!/bin/sh
set -eu
[ "$#" -eq 0 ] || exit 64
case "${SSH_ORIGINAL_COMMAND:-}" in
    verify-engine-v1|verify-engine-bulk-v1)
        exec /usr/bin/sudo -n /usr/local/sbin/sabalan-engine-verify "$SSH_ORIGINAL_COMMAND" ;;
    *) exit 64 ;;
esac
