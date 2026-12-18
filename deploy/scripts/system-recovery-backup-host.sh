#!/bin/sh
# Sourced only by the protected host runner after its canonical host lock.

system_recovery_owner_command() {
  if [ "${SYSTEM_RECOVERY_OWNER_HANDOFF:-0}" -eq 1 ]; then
    run_backend sh scripts/with-backend-control-ownership.sh node dist/scripts/system-recovery-owner.js \
      --sealed "${SYSTEM_RECOVERY_OPERATION_ID}" "${SYSTEM_RECOVERY_OWNER_ACTION}" <&8 8<&-
    return
  fi
  run_backend sh scripts/with-backend-control-ownership.sh node dist/scripts/system-recovery-owner.js \
    "${SYSTEM_RECOVERY_OPERATION_ID}" <&8 8<&-
}

assert_system_recovery_advisory() {
  [ -n "${ADVISORY_PID}" ] && kill -0 "${ADVISORY_PID}" 2>/dev/null || return 1
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    python3 -EsB "$SCRIPT_DIR/native_private_session.py" check-backup "$DEPLOYMENT_ID" "$ADVISORY_PID" 7<&- 8<&-
    return $?
  fi
  owner_count="$(compose exec -T postgres sh -c "
    psql -XAt -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d postgres -c \"
      SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid)
      WHERE a.application_name = '${ADVISORY_APPLICATION_NAME}' AND a.datname = 'postgres'
        AND l.locktype = 'advisory' AND l.mode = 'ExclusiveLock' AND l.granted
        AND l.classid = 0 AND l.objid = ${ADVISORY_LOCK_KEY} AND l.objsubid = 1\";
  ")"
  [ "${owner_count}" = 1 ]
}

# Every post-owner child shares the original absolute mutation deadline. A
# native startup guardian retains its Docker children and already stops new
# admission at that deadline; read-only probes are retained until actual exit.
# Gates additionally have an exact named container that this owner may stop.
run_system_recovery_postowner() {
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" != RESTORE ]; then
    run_original_owned_with_heartbeat "$@"
    return
  fi
  node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" within-budget "${restore_mutation_started}" || return 124
  "$@" </dev/null &
  owned_pid=$!
  postowner_expired=0
  postowner_heartbeat_elapsed=0
  postowner_heartbeat_good=1
  while kill -0 "${owned_pid}" 2>/dev/null; do
    sleep 5
    if [ "${postowner_expired}" -eq 0 ] \
      && ! node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" within-budget "${restore_mutation_started}"; then
      postowner_expired=1
      phase ROLLBACK_STARTED >&2 || postowner_heartbeat_good=0
      if [ "${DEPLOYMENT_GATE_MODE:-}" = APPLICATION_RECOVERY ]; then
        node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" stop-gates \
          "${SYSTEM_RECOVERY_GATES_CONTAINER}" "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
          "${DEPLOYMENT_ID}" "${SYSTEM_RECOVERY_OPERATION_ID}" || postowner_heartbeat_good=0
      fi
    fi
    postowner_heartbeat_elapsed=$((postowner_heartbeat_elapsed + 5))
    if [ "${postowner_heartbeat_elapsed}" -ge 15 ]; then
      { assert_system_recovery_advisory && verify_public_maintenance && control heartbeat; } >&2 || postowner_heartbeat_good=0
      postowner_heartbeat_elapsed=0
    fi
  done
  postowner_status=0
  wait "${owned_pid}" || postowner_status=$?
  owned_pid=""
  [ "${postowner_expired}" -eq 0 ] && [ "${postowner_heartbeat_good}" -eq 1 ] || return 124
  node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" within-budget "${restore_mutation_started}" || return 124
  return "${postowner_status}"
}

verify_system_recovery_reopened_configuration() {
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" "${backup_capture_mode}verify" "${backup_snapshot}" "${ENV_FILE}"
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    verify_database_role_pin "$(compose ps -q backend)"
  else
    verify_database_role_pin "$(compose ps -q backend)" "$(compose ps -q postgres)"
  fi
}

