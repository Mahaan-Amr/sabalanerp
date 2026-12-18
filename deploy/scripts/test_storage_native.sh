#!/bin/sh
# Exercise the public preflight with offline host/CLI fixtures.
set -eu
script=$(dirname "$0")/storage-preflight.sh
backend_id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
root=$(mktemp -d)
trap 'rm -f "$root/env" "$root/trace" "$root/error"; rmdir "$root"' EXIT
cat > "$root/env" <<EOF
DEPLOYMENT_BACKUP_USER=sabalan-backup
DEPLOYMENT_BACKUP_OPERATIONS_USER=sabalan-backup-ops
DEPLOYMENT_BACKUP_HOST=backup
DEPLOYMENT_BACKUP_SSH_KEY_FILE=$root/env
DEPLOYMENT_BACKUP_OPERATIONS_SSH_KEY_FILE=$root/env
DEPLOYMENT_BACKUP_KNOWN_HOSTS_FILE=$root/env
EOF
export DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only SABALAN_DATABASE_TRANSPORT=native-postgres-v1
findmnt() { echo sabalan-backup@backup:/checkpoints; }
ssh() { echo "$*" >> "$root/trace"; echo receipt; }
python3() { echo "/var/lib/sabalan-postgres/data $backend_id frontend-id"; }
timeout() { echo engine; }
docker() {
  echo "$*" >> "$root/trace"
  case "$*" in
    'compose '*" ps -q backend") echo "$backend_id" ;;
    "inspect $backend_id")
      transport=',"SABALAN_DATABASE_TRANSPORT=native-postgres-v1"'
      if [ "${SIMULATE_NATIVE_CLIENT:-}" = 0 ]; then transport=; fi
      printf '[{"Id":"%s","State":{"Running":true},"Config":{"Labels":{"com.docker.compose.project":"sabalanerp","com.docker.compose.service":"backend","io.sabalan.release.application-topology":"erp-only"},"Env":["DEPLOYMENT_APPLICATION_TOPOLOGY=erp-only"%s]}}]\n' "$backend_id" "$transport" ;;
    'info --format {{.Driver}}') echo overlay2 ;;
    'image inspect '*) echo 40 ;;
    *) echo fixture ;;
  esac
}
node() {
  echo "$*" >> "$root/trace"
  case "$*" in
    *serving-application-topology*) command node "$(dirname "$script")/serving-application-topology.mjs" "$2" "$3" ;;
    *remoteRequiredBytes*) echo 1 ;;
    -e*) echo sabalanerp ;;
    *) echo receipt ;;
  esac
}
run_stage() (
  export DEPLOYMENT_STORAGE_STAGE=$1
  set -- "$root/env" "$root" "$root" 0 0 docker-compose.prod.yml
  . "$script"
)
run_stage forecast
grep -q -- '--postgres-root /var/lib/sabalan-postgres/data ' "$root/trace"
grep -q "inspect $backend_id" "$root/trace"
grep -q 'inspect --format {{.Image}} frontend-id' "$root/trace"
grep -q 'forecast 1' "$root/trace"
if grep -q 'postgres_data' "$root/trace"; then exit 1; fi
for stage in retire maintenance transfer; do
  : > "$root/trace"
  if run_stage "$stage" 2>"$root/error"; then exit 1; fi
  grep -q STORAGE_NATIVE_MUTATION_NOT_ADMITTED "$root/error"
  rm -f "$root/error"
done
# Only the locked management launcher may request native qualified retirement.
export SABALAN_STORAGE_MANAGE=1 SABALAN_STORAGE_WATCH=1
: > "$root/trace"
run_stage retire
grep -q -- '--stage retire .*--native-backup-source sabalan-backup@backup:/checkpoints' "$root/trace"
grep -q 'forecast 0' "$root/trace"
if grep -q ' preflight [0-9]' "$root/trace"; then exit 1; fi
for stage in maintenance transfer; do
  if run_stage "$stage" 2>"$root/error"; then exit 1; fi
  grep -q STORAGE_NATIVE_MUTATION_NOT_ADMITTED "$root/error"
done
unset SABALAN_STORAGE_MANAGE SABALAN_STORAGE_WATCH
# Never infer a Docker database when only the serving client's native marker remains.
unset SABALAN_DATABASE_TRANSPORT
: > "$root/trace"
export SIMULATE_NATIVE_CLIENT=1
if run_stage forecast; then exit 1; fi
if grep -q 'postgres_data' "$root/trace"; then exit 1; fi
export SIMULATE_NATIVE_CLIENT=0
run_stage forecast
grep -q 'volume inspect sabalanerp_postgres_data' "$root/trace"
