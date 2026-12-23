#!/bin/sh
# Install only from the independently checksum-verified production bundle.
set -eu
umask 077
[ "$(id -u)" = 0 ] && [ "$#" = 1 ] && [ "${#1}" = 40 ] || exit 64
case "$1" in *[!0-9a-f]*) exit 64 ;; esac
# Native ERP has a separate low-cost watch. Installing a fresh bundle
# must not reactivate the unbudgeted automatic retirement timer.
for marker in /etc/sabalan-postgres /run/sabalan-postgres /var/lib/sabalan-postgres /etc/sabalan-ingress /run/sabalan-ingress /etc/sabalan-runtime/native-recovery.json; do
  if [ -e "$marker" ] || [ -L "$marker" ]; then
    echo STORAGE_NATIVE_AUTOMATIC_RETIREMENT_NOT_ADMITTED >&2
    exit 1
  fi
done
bundle=/opt/sabalanerp-storage-$1
for dir in /opt "$bundle" /usr/local/lib /etc/systemd/system; do
  [ -d "$dir" ] && [ "$(realpath -e "$dir")" = "$dir" ] || exit 1
  unsafe="$(find "$dir" -maxdepth 0 \( ! -uid 0 -o -perm /022 \) -print)"
  [ -z "$unsafe" ] || exit 1
done
cd "$bundle"
unsafe="$(find . \( ! -uid 0 -o -perm /022 -o ! \( -type d -o \( -type f -links 1 \) \) \) -print -quit)"
[ -z "$unsafe" ] || exit 1
for script in storage-watch storage-preflight storage-manage; do
  sh -n "deploy/scripts/$script.sh"
done
for module in deploy/scripts/storage-preflight.mjs deploy/scripts/qualified-erp-retention.mjs scripts/deployment-storage.mjs; do
  node --check "$module"
done
# Import the offline identity gates from this pin without observing a live host.
python3 -IB -c 'import runpy; runpy.run_path("deploy/scripts/storage-native.py")'
install -o root -g root -m 0700 deploy/scripts/storage-watch.sh /usr/local/lib/sabalanerp-storage-manage.sh
install -o root -g root -m 0644 deploy/systemd/sabalanerp-storage-manage@.service deploy/systemd/sabalanerp-storage-manage@.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now "sabalanerp-storage-manage@$1.timer"
systemctl is-active "sabalanerp-storage-manage@$1.timer"
