#!/bin/sh
set -u

backend_lock=/app/recovery-coordination/deployment-runtime-control.lock

shutdown_postgres() {
  trap '' TERM INT
  if [ -f "$backend_lock" ]; then
    # Docker Desktop stops containers concurrently. Keep PostgreSQL available
    # while the backend holds its control lock and proves database quietness.
    exec 9<"$backend_lock"
    echo 'PostgreSQL waiting for the local backend control lock.'
    if timeout 90 flock -x 9; then
      echo 'Local backend control lock released. Stopping PostgreSQL.'
    else
      echo 'Local backend control lock wait expired or failed. Stopping PostgreSQL.' >&2
    fi
  fi

  # Match the PostgreSQL image's normal fast, clean shutdown.
  kill -INT "$postgres_pid" 2>/dev/null || true
  wait "$postgres_pid"
  exit "$?"
}

docker-entrypoint.sh "$@" &
postgres_pid=$!
trap shutdown_postgres TERM INT
wait "$postgres_pid"
