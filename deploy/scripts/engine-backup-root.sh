#!/bin/sh
set -eu
[ "$#" -eq 1 ] && [ "$(/usr/bin/id -u)" = 0 ] || exit 64
case "$1" in
    verify-engine-v1|verify-engine-bulk-v1) ;;
    *) exit 64 ;;
esac
cd /
umask 077
ulimit -c 0
exec /usr/bin/env -i PATH=/usr/bin:/bin LC_ALL=C \
    /usr/bin/timeout --signal=KILL 3600 \
    /usr/bin/setpriv --no-new-privs --bounding-set=-all,+dac_read_search \
    /usr/bin/python3 -I -B /opt/sabalan-engine/deploy/scripts/native_engine_backup.py "$1"
