# Adding a biometric workstation while the backend runs

## Status

This is an opt-in development implementation. It requires a backend that includes
the registry reader. Production commit `7178a06c8` only reads the process
environment. Copying a file to that host cannot enable the reader. The production
Compose files and release controller are unchanged.

## Reader and operator

Keep the existing nonempty `BIOMETRIC_WORKSTATIONS_JSON` as the authoritative
base. Existing workstation requests never need the directory. For an unknown ID,
the gateway loads `workstations.json` from `BIOMETRIC_WORKSTATION_REGISTRY_DIR`
when configured. A missing entry cannot receive commands. A broken registry
blocks additional identities while existing environment identities keep working.
The same lookup verifies results, including commands issued before an addition.

For isolated tests, use a dedicated absolute directory owned by the service UID
with mode 0700 on Linux. Give the reader a read-only mount of the entire
directory so that atomic file replacement is visible. The private operator
process uses the same UID, base configuration and writable directory. Never use
the uploads directory, a shared drive or a source checkout for this store.

The compiled operator accepts one decrypted installer JSON object via a private
stdin pipe. The CMS envelope must be opened by its intended recipient. Confirm
the workstation ID and transport key ID independently. Never put secrets in
arguments, console history, logs or chat. Example invocation in a test harness
which supplies stdin separately for each run:

```sh
node dist/scripts/registerBiometricWorkstation.js check ACCOUNTING-TEST
node dist/scripts/registerBiometricWorkstation.js add ACCOUNTING-TEST
```

Check validates without writing. Add repeats validation under an exclusive
directory lock and publishes a complete private file by rename. It cannot
replace a registered ID or reuse an existing key. This flow accepts the
installer's single active transport key. It does not rotate or revoke keys.
After interruption inspect the current record and lock before retrying.
An error after rename may mean the addition was already published.

## Production prerequisites

Keep activation disabled until an authorized protected release can install the
reader and provision the private mount. The snapshot contains credentials.
Include it in encrypted backup, independent readback and recovery alongside the
base configuration. Bind the operator to the active release, serialize with
maintenance and recovery, and retain an audit record of actor, time, identity
and outcome without key material. These host integrations are pending.
Keep existing deployment admission rules intact. Do not copy this tool into a
running production container or manually edit its environment.

Verify signed health from the intended workstation and an existing workstation,
then verify the authorized dispatch workflow before relying on the new station.
Local tests use synthetic credentials and mocked challenge persistence.