capture_system_recovery_runtime_after() {
  # mktemp exclusively creates a mode-0600 file beside the root-owned session.
  # Keep the phase-owning monitor in this shell; only the readback may use a
  # command substitution. A failed capture stays private for incident review.
  runtime_proof_file="$(mktemp "${SESSION_HOST_PATH}.runtime-proof.XXXXXX")" || return 1
  exec 6>"${runtime_proof_file}" || return 1
  runtime_proof_status=0
  run_system_recovery_postowner compose exec -T backend node dist/scripts/system-recovery-runtime-proof.js >&6 || runtime_proof_status=$?
  exec 6>&-
  [ "${runtime_proof_status}" -eq 0 ] || return "${runtime_proof_status}"
  SYSTEM_RECOVERY_RUNTIME_AFTER="$(cat "${runtime_proof_file}")" || return 1
  rm -- "${runtime_proof_file}" || return 1
  export SYSTEM_RECOVERY_RUNTIME_AFTER
}

system_recovery_backup_failure() {
  backup_status="$1"
  trap - EXIT
  trap '' INT TERM HUP
  # Wait for the original attached Compose child before releasing host FD9.
  if [ -n "${backup_owner_pid:-}" ]; then wait "${backup_owner_pid}" || true; fi
  if [ -n "${owned_pid:-}" ]; then wait "${owned_pid}" || true; fi
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ] \
    && [ "${MUTATION_STARTED:-0}" -eq 1 ] && [ "${PUBLIC_TRAFFIC_OPEN:-0}" -eq 0 ] \
    && [ "${ROLLBACK_ALREADY_ATTEMPTED:-0}" -eq 0 ] \
    && node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" verify-startup-closed "${backup_snapshot}"; then
    if system_recovery_checkpoint_rollback; then exit 0; fi
  fi
  if [ "${MAINTENANCE_ACTIVE}" -eq 1 ]; then
    control maintenance-on || true
    if [ "${MUTATION_STARTED:-0}" -eq 1 ]; then
      DEPLOYMENT_PHASE=RECOVERY_REQUIRED DEPLOYMENT_RESULT=RECOVERY_REQUIRED control finish || true
    fi
    echo 'System Recovery backup held in maintenance. Preserve the active journal and investigate before reopening.' >&2
  fi
  cleanup_locks
  exit "${backup_status}"
}

system_recovery_checkpoint_rollback() {
  ROLLBACK_ALREADY_ATTEMPTED=1
  control maintenance-on && verify_public_maintenance && assert_system_recovery_advisory && control heartbeat || return 1
  verify_database_role_pin && drain_release_for_rollback && assert_native_runtime_closed || return 1
  # The original child has been reaped. Resolve only its bound journal under
  # this same owner before the single canonical verified-checkpoint rollback.
  run_original_owned_with_heartbeat run_backend sh scripts/with-backend-control-ownership.sh \
    node dist/scripts/system-recovery-owner-reconcile.js "${SYSTEM_RECOVERY_OPERATION_ID}" || return 1
  if [ "${DEPLOYMENT_PHASE:-}" != ROLLBACK_STARTED ]; then phase ROLLBACK_STARTED || return 1; fi
  run_original_owned_with_heartbeat run_backend sh scripts/with-backend-control-ownership.sh \
    node dist/scripts/deployment-rollback.js || return 1
  run_original_owned_with_heartbeat run_backend sh scripts/with-backend-control-ownership.sh \
    node dist/scripts/deployment-finalize-recovery.js || return 1
  run_original_owned_with_heartbeat run_backend sh scripts/with-backend-control-ownership.sh \
    node dist/scripts/system-recovery-rollback-receipt.js "${SYSTEM_RECOVERY_OPERATION_ID}" || return 1
  assert_native_runtime_closed && assert_system_recovery_advisory && control heartbeat || return 1
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" "${backup_capture_mode}verify" "${backup_snapshot}" "${ENV_FILE}" || return 1
  rollback_snapshot="${backup_snapshot}.rollback.json"
  node -e 'const fs=require("node:fs"),s=process.argv[1],d=process.argv[2];const f=fs.openSync(d,"wx",0o400);try{fs.writeFileSync(f,fs.readFileSync(s));fs.fsyncSync(f)}finally{fs.closeSync(f)}' "${backup_snapshot}" "${rollback_snapshot}" || return 1
  rollback_restart_started="$(node -e 'process.stdout.write(process.hrtime.bigint().toString())')"
  # Emergency recovery may outlast the mutation deadline. Its separate original-
  # container restart is still bounded and requires the rollback owner receipt.
  run_original_owned_with_heartbeat node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" start-rolled-back \
    "${rollback_snapshot}" "${ENV_FILE}" "${REPO_ROOT}/${COMPOSE_FILE}" 300 "${rollback_restart_started}" "${SESSION_HOST_PATH}" || return 1
  SYSTEM_RECOVERY_RUNTIME_AFTER="$(compose exec -T backend node dist/scripts/system-recovery-runtime-proof.js)" || return 1
  export SYSTEM_RECOVERY_RUNTIME_AFTER
  DEPLOYMENT_GATE_MODE=APPLICATION_RECOVERY_ROLLBACK run_original_owned_with_heartbeat run_backend node dist/scripts/deployment-gates.js || return 1
  verify_public_maintenance && assert_system_recovery_advisory && control heartbeat || return 1
  PUBLIC_TRAFFIC_OPEN=1
  control maintenance-off || return 1
  DEPLOYMENT_PHASE=ROLLED_BACK DEPLOYMENT_RESULT=ROLLED_BACK control finish || return 1
  MAINTENANCE_ACTIVE=0
  node "${SYSTEM_RECOVERY_BACKUP_HOST}" clear "${SYSTEM_RECOVERY_BACKUP_INTENT}" "${DEPLOYMENT_ID}" "${SYSTEM_RECOVERY_OPERATION_ID}" || return 1
  cleanup_locks
  echo 'System Recovery failed; the verified pre-request checkpoint and original release reopened.'
}

