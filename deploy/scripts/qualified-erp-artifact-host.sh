#!/bin/sh
set -eu
[ "$(id -u)" -eq 0 ] && [ "$#" -ge 5 ] || exit 1
repository="$1"
environment="$2"
mode="$3"
shift 3
cd "$repository"
[ "$(pwd -P)" = "$repository" ] && [ -f .deploy-state/deployment.lock ] || exit 1
[ ! -L .deploy-state/deployment.lock ] || exit 1
exec 9<.deploy-state/deployment.lock
flock -xn 9
exec node ./deploy/scripts/qualified-erp-artifacts.mjs "$mode" "$repository" "$environment" "$@"
