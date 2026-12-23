# Host PostgreSQL identity gate

Use only on an authorized isolated Linux host with synthetic data until the protected operator separately admits a transition. This service starts a writable cluster. Never start it against a live directory, a Docker volume, a rollback copy or a shared data set. Follow [the protected contract](zero-data-loss-deployment.md), [ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md) and [maintenance procedure](protected-maintenance-next-update.md). Verify capacity on both hosts before builds or heavy transfers. Preserve independent recovery and retention, operation ownership and closed ingress. Successful startup and identity readback grant no release, recovery, migration, retention or write authority.

## Inputs

Use the trusted Ubuntu Noble amd64 host, provenance, image build and clean stopped inventory checks from [cold-copy rehearsal](host-postgres-rehearsal.md). The accepted SquashFS is the specific [reviewed build](../../reports/qa/host-independence-20261216.md), including Alpine PostgreSQL 15.16 and musl. An independently rebuilt image needs separate review if its digest differs. Install the trusted Ubuntu PostgreSQL 16 client at /usr/lib/postgresql/16/bin/psql. Keep host directories free of symlinks, competing writers, foreign mounts and unexpected ACLs. Require authenticated operator records for the cluster system identifier, database name, database OID and operator role from the same inventory boundary. Capture the OID as decimal text from pg_database for current_database().

Provision the following under trusted ancestors.

- A dedicated locked local sabalan-postgres account with nologin shell, private primary group of the same name and no supplementary groups. Reserve the separate sabalan-pg-client group for the socket. Only the unit runs with this effective group. Grant access only to authorized clients.
- /var/lib/sabalan-postgres owned by root:root mode 0755, with a new private data directory beneath it containing the validated stopped working copy. Own the copy as sabalan-postgres:sabalan-postgres with mode 0700 on the directory. Do not initialize a new cluster over a copy. Inspect all executable configuration before starting.
- /etc/sabalan-postgres owned by root:root mode 0755 containing native_postgres.py from deploy/scripts mode 0644, runtime.raw and pin.json both mode 0600. All files here belong to root:root.
- Both sabalan-postgres*.service files from deploy/systemd installed unchanged in /etc/systemd/system as root:root mode 0644. The check unit validates inputs on startup outside the guest. The database unit starts the server directly as an unprivileged user with a private network, no TCP and a read-only image. The service uses /var/lib/postgresql/data inside the guest.

Example pin.json with synthetic identifiers

```json
{
  "auth": "scram",
  "database": "qa_host_drill",
  "databaseOid": "16384",
  "operator": "postgres",
  "systemIdentifier": "7382259864312345678",
  "imageSha256": "98c40bbcb9cceb65ebd9f6cb00e117f05e4ada0858ba3e78a8e98fdccb25ba4d"
}
```

For any shared socket use scram. Provision /etc/sabalan-postgres/pgpass as root:root 0600 from the existing credential authority with two exact libpq entries for the operator. Cover both the postgres maintenance database and the pinned database. For the example pin, use the following template. Substitute the actual operator, pinned database and libpq-escaped password before installation. Never use wildcards or print the completed file.

```text
/run/sabalan-postgres:5432:postgres:postgres:<password>
/run/sabalan-postgres:5432:qa_host_drill:postgres:<password>
```

Use SCRAM verifiers and preserve existing role ownership. The operator requires a privileged catalog session. Keep the passfile and PGDATA outside all application mounts. Share only /run/sabalan-postgres read-only with approved clients, using their own credentials. The pinned unit preserves the directory across explicit stop and start so existing client binds see the replacement socket. Only systemd creates the directory. Before reuse, the check unit requires a real directory owned by sabalan-postgres:sabalan-pg-client with mode 0750. Never precreate it through Compose. After a reboot, directory replacement or upgrade from an older unit, establish fresh client binds. After every start compare the directory device and inode inside each client with the host and verify a fresh authenticated SQL connection before admitting traffic.

For a **private synthetic rehearsal only**, auth may be peer. Keep the socket entirely off client mounts and the client group empty. Root in a container could otherwise impersonate host root. The root peer maps to the operator or the optional separately provisioned peerRole sabalan_host_admin. No role is created by this tool. Never change authentication policy under a running service.

## Isolated startup and verification

Run as root in the isolated environment. The configure action exclusively creates the config directory with guest user mappings and authentication rules. It refuses to overwrite an existing directory. Retain any partial result for review.

```sh
set -eu
python3 -IB /etc/sabalan-postgres/native_postgres.py configure
systemctl daemon-reload
python3 -IB /etc/sabalan-postgres/native_postgres.py preflight
systemctl start sabalan-postgres.service
python3 -IB /etc/sabalan-postgres/native_postgres.py wait-ready

# For SCRAM, test both entries before proceeding. Use the actual pin values.
operator=postgres
pinned_database=qa_host_drill
for db in postgres "$pinned_database"
do
  observed=$(env -i /usr/lib/postgresql/16/bin/psql -XwqAt -v ON_ERROR_STOP=1 \
    -h /run/sabalan-postgres -p 5432 -U "$operator" \
    -d "dbname=$db require_auth=scram-sha-256 passfile=/etc/sabalan-postgres/pgpass connect_timeout=5" \
    -c 'SELECT current_database(), current_user')
  test "$observed" = "$db|$operator"
done
```

Type=exec only confirms process launch. The separate wait-ready action allows up to 90 seconds for socket availability and SQL connectivity during recovery. It requires the complete identity query to succeed outside recovery. Identity drift or an uncertain result blocks admission. The verify and observe actions remain single attempts. Preflight and all three readbacks check both unit files against pinned SHA-256 digests and require loaded fragments without overrides or pending reloads. Preserve LF endings on installation. The gate checks the active service, PID, executable, read-only loop backing image, network namespace, data and configuration mounts, socket peer, version, system identifier, role, database and OID. The observe action accepts only the exact UTF-8 bytes of the reviewed same-release-host.py SQL constant on stdin without an additional newline. It returns identity and observation from a single read-only session with statement and process deadlines and a 1 MiB output limit. Keep results private.

On any failure keep ingress closed, stop admission and preserve evidence. For an isolated shutdown stop clients first, then stop sabalan-postgres.service, require a successful stop and independently confirm inactive/dead state, successful service result, no remaining postmaster or workers and clean cluster shutdown. Retain the working copy. Never chain stop and start into a restart. A failed stop, timeout, failed readiness, protected operation or uncertain ownership requires operator review with ingress closed. Do not force termination, remove locks, delete the socket directory or start another instance. A separately authorized subsequent start requires the same stopped inventory checks, preflight and wait-ready. No automatic promotion, restart, backup issuance or rollback is included.
