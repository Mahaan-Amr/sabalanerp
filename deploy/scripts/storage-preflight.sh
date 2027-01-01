#!/bin/sh
set -eu
for command in ssh findmnt; do command -v "$command" >/dev/null 2>&1 || { echo 'STORAGE_REQUIRED_COMMAND_MISSING' >&2; exit 1; }; done
# Called by deploy.sh while descriptor 9 owns the deployment lock.
env_file="$1"
repo_root="$2"
operations_root="$3"
required_local="$4"
required_remote="$5"
compose_file="${6:-docker-compose.prod.yml}"
case "$#" in 5|6|9) ;; *) echo 'STORAGE_ARGUMENT_INVALID' >&2; exit 1;; esac
# Installed candidates may be protected by the build owner or the prebuilt image selector.
protected_backend="${7:-${DEPLOYMENT_PREBUILT_BACKEND_EXECUTION_IMAGE:-}}"
protected_frontend="${8:-${DEPLOYMENT_PREBUILT_FRONTEND_EXECUTION_IMAGE:-}}"
topology="${DEPLOYMENT_APPLICATION_TOPOLOGY:-legacy-inquiry}"
case "$topology" in legacy-inquiry|erp-only) ;; *) echo 'STORAGE_APPLICATION_TOPOLOGY_INVALID' >&2; exit 1 ;; esac
protected_inquiry="${9-${DEPLOYMENT_PREBUILT_INQUIRY_EXECUTION_IMAGE:-}}"
if [ "${DEPLOYMENT_STORAGE_STAGE:-}" = native-erp-checkpoint ]; then
  [ "$#" -eq 9 ] && [ "$topology" = erp-only ] && [ "$required_local" = 0 ] && [ "$required_remote" = 0 ] || exit 1
fi
if [ "$#" -eq 9 ]; then
  [ -n "$7" ] && [ -n "$8" ] || exit 1
  case "$topology" in
    legacy-inquiry) [ -n "$9" ] || exit 1 ;;
    erp-only) [ -z "$9" ] || exit 1 ;;
  esac
fi
[ "$compose_file" = docker-compose.prod.yml ] || [ "$compose_file" = docker-compose.rehearsal.yml ] || { echo 'STORAGE_COMPOSE_INVALID' >&2; exit 1; }
# Validate the actual distinct operations identity before any cleanup request.
# Inspection only reads local prerequisites under this inherited host lock.
node "$operations_root/deploy/scripts/backup-retention-host.mjs" --inspect "$env_file"
for required_bytes in "$required_local" "$required_remote"; do
  case "$required_bytes" in ''|*[!0-9]*) echo 'STORAGE_CAPACITY_INVALID' >&2; exit 1;; esac
