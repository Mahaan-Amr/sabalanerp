#!/bin/sh
set -eu
[ "$(id -u)" -eq 0 ] && [ "$#" -ge 5 ] || exit 1
repository="$1"
environment="$2"
shift 2
[ -z "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}${QUALIFIED_QA_FALLBACK_PLAN_FILE:-}${QUALIFIED_QA_FALLBACK_PLAN_SHA256:-}" ] || {
  echo 'QUALIFIED_HOST_ENVIRONMENT_MIXED' >&2
  exit 1
}
if [ "$1" = --qa ]; then
  [ "$#" -ge 6 ] || exit 1
  DEPLOYMENT_QA_REHEARSAL_PLAN_FILE="$2"
  DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256="$3"
  case "$DEPLOYMENT_QA_REHEARSAL_PLAN_FILE" in /srv/sabalanerp-qa/?*) ;; *) exit 1 ;; esac
  case "$DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256" in ''|*[!0-9a-f]*) exit 1 ;; esac
  [ "${#DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256}" -eq 64 ] || exit 1
  export DEPLOYMENT_QA_REHEARSAL_PLAN_FILE DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256
  shift 3
  if [ "$1" = --qa-fallback ]; then
    [ "$#" -eq 6 ] && [ "$4" = receive ] || exit 1
    QUALIFIED_QA_FALLBACK_PLAN_FILE="$2"
    QUALIFIED_QA_FALLBACK_PLAN_SHA256="$3"
    case "$QUALIFIED_QA_FALLBACK_PLAN_FILE" in /srv/sabalanerp-qa/?*) ;; *) exit 1 ;; esac
    case "$QUALIFIED_QA_FALLBACK_PLAN_SHA256" in ''|*[!0-9a-f]*) exit 1 ;; esac
    [ "${#QUALIFIED_QA_FALLBACK_PLAN_SHA256}" -eq 64 ] || exit 1
    export QUALIFIED_QA_FALLBACK_PLAN_FILE QUALIFIED_QA_FALLBACK_PLAN_SHA256
    shift 3
  fi
fi
mode="$1"
shift
cd "$repository"
[ "$(pwd -P)" = "$repository" ] && [ -f .deploy-state/deployment.lock ] || exit 1
[ ! -L .deploy-state/deployment.lock ] || exit 1
exec 9<.deploy-state/deployment.lock
flock -xn 9
node ./scripts/deployment-storage.mjs --engine-idle "$repository"
set -- node ./deploy/scripts/qualified-erp-artifacts.mjs "$mode" "$repository" "$environment" "$@"
if [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ]; then
  qa_namespace="$(stat -Lc 'net:[%i]' /run/netns/sabalanerp-qa)"
  if [ "$(readlink /proc/self/ns/net)" != "$qa_namespace" ]; then
    exec /usr/sbin/ip netns exec sabalanerp-qa "$@"
  fi
fi
exec "$@"
