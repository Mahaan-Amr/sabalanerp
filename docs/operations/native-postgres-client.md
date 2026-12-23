# Native PostgreSQL client qualification

The only controller action for this transport is
`sh deploy/scripts/deploy.sh --verify-native-postgres /absolute/path/to/private.env`
on an authorized, already provisioned Linux host. It checks the live systemd
unit and cluster through the pinned host client before and after rendering
Compose. It never starts services. The output always has
`releaseAdmitted=false` on success. A failure returns a nonzero exit without
printing the rendered credentials. Keep the environment file private and
trusted. Never log the rendered configuration.

The controller renders the production file, then the native PostgreSQL
overlay, then host ingress, with the deployment profile. The overlay removes
the database service, data volume declaration and database dependencies.
Both clients use the verified numeric group and a read-only bind of
`/run/sabalan-postgres`. The host must enforce SCRAM on **all** shared socket
connections. A container running as root could otherwise match a host peer
rule. Peer bootstrap is confined to isolated hosts without client mounts.
The overlay requires distinct URI-encoded credentials in
`BACKEND_DATABASE_PASSWORD` and `POSTGRES_PASSWORD`, with the pinned operator
in `POSTGRES_USER`. The serving role is `sabalan_application_runtime`.
The controller supplies `SABALAN_POSTGRES_SOCKET_GID` from the verified unit.

The guardian and application use the same explicit socket parameter,
database, port and namespace. Connection limits are 1–128 and pool timeouts
are 1–120 seconds, both defaulting to 10. A missing socket cannot trigger a
retry over TCP. The sole application Prisma client remains unchanged.

## Release boundary

This check cannot prove the application credentials work or certify a
working deployment. The legacy controller refuses a native host or explicit
transport selection. Never remove the native installation to force legacy
admission. Before any release, the controller still needs native equivalents
for immutable rollback identity, role pins, advisory ownership, session
retirement without IP attribution, capacity checks and the complete verified
checkpoint and recovery path under [ADR 0039](../adr/0039-require-verified-zero-data-loss-deployments.md).
Existing lease, maintenance, storage and independent readback gates still apply.