done
env_value() { awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$env_file"; }
backup_host="$(env_value DEPLOYMENT_BACKUP_HOST)"
backup_user="$(env_value DEPLOYMENT_BACKUP_USER)"
operations_user="$(env_value DEPLOYMENT_BACKUP_OPERATIONS_USER)"
backup_key="$(env_value DEPLOYMENT_BACKUP_SSH_KEY_FILE)"
operations_key="$(env_value DEPLOYMENT_BACKUP_OPERATIONS_SSH_KEY_FILE)"
backup_known_hosts="$(env_value DEPLOYMENT_BACKUP_KNOWN_HOSTS_FILE)"
remote_root="$(env_value DEPLOYMENT_REMOTE_MOUNT_HOST)"
report_root="$(env_value DEPLOYMENT_REPORT_DIR_HOST)"
case "$report_root" in /*) ;; *) report_root="$repo_root/${report_root#./}" ;; esac
native=0
for marker in /etc/sabalan-postgres /run/sabalan-postgres /var/lib/sabalan-postgres /etc/sabalan-ingress /run/sabalan-ingress /etc/sabalan-runtime/native-recovery.json; do
  if [ -e "$marker" ] || [ -L "$marker" ]; then native=1; fi
done
if [ -n "${SABALAN_DATABASE_TRANSPORT:-}" ] || [ -n "$(env_value SABALAN_DATABASE_TRANSPORT)" ]; then native=1; fi
if [ "$native" = 1 ]; then
  [ "$compose_file" = docker-compose.prod.yml ] && [ "$topology" = erp-only ] || exit 1
  case "${DEPLOYMENT_STORAGE_STAGE:-maintenance}" in
    forecast|private-frontend-transfer|private-erp-transfer|native-backup|native-build|native-erp-checkpoint) ;;
    *) echo STORAGE_NATIVE_MUTATION_NOT_ADMITTED >&2; exit 1 ;;
  esac
  for transport in "${SABALAN_DATABASE_TRANSPORT:-}" "$(env_value SABALAN_DATABASE_TRANSPORT)"; do
    case "$transport" in ''|native-postgres-v1) ;; *) exit 1 ;; esac
  done
  observation="$(/usr/bin/python3 -ISB -X pycache_prefix=/dev/null "$operations_root/deploy/scripts/storage-native.py" check "$repo_root" "$env_file")" || exit 1
  set -f
  set -- $observation
  set +f
  [ "$#" = 3 ] && [ "$1" = /var/lib/sabalan-postgres/data ] || exit 1
  postgres_root=$1
  serving_backend=$2
  serving_frontend=$3
  project=sabalanerp
else
  project="$(docker compose --env-file "$env_file" -f "$repo_root/$compose_file" config --format json | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(JSON.parse(s).name))')"
fi
case "$project" in ''|*[!a-z0-9_-]*) echo 'STORAGE_PROJECT_INVALID' >&2; exit 1;; esac
for value in "$backup_host" "$backup_user" "$operations_user"; do
  case "$value" in ''|-*|*[!a-zA-Z0-9._:-]*) echo 'STORAGE_BACKUP_HOST_INVALID' >&2; exit 1;; esac
done
backup_target="$(env_value DEPLOYMENT_BACKUP_TARGET)"
if [ "$backup_target" = qa ]; then
  [ "$compose_file" = docker-compose.rehearsal.yml ] \
    && [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ] \
    && [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ] \
    && [ "$backup_user" = sabalan-qa-backup ] \
    && [ "$operations_user" = sabalan-qa-backup-ops ] || { echo 'STORAGE_QA_BACKUP_TARGET_INVALID' >&2; exit 1; }
  backup_storage_root=/srv/sabalanerp-qa-recovery/checkpoints
else
  [ -z "$backup_target" ] || [ "$backup_target" = production ] || { echo 'STORAGE_BACKUP_TARGET_INVALID' >&2; exit 1; }
  [ "$backup_user" = sabalan-backup ] && [ "$operations_user" = sabalan-backup-ops ] || { echo 'STORAGE_BACKUP_ACCOUNT_INVALID' >&2; exit 1; }
  backup_storage_root=/srv/sabalanerp-recovery/checkpoints
fi
[ -r "$backup_key" ] && [ -r "$operations_key" ] && [ -r "$backup_known_hosts" ] || { echo 'STORAGE_BACKUP_KEY_MISSING' >&2; exit 1; }
if [ "$compose_file" = docker-compose.prod.yml ] && [ "$project" = sabalanerp ]; then
  # Never query BuildKit history or cache usage on this daemon.
  engine_info="$(timeout 20s docker info --format '{"version":{{json .ServerVersion}},"liveRestore":{{json .LiveRestoreEnabled}}}')" \
    || { echo 'STORAGE_ENGINE_UNAVAILABLE' >&2; exit 1; }
  printf '%s\n' "$engine_info" | node "$operations_root/deploy/scripts/storage-preflight.mjs" --engine-status >&2
fi
recovery_root="$(docker volume inspect "${project}_backend_recovery" --format '{{.Mountpoint}}')"
coordination_root="$(docker volume inspect "${project}_recovery_coordination" --format '{{.Mountpoint}}')"
docker_root="$(docker info --format '{{.DockerRootDir}}')"
mount_source="$(findmnt --noheadings --output SOURCE --target "$remote_root")"
[ "$mount_source" = "$backup_user@$backup_host:/checkpoints" ] || { echo 'STORAGE_BACKUP_MOUNT_IDENTITY_MISMATCH' >&2; exit 1; }
storage_stage="${DEPLOYMENT_STORAGE_STAGE:-maintenance}"
case "$storage_stage" in
  native-backup|native-build|native-erp-checkpoint)
    [ "$native" = 1 ] && [ "$topology" = erp-only ] || exit 1
    [ "$storage_stage" != native-build ] || [ "$required_local" -gt 0 ] || exit 1
    storage_stage=maintenance
    storage_mode=plan
    ;;
  private-frontend-transfer|private-erp-transfer)
    [ "$native" = 1 ] && [ "$topology" = erp-only ] || exit 1
    storage_stage=transfer
    storage_mode=plan
    ;;
  maintenance|transfer) storage_mode=apply ;;
  retire) [ "$compose_file" = docker-compose.prod.yml ] && [ "$project" = sabalanerp ] || exit 1; storage_mode=apply ;;
  forecast) storage_mode=forecast ;;
  *) echo 'STORAGE_STAGE_INVALID' >&2; exit 1 ;;
esac
backup_ssh() {
  ssh -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -o "UserKnownHostsFile=$backup_known_hosts" -i "$operations_key" "$operations_user@$backup_host" "$1"
}
if [ "$storage_stage" = transfer ] || [ "$storage_stage" = maintenance ]; then
  backup_capabilities="$(backup_ssh compatibility)" || { echo 'STORAGE_BACKUP_RETENTION_OWNER_UNPROVEN' >&2; exit 1; }
  printf '%s\n' "$backup_capabilities" | node "$operations_root/deploy/scripts/backup-retention-host.mjs" --verify-capabilities "$backup_storage_root" \
    || { echo 'STORAGE_BACKUP_RETENTION_OWNER_UNPROVEN' >&2; exit 1; }
fi
if [ "$compose_file" = docker-compose.prod.yml ] && [ "$topology" = erp-only ] \
  && { [ "$storage_stage" = transfer ] || [ "$storage_stage" = maintenance ]; }; then
  backup_forecast="$(backup_ssh 'forecast 0')" || { echo 'STORAGE_BACKUP_FORECAST_UNPROVEN' >&2; exit 1; }
  printf '%s\n' "$backup_forecast" | node "$operations_root/deploy/scripts/storage-preflight.mjs" --verify-backup production forecast 0 >/dev/null \
    || { echo 'STORAGE_BACKUP_FORECAST_UNPROVEN' >&2; exit 1; }
fi

# Derive checkpoint scope from the serving backend. The first ERP-only
# candidate still needs the old database for rollback and its final archive.
if [ "$native" = 0 ]; then serving_backend="$(docker compose --env-file "$env_file" -f "$repo_root/$compose_file" ps -q backend)"; fi
serving_topology="$(docker inspect "$serving_backend" | node "$operations_root/deploy/scripts/serving-application-topology.mjs" "$serving_backend" "$native")" || exit 1
if [ "$native" = 1 ]; then [ "$serving_topology" = erp-only ] || exit 1; fi
if [ "$native" = 0 ]; then postgres_root="$(docker volume inspect "${project}_postgres_data" --format '{{.Mountpoint}}')"; fi
set -- --stage "$storage_stage" --repository-root "$repo_root" --postgres-root "$postgres_root" \
  --recovery-root "$recovery_root" --report-root "$report_root"
if [ "$compose_file" = docker-compose.prod.yml ] && [ "$project" = sabalanerp ]; then
  set -- "$@" --qualified-retention production --scanner-coordination-root "$coordination_root"
fi
for volume in backend_storage_contracts backend_storage_hr_hiring backend_storage_accounting_contracts backend_storage_dispatch_documents backend_storage_support_tickets backend_storage_performance_exports backend_uploads recovery_coordination; do
  source_root="$(docker volume inspect "${project}_$volume" --format '{{.Mountpoint}}')"
  set -- "$@" --source-root "$source_root"
done
if [ "$serving_topology" = legacy-inquiry ]; then
  inquiry_root="$(docker volume inspect "${project}_inquiry_data" --format '{{.Mountpoint}}')"
  if [ "$topology" = erp-only ]; then
    set -- "$@" --retiring-inquiry-root "$inquiry_root"
  else
    set -- "$@" --source-root "$inquiry_root"
  fi
fi
if [ "$storage_stage" = transfer ] || [ "$storage_stage" = forecast ]; then
  case "$(docker info --format '{{.Driver}}')" in
    overlay2) image_root="$docker_root/overlay2"; content_root="$docker_root" ;;
    overlayfs)
      # Support the native Engine's managed and system containerd layouts. If
      # both layouts are present on different devices require an unambiguous host.
      image_root=
      for candidate in "$docker_root/containerd/daemon" /var/lib/containerd; do
        [ -d "$candidate/io.containerd.snapshotter.v1.overlayfs" ] || continue
        if [ -n "$image_root" ] && [ "$(stat -c %d -- "$image_root")" != "$(stat -c %d -- "$candidate")" ]; then
          echo 'STORAGE_IMAGE_ROOT_AMBIGUOUS' >&2
          exit 1
        fi
        image_root="$candidate"
      done
      [ -n "$image_root" ] || { echo 'STORAGE_IMAGE_ROOT_UNPROVEN' >&2; exit 1; }
      content_root="$image_root/io.containerd.content.v1.content"
      image_root="$image_root/io.containerd.snapshotter.v1.overlayfs"
      ;;
    *) echo 'STORAGE_IMAGE_STORE_UNSUPPORTED' >&2; exit 1 ;;
  esac
  set -- "$@" --image-root "$image_root" --content-root "$content_root"
fi
if [ "$storage_stage" = transfer ]; then
  set -- "$@" --transfer-plan "${DEPLOYMENT_STORAGE_TRANSFER_PLAN:?STORAGE_TRANSFER_PLAN_REQUIRED}"
elif [ "$storage_stage" = forecast ]; then
  # The actual next archive sizes are measured before its transfer. Until then
  # use the installed backend and frontend sizes for both archive and layers.
  forecast_bytes=0
  forecast_services='backend frontend'
  # Only private staging of an exact UI-only descendant reuses the running
  # backend. This is a forecast, never a transfer plan or release admission.
  if [ -n "${SABALAN_PREVIEW_FRONTEND_COMMIT:-}" ]; then
    [ "$native" = 1 ] && [ "$storage_mode" = forecast ] && [ "$topology" = erp-only ] || exit 1
    serving_commit="$(git -C "$repo_root" --no-replace-objects rev-parse HEAD)"
    for running in "$serving_backend" "$serving_frontend"; do
      observed="$(docker inspect --format '{{index .Config.Labels "io.sabalan.performance.source-commit"}}' "$running")"
      [ "$observed" = "$serving_commit" ] || exit 1
    done
    decision="$(node "$operations_root/deploy/scripts/erp-blue-green-candidate.mjs" "$repo_root" "$serving_commit" "$SABALAN_PREVIEW_FRONTEND_COMMIT")"
    node -e 'if(JSON.parse(process.argv[1]).route!=="blue-green-qualification")process.exit(1)' "$decision"
    forecast_services=frontend
  fi
  for service in $forecast_services; do
    if [ "$native" = 1 ]; then
      case "$service" in backend) running=$serving_backend ;; frontend) running=$serving_frontend ;; esac
    else
      running="$(docker compose --env-file "$env_file" -f "$repo_root/$compose_file" ps -q "$service")"
    fi
    image="$(docker inspect --format '{{.Image}}' "$running")"
    bytes="$(docker image inspect --format '{{.Size}}' "$image")"
    case "$bytes" in ''|*[!0-9]*) echo 'STORAGE_FORECAST_IMAGE_SIZE_INVALID' >&2; exit 1;; esac
    forecast_bytes=$((forecast_bytes + bytes))
  done
  set -- "$@" --forecast-image-bytes "$forecast_bytes"
fi
# Protect the exact installed targets from owned cleanup.
if [ -n "${protected_backend}${protected_frontend}${protected_inquiry}" ]; then
  for protected_image in "${protected_backend}" "${protected_frontend}" "${protected_inquiry}"; do
    if [ "$topology" = erp-only ] && [ -z "$protected_image" ]; then continue; fi
    [ "${#protected_image}" -eq 71 ] || { echo 'STORAGE_PREBUILT_IMAGE_INVALID' >&2; exit 1; }
    case "$protected_image" in sha256:*) ;; *) echo 'STORAGE_PREBUILT_IMAGE_INVALID' >&2; exit 1;; esac
    protected_digest="${protected_image#sha256:}"
    case "$protected_digest" in *[!a-f0-9]*) echo 'STORAGE_PREBUILT_IMAGE_INVALID' >&2; exit 1;; esac
    set -- "$@" --protected-image "$protected_image"
  done
fi
# Both hosts must finish this phase before building images or blocking users.
local_result="$(node "$operations_root/deploy/scripts/storage-preflight.mjs" \
  --mode "$storage_mode" --project "$project" --lock-file "$repo_root/.deploy-state/deployment.lock" --lock-fd 9 \
  --storage-root "$docker_root" --required-bytes "$required_local" \
  --checkpoint-root "$recovery_root/packages" --checkpoint-root "$remote_root" \
  --journal-root "$report_root" \
  --document "$coordination_root/deployment-checkpoint.json" \
  --document "$coordination_root/pending-restore.json" \
  --document "$coordination_root/customer-allocation-active-retention.json" \
  --document "$report_root/active-deployment-session.json" \
  --audit "$report_root/storage-cleanup-local.jsonl" "$@")"
printf '%s\n' "$local_result"
[ "$storage_stage" != retire ] || exit 0
remote_measured="$(printf '%s\n' "$local_result" | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const n=JSON.parse(s).remoteRequiredBytes;if(!Number.isSafeInteger(n)||n<0)process.exit(1);console.log(n);});')"
if [ "$remote_measured" -gt "$required_remote" ]; then required_remote="$remote_measured"; fi
backup_command=preflight
[ "$storage_stage" != forecast ] && [ "$storage_mode" != plan ] || backup_command=forecast
backup_result="$(backup_ssh "$backup_command $required_remote")"
printf '%s\n' "$backup_result" | node "$operations_root/deploy/scripts/storage-preflight.mjs" \
  --verify-backup "${backup_target:-production}" "$storage_mode" "$required_remote"
