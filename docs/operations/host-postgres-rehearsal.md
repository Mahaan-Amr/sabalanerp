# PostgreSQL 15 cold-copy rehearsal

This is offline tooling for an authorized isolated Linux rehearsal host. It cannot stop or switch production, issue backup evidence, prove application recovery or admit a release. Keep the existing deployment and database authorities unchanged. Follow [ADR-0039](../adr/0039-require-verified-zero-data-loss-deployments.md), [the protected contract](zero-data-loss-deployment.md) and [the operator procedure](protected-maintenance-next-update.md). Before any build or heavy transfer verify reference-aware capacity on both hosts including working copies, WAL growth and safety reserves. Require independent verified recovery and retain the two newest complete healthy verified points. Never use a running data directory or a Docker volume as rehearsal input.

## Inventory

The reviewed source is PostgreSQL 15.16 on Alpine amd64, musl libc with en_US.utf8, no recorded collation version and checksums disabled. Ubuntu glibc can sort differently even with the same locale name. Keep the same Alpine userspace inside a read-only systemd RootImage. The only supported extensions are plpgsql 1.0 in pg_catalog and btree_gist 1.7 and pgcrypto 1.3 in public. Any change of runtime, database set, collation, extension set or replication topology needs fresh review.

The authorized checkpoint operator captures the private inventory at the same quiescent boundary as a clean shutdown copy. Use the existing protected database superuser session to the application database. The SQL uses read-only catalog access. Keep the result private because it includes fingerprints over role verifiers. Example in that established session environment

```sh
umask 077
psql -X -w -qAt -v ON_ERROR_STOP=1 < deploy/scripts/host_postgres.sql > source.json
python3 deploy/scripts/host_postgres.py preflight source.json
```

This checks catalog shape only. Preserve the authenticated original inventory and the archive digest separately. The rehearsal compares the database system identifier, database metadata, role catalog and memberships, role settings, extension names/versions/schemas, namespace and relation owners and grants, and default ACLs. The copy preserves physical identities. These checks do not prove row-level equality, credential usability, every object privilege or index integrity. Require separate business readback, integrity checks and complete application recovery evidence.

## Offline image build

Use a dedicated Ubuntu Noble amd64 host with trusted systemd, Python 3.12, umoci and squashfs-tools. Use a root-owned 0700 directory under trusted ancestors such as /srv/pg-check, with no concurrent writers or foreign mounts. Authenticate the original image index sha256:5fe8ca7fc662071188c30271cb870d1ce9a6ec4578c934b064697ae77a9241e1 independently. Supply its single linux/amd64 OCI layout in oci with tag pinned. The builder checks the exact platform manifest and config embedded in the script and every ordered layer including expanded digests. It uses umoci to apply whiteouts and metadata without executing image code. It sets mode 0755 on the unpacked filesystem root alone and requires root ownership for traversal by the service account. It checks this mode and compares a full unsquashfs readback including contents, link targets, hardlink groups, modes, IDs and xattrs. Timestamps are excluded. It requires a fresh destination.

```sh
python3 deploy/scripts/host_postgres_image.py /srv/pg-check/oci /srv/pg-check/runtime.raw
```

Record the printed SHA-256 through the independent operator channel. Neither this digest nor an OCI tag alone authenticates provenance.

## Rehearsal

Provision a dedicated local locked user and private group both named `sabalan-pg-drill` with /usr/sbin/nologin, no supplementary groups, a locked shadow entry and no other users sharing either ID. The runner resolves both IDs on the host. Temporary read-only passwd and group mounts map them to postgres inside the guest, leaving the image unchanged. This OS account has no role in database authentication.

Use root-owned 0600 files source.json, runtime.raw and cold.tar together. The tar is an authenticated uncompressed archive rooted directly at the stopped PGDATA, without symlinks, external tablespaces or recovery signals. Keep the original encrypted recovery point separate. The following digest arguments are lowercase hex from trusted records. Only use the reviewed Alpine image. A physical archive can contain executable configuration, so restrict this to trusted inputs on an isolated machine without access to production credentials, data or services.

```sh
python3 deploy/scripts/host_postgres.py rehearse /srv/pg-check/source.json "$RUNTIME_SHA256" "$COLD_ARCHIVE_SHA256"
```

The runner extracts to a new private directory, binds only that copy as writable PGDATA and runs as the verified drill account under systemd with private temporary storage, private networking, Unix sockets only and a five-minute service deadline. Temporary local trust is confined to the private socket. It requires a clean control state and exact cluster ID before startup and after fast shutdown. A failed gate means stop and investigate. Only a matching inventory, successful unit exit, independently confirmed inactive systemd state and absent postmaster.pid permit automatic cleanup of the working directory. On interruption or failure retain the private pg-check-* directory for operator review. Its basename plus .service identifies the transient unit. Assume the unit could still be running until independently verified. Never promote this copy. No action here covers host service installation, archive capture, lease handling, live client routing, rollback, backup integration or public writes.

## Synthetic physical handoff

The isolated QA host can use the same authenticated inputs and drill account for a second exercise. Reserve space for two working clusters plus streamed WAL. Only use the synthetic qa_host_drill archive with system identifier 7719825179660621017, database OID 16384 and the single public.rehearsal row `1|سبلان`. Keep the original archive intact.

```sh
python3 deploy/scripts/host_postgres.py handoff /srv/pg-check/source.json "$RUNTIME_SHA256" "$COLD_ARCHIVE_SHA256"
```

Inside the same private unit, the cold copy listens on the private /tmp/check socket at port 55431. Local replication trust exists only inside this namespace. A postgres database session holds advisory key 741936425 while pg_basebackup streams WAL and writes a plain copy with a SHA-256 manifest into a fresh host directory mounted at /mnt. pg_verifybackup checks the files and required WAL before startup. The second postmaster uses /tmp/second and port 55432. Both default to read-only transactions and disable TCP.

Each cluster needs its own postgres database lock holder. A separate observer checks the granted exclusive lock, PID and backend start time. The runner compares the synthetic row and inventory on both clusters, checks both holders again, shuts down the restored cluster and checks the original holder before stopping the cold copy. Cleanup requires both clean control states, matching inventories, neither postmaster.pid present and independent systemd inactivity. Preserve both directories on failure.

This demonstrates overlapping locks on independent clusters. It cannot transfer a session lock across clusters, fence live clients, establish a final production write boundary or authorize a switch.