system_recovery_checkpoint() {
  capture_clamav_checkpoint
  assert_qa_remote_checkpoint_mount
  run_original_owned_with_heartbeat host_backup_retention BEFORE_CHECKPOINT
  bind_host_backup_retention_receipt BEFORE_CHECKPOINT
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    # Keep the original attached client under the failure trap until it exits.
    # A heartbeat failure cannot prove the checkpoint container has stopped.
    run_original_owned_with_heartbeat --deadline-seconds 3600 run_backend node dist/scripts/deployment-checkpoint.js
  else
    run_backend_timed_with_heartbeat 3600 node dist/scripts/deployment-checkpoint.js
  fi
  assert_original_legacy_still_stopped
  assert_qa_remote_checkpoint_mount
  phase LOCAL_CHECKPOINT_VERIFIED
  phase REMOTE_CHECKPOINT_VERIFIED
  run_original_owned_with_heartbeat host_backup_retention AFTER_CHECKPOINT
  bind_host_backup_retention_receipt AFTER_CHECKPOINT
  run_original_owned_with_heartbeat run_backend node dist/scripts/deployment-retention-local.js apply AFTER_CHECKPOINT
}

run_system_recovery_backup() {
  trap 'system_recovery_backup_failure $?' EXIT
  trap 'exit 130' INT TERM HUP
  [ "$(id -u)" = 0 ] && [ "${REPO_ROOT}" = /opt/sabalanerp ] || return 1
  case "${COMPOSE_FILE}" in
    docker-compose.prod.yml)
      [ -z "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ] || return 1
      ;;
    docker-compose.rehearsal.yml)
      [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_FILE:-}" ] && [ -n "${DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256:-}" ] \
        && [ "$(node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-qa.mjs" select "${ENV_FILE}" "${DEPLOYMENT_SECRET_DIR}/system-recovery-owner-private.pem")" = docker-compose.rehearsal.yml ] || return 1
      ;;
    *) return 1 ;;
  esac
  [ ! -e "${SESSION_HOST_PATH}" ] && [ ! -L "${SESSION_HOST_PATH}" ] \
    && [ ! -e "${CONFIGURATION_STATE}" ] && [ ! -L "${CONFIGURATION_STATE}" ] || return 1
  [ "$(env_value BACKEND_DATABASE_USER)" = sabalan_application_runtime ] || {
    echo 'System Recovery owner backup requires the restricted serving database identity.' >&2
    return 1
  }
  ENV_FILE="$(realpath -- "${ENV_FILE}")"

  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    [ "$REPO_ROOT" = /opt/sabalanerp ] && [ "$COMPOSE_FILE" = docker-compose.prod.yml ] \
      && [ "$ENV_FILE" = /opt/sabalanerp/deploy/.env.prod ] \
      && [ "$SESSION_HOST_PATH" = /opt/sabalanerp/reports/deploy/active-deployment-session.json ] \
      && [ "$(realpath -- "${SESSION_HOST_PATH%/*}")" = "${SESSION_HOST_PATH%/*}" ] \
      && [ "$(realpath -- "$REPO_ROOT/$COMPOSE_FILE")" = "$REPO_ROOT/$COMPOSE_FILE" ] \
      && [ "$SYSTEM_RECOVERY_OWNER_HANDOFF" -eq 0 ] && [ "$SYSTEM_RECOVERY_OWNER_ACTION" = BACKUP ] \
      && [ "$protected_backend_role" = RESTRICTED ] && [ "$ERP_EDGE_FALLBACK" -eq 0 ] || exit 1
    native_runtime="$(python3 -EsB "$SCRIPT_DIR/native_private_session.py" backup-runtime </dev/null 7<&- 8<&-)" || exit 1
    SABALAN_POSTGRES_SOCKET_GID="${native_runtime%% *}"
    NATIVE_ROLLBACK_POSTGRES="${native_runtime#* }"
    [ "${#NATIVE_ROLLBACK_POSTGRES}" -eq 71 ] || exit 1
    case "$SABALAN_POSTGRES_SOCKET_GID" in ''|*[!0-9]*) exit 1;; esac
    export SABALAN_POSTGRES_SOCKET_GID
    select_application_topology erp-only || exit 1
  fi

  # Snapshot the immutable running set and keep the original topology,
  # including a legacy scanner when the existing release uses it.
  previous_backend_id="$(compose ps -q backend)" || return 1
  DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY="$(observe_running_application_topology "${previous_backend_id}")" || return 1
  DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY="${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}"
  export DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY DEPLOYMENT_TARGET_APPLICATION_TOPOLOGY
  select_application_topology "${DEPLOYMENT_PREVIOUS_APPLICATION_TOPOLOGY}" || return 1
  case "$(docker inspect --format '{{index .Config.Labels "io.sabalan.release.upload-policy"}}' "${previous_backend_id}")" in
    no-malware-scan) ;;
    ''|'<no value>') LEGACY_RELEASE_GRAPH=1 ;;
    *) return 1 ;;
  esac
  set --
  backup_capture_mode=""
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    set -- --native-backup
    backup_capture_mode=native-
  fi
  existing_exports="$(capture_only_services | node "${OPERATIONS_ROOT}/scripts/deployment-existing-release.mjs" "$@")"
  eval "${existing_exports}"
  DEPLOYMENT_TARGET_BACKEND_IMAGE="${DEPLOYMENT_BACKEND_IMAGE}"
  DEPLOYMENT_PREVIOUS_BACKEND_IMAGE="${DEPLOYMENT_BACKEND_IMAGE}"
  DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE="${DEPLOYMENT_FRONTEND_IMAGE}"
  DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE="${DEPLOYMENT_INQUIRY_IMAGE:-}"
  DEPLOYMENT_PREVIOUS_NGINX_IMAGE="${DEPLOYMENT_NGINX_IMAGE}"
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="${NATIVE_ROLLBACK_POSTGRES:?}"
  else
    DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE="${DEPLOYMENT_POSTGRES_IMAGE}"
  fi
  DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE="${DEPLOYMENT_CLAMAV_IMAGE:-}"
  DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT="$(docker inspect "${previous_backend_id}" | node scripts/performance-deployment-environment.mjs capture)"
  # PostgreSQL limits application_name to 63 bytes, including the advisory-lock prefix.
  DEPLOYMENT_RELEASE_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(6).toString("hex"))')-backup"
  DEPLOYMENT_ID="deploy-${DEPLOYMENT_RELEASE_ID}"
  APP_COMMIT="${DEPLOYMENT_TARGET_COMMIT}"
  export DEPLOYMENT_TARGET_BACKEND_IMAGE DEPLOYMENT_RELEASE_ID DEPLOYMENT_ID DEPLOYMENT_OWNER APP_COMMIT
  export DEPLOYMENT_PREVIOUS_BACKEND_IMAGE DEPLOYMENT_PREVIOUS_FRONTEND_IMAGE DEPLOYMENT_PREVIOUS_INQUIRY_IMAGE
  export DEPLOYMENT_PREVIOUS_NGINX_IMAGE DEPLOYMENT_PREVIOUS_POSTGRES_IMAGE DEPLOYMENT_PREVIOUS_CLAMAV_IMAGE DEPLOYMENT_PREVIOUS_PERFORMANCE_ENVIRONMENT

  database_role_pin="$(database_role_pin_path)"
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    [ "$SYSTEM_RECOVERY_OWNER_ACTION" = BACKUP ] && [ "$LEGACY_RELEASE_GRAPH" -eq 0 ] || return 1
    protected_compose_config | python3 -EsB "$SCRIPT_DIR/native_private_session.py" pin-backup-roles \
      "$DEPLOYMENT_ID" "$previous_backend_id" || return 1
  else
    protected_compose_config | node "${OPERATIONS_ROOT}/deploy/scripts/protected-database-role-pin.mjs" pin \
      "${database_role_pin}" "${previous_backend_id}" "$(compose ps -q postgres)"
  fi
  backup_snapshot="${REPO_ROOT}/.deploy-state/system-recovery-backup-${DEPLOYMENT_ID}.json"
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" "${backup_capture_mode}snapshot" "${backup_snapshot}" "${ENV_FILE}"
  run_backend test -f dist/scripts/system-recovery-owner.js
  if [ "${SYSTEM_RECOVERY_OWNER_HANDOFF:-0}" -eq 1 ]; then
    preflight_status=0
    run_backend node dist/scripts/system-recovery-owner-preflight.js --sealed \
      "${SYSTEM_RECOVERY_OPERATION_ID}" "${SYSTEM_RECOVERY_OWNER_ACTION}" <&7 7<&- 8<&- || preflight_status=$?
    exec 7<&-
    if [ "${preflight_status}" -eq 75 ]; then
      cleanup_locks
      trap - EXIT INT TERM HUP
      return 0
    fi
    [ "${preflight_status}" -eq 0 ] || return "${preflight_status}"
  fi
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    run_backend node -e 'const fs=require("node:fs"),expected=process.env.SYSTEM_RECOVERY_POSTGRES_IMAGE_ID;const actual=JSON.parse(fs.readFileSync("/opt/recovery-postgres-root/identity.json","utf8"));if(!/^sha256:[a-f0-9]{64}$/.test(expected||"")||actual.imageId!==expected)process.exit(1)'
  fi
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    DEPLOYMENT_STORAGE_STAGE=native-backup sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}" || return 1
  else
    sh "${OPERATIONS_ROOT}/deploy/scripts/storage-preflight.sh" "${ENV_FILE}" "${REPO_ROOT}" "${OPERATIONS_ROOT}" 0 0 "${COMPOSE_FILE}" || return 1
  fi
  python3 "${OPERATIONS_ROOT}/deploy/scripts/legacy-backend-signal.py" --preflight \
    "${REPO_ROOT}/${COMPOSE_FILE}" "${ENV_FILE}" "${DEPLOYMENT_PREVIOUS_BACKEND_IMAGE}" \
    "${REPO_ROOT}/.deploy-state/legacy-backend-drain-${DEPLOYMENT_ID}.json"

  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    if [ "$NATIVE_CHECKPOINT_PREFLIGHT" -eq 1 ]; then
      verify_system_recovery_reopened_configuration
      cleanup_locks
      trap - EXIT INT TERM HUP
      echo NATIVE_CHECKPOINT_PREFLIGHT_OK
      return 0
    fi
    # The child owns one private psql channel. It must not inherit owner input.
    python3 -EsB "$SCRIPT_DIR/native_private_session.py" hold-backup "$DEPLOYMENT_ID" "$$" </dev/null 7<&- 8<&- &
    ADVISORY_PID=$!
    export SABALAN_BACKUP_ADVISORY_PID="$ADVISORY_PID"
    attempt=0
    while [ ! -f "$REPO_ROOT/.deploy-state/backup-advisory-$DEPLOYMENT_ID.json" ]; do
      attempt=$((attempt + 1))
      [ "$attempt" -le 30 ] && kill -0 "$ADVISORY_PID" || return 1
      sleep 1
    done
    assert_system_recovery_advisory || return 1
  else
    try_acquire_advisory
  fi
  # The independent intent keeps ordinary release restart logic from
  # reinterpreting an interrupted backup as a release it can recreate.
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    node "${SYSTEM_RECOVERY_BACKUP_HOST}" hold-checkpoint "${SYSTEM_RECOVERY_BACKUP_INTENT}" "${DEPLOYMENT_ID}"
  else
    node "${SYSTEM_RECOVERY_BACKUP_HOST}" hold "${SYSTEM_RECOVERY_BACKUP_INTENT}" "${DEPLOYMENT_ID}" "${SYSTEM_RECOVERY_OPERATION_ID}"
  fi
  control prepare
  control acquire
  DB_LEASE_ACQUIRED=1
  DEPLOYMENT_LEASE_TOKEN="$(session_value leaseToken)"
  export DEPLOYMENT_LEASE_TOKEN

  phase MAINTENANCE_REQUESTED
  backup_pause_started="$(node -e 'process.stdout.write(process.hrtime.bigint().toString())')"
  MAINTENANCE_ACTIVE=1
  control maintenance-on
  verify_public_maintenance
  phase TRAFFIC_BLOCKED
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    SYSTEM_RECOVERY_RUNTIME_BEFORE="$(compose exec -T backend node dist/scripts/system-recovery-runtime-proof.js)"
    export SYSTEM_RECOVERY_RUNTIME_BEFORE
  fi
  drain_current_services
  phase SERVICES_DRAINED
  verify_public_maintenance
  assert_original_legacy_still_stopped
  assert_system_recovery_advisory
  capture_only_services | node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" "${backup_capture_mode}verify" "${backup_snapshot}" "${ENV_FILE}"

  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    # Application recovery uses the same independently read-back safety point
    # as release mutation. The uploaded archive never replaces this checkpoint.
    system_recovery_checkpoint
    phase MUTATION_STARTED
    MUTATION_STARTED=1
    restore_mutation_started="$(node -e 'process.stdout.write(process.hrtime.bigint().toString())')"
    SYSTEM_RECOVERY_MUTATION_STARTED_NS="${restore_mutation_started}"
    export SYSTEM_RECOVERY_MUTATION_STARTED_NS
    SYSTEM_RECOVERY_OWNER_CONTAINER="sabalanerp-recovery-owner-${DEPLOYMENT_ID}"
    export SYSTEM_RECOVERY_OWNER_CONTAINER
  fi

  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    # Only the coordinated deployment checkpoint runs under the host lease.
    # An application archive has separate authorization and cannot replace it.
    assert_system_recovery_advisory
    system_recovery_checkpoint
    assert_system_recovery_advisory
    verify_public_maintenance
  else
    system_recovery_owner_command &
    backup_owner_pid=$!
    exec 8<&-
    backup_heartbeat_good=1
    backup_heartbeat_elapsed=0
    while kill -0 "${backup_owner_pid}" 2>/dev/null; do
      sleep 5
      if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ] \
        && ! node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" within-budget "${restore_mutation_started}"; then
        # Fence the old MUTATION_STARTED boundary before requesting termination.
        # No rollback begins until Compose is reaped and native closure is proven.
        phase ROLLBACK_STARTED || backup_heartbeat_good=0
        node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" stop-owner \
          "${SYSTEM_RECOVERY_OWNER_CONTAINER}" "${DEPLOYMENT_TARGET_BACKEND_IMAGE}" \
          "${DEPLOYMENT_ID}" "${SYSTEM_RECOVERY_OPERATION_ID}" || backup_heartbeat_good=0
        break
      fi
      backup_heartbeat_elapsed=$((backup_heartbeat_elapsed + 5))
      if [ "${backup_heartbeat_elapsed}" -ge 15 ]; then
        if ! assert_system_recovery_advisory || ! verify_public_maintenance || ! control heartbeat; then
          backup_heartbeat_good=0
        fi
        backup_heartbeat_elapsed=0
      fi
    done
    owner_status=0
    wait "${backup_owner_pid}" || owner_status=$?
    backup_owner_pid=""
    [ "${owner_status}" -eq 0 ] || return "${owner_status}"
    if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
      node "${OPERATIONS_ROOT}/deploy/scripts/system-recovery-owner-host.mjs" within-budget "${restore_mutation_started}" || return 1
      [ "${DEPLOYMENT_PHASE:-}" != ROLLBACK_STARTED ] || return 1
    fi
    [ "${backup_heartbeat_good}" -eq 1 ]
  fi
  assert_system_recovery_advisory
  control heartbeat
  assert_original_legacy_still_stopped
  assert_native_runtime_closed

  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    phase MIGRATIONS_APPLIED
    phase RELEASE_STARTED
  fi

  # The restart helper guards the original FD9, lease, configuration bytes,
  # and exact container IDs before starting the original service set.
  reopen_budget_started="${backup_pause_started}"
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    # The normal release mutation budget starts after checkpoint verification.
    # Keep the full maintenance start above for its separate pause measurement.
    reopen_budget_started="${restore_mutation_started}"
  fi
  set --
  original_start_command=start-original
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    original_start_command=native-start-original
    set -- "$ADVISORY_PID"
  fi
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then original_start_command=start-restored; fi
  run_system_recovery_postowner node "${OPERATIONS_ROOT}/deploy/scripts/capture-only-release.mjs" "${original_start_command}" \
    "${backup_snapshot}" "${ENV_FILE}" "${REPO_ROOT}/${COMPOSE_FILE}" 300 "${reopen_budget_started}" "${SESSION_HOST_PATH}" "$@"
  run_system_recovery_postowner verify_system_recovery_reopened_configuration
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    capture_system_recovery_runtime_after
    SYSTEM_RECOVERY_GATES_CONTAINER="sabalanerp-recovery-gates-${DEPLOYMENT_ID}"
    export SYSTEM_RECOVERY_GATES_CONTAINER
    DEPLOYMENT_GATE_MODE=APPLICATION_RECOVERY run_system_recovery_postowner run_backend node dist/scripts/deployment-gates.js
  else
    DEPLOYMENT_GATE_MODE=PREVIOUS_UNCHANGED run_original_owned_with_heartbeat run_backend node dist/scripts/deployment-gates.js
  fi
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then phase GATES_PASSED; fi
  run_system_recovery_postowner verify_public_maintenance
  run_system_recovery_postowner assert_system_recovery_advisory
  run_system_recovery_postowner control heartbeat
  node -e 'if(process.hrtime.bigint()-BigInt(process.argv[1])>=900000000000n)process.exit(1)' "${reopen_budget_started}"
  PUBLIC_TRAFFIC_OPEN=1
  control maintenance-off
  if [ "${SYSTEM_RECOVERY_OWNER_ACTION:-BACKUP}" = RESTORE ]; then
    phase TRAFFIC_OPENED
    DEPLOYMENT_PHASE=COMPLETED DEPLOYMENT_RESULT=COMPLETED control finish
  else
    DEPLOYMENT_PHASE=ABORTED DEPLOYMENT_RESULT=ABORTED control finish
  fi
  MAINTENANCE_ACTIVE=0
  if [ "$NATIVE_CONTROL" -eq 1 ]; then
    node "${SYSTEM_RECOVERY_BACKUP_HOST}" clear-checkpoint "${SYSTEM_RECOVERY_BACKUP_INTENT}" "${DEPLOYMENT_ID}"
  else
    node "${SYSTEM_RECOVERY_BACKUP_HOST}" clear "${SYSTEM_RECOVERY_BACKUP_INTENT}" "${DEPLOYMENT_ID}" "${SYSTEM_RECOVERY_OPERATION_ID}"
  fi
  cleanup_locks
  trap - EXIT INT TERM HUP
  echo 'System Recovery backup completed. The verified original release reopened.'
}
