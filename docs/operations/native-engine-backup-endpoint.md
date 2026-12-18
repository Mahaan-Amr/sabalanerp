# Native Engine backup endpoint

This is an uninstalled verification interface. Provisioning requires separate approval on the independent backup host. Follow [protected maintenance](protected-maintenance-next-update.md) and [the recovery contract](zero-data-loss-deployment.md), including both storage preflights before heavy work. Preserve every existing account, forced command, checkpoint, independent key, hold and rollback dependency. This interface cannot restore data, grant release admission or prune storage.

## Account separation

Use two new locked-password, non-root system users with separate primary groups, no supplementary groups, root-managed homes and separate dedicated Ed25519 keys. Restrict each key to the approved source with `restrict,from="..."` in its own root-owned authorized keys file. Reject reuse with each other, existing backup keys or host keys. Pin the backup host's independently authenticated Ed25519 key in production Engine custody. No user-controlled environment, startup files, alternate keys, certificate principals or alternate SSH listeners may grant another access path. Use a fixed /bin/sh login shell for the forced verifier. The transfer account needs only internal SFTP.

Example SSH policy for review with the target OpenSSH version

```text
Match User sabalan-engine-transfer,sabalan-engine-verifier
    AuthorizedKeysFile /etc/ssh/authorized_keys/%u
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    DisableForwarding yes
    PermitTTY no
    PermitUserRC no
    PermitTunnel no
    MaxSessions 1
Match User sabalan-engine-transfer
    ChrootDirectory /srv/sabalan-engine
    ForceCommand internal-sftp -d /engine-recovery -u 077 -p realpath,stat,lstat,fstat,statvfs,limits,open,close,read,write,mkdir,fsync,opendir,readdir
Match User sabalan-engine-verifier
    ForceCommand /usr/local/bin/sabalan-engine-verify-client
Match all
```

The chroot and ancestors must be root-owned and unwritable by others. Its only child is `engine-recovery`, owned by the transfer account with mode 0700, on the same local filesystem as `/srv/sabalanerp-recovery/checkpoints`. No symlinks, nested mounts, alternate bind views or ACL grants. Keep the existing checkpoints directory owned by sabalan-backup at 0700. The independent backup storage lock must already exist as a single root-owned regular file at `/run/lock/sabalan-backup-storage.lock` with no group or other writes. Preserve the existing lock inode.

SFTP needs capacity queries, fresh directories, ciphertext upload with fsync and ciphertext readback. The pair is under `/engine-recovery/<operation>/` and bulk under `/engine-recovery/<operation>-bulk/`. SFTP open permits overwrites. Isolate each operation by retiring the previous transfer key and protecting earlier directories from the new writer under the storage lock. Preserve their contents and recovery locators. Reject occupied names and conflicting suffixes before enrollment. Disable writer access after the last required retrieval and verification. Keep failed partial uploads for controlled disposition.

## Verification owner

Install only reviewed, digest-verified files from the same frozen revision. Place `deploy/scripts/engine-backup-client.sh` at `/usr/local/bin/sabalan-engine-verify-client` and `engine-backup-root.sh` at `/usr/local/sbin/sabalan-engine-verify`. Place `native_engine_backup.py` and its Python import dependencies under `/opt/sabalan-engine/deploy/scripts`. Use root-owned, non-writable-by-others paths throughout, root-only access to the Python bundle and trusted system Python with cryptography. Verify support for isolated Python, procfs, util-linux setpriv with DAC read/search, coreutils timeout and Linux flock. The owner clears its environment, disables core files, caps wall time at one hour and limits capabilities to read/search across private directories.

Give the verifier only the following sudoers entries, with env_reset and no SETENV, other sudo grants or shell access. Give the transfer user no sudo privileges.

```text
sabalan-engine-verifier ALL=(root) NOPASSWD: /usr/local/sbin/sabalan-engine-verify verify-engine-v1, /usr/local/sbin/sabalan-engine-verify verify-engine-bulk-v1
```

Generate a dedicated RSA key of at least 2048 bits on the backup host. Store the unencrypted private PKCS8 PEM at `/etc/sabalan-engine/engine-private.pem`. Protect it and `/etc/sabalan-engine/verification.json` as root-only single-link regular files mode 0400 in a root-owned 0700 directory. Keep the private key off production and out of the chroot, logs and deployment bundle. Transfer only the canonical public SPKI PEM through an authenticated channel. Retain protected key custody for each recovery dependency.

Under the storage lock, enroll exactly one operation from authenticated operator evidence. The JSON object has six string fields.

| Field | Independent source |
| --- | --- |
| operation | Approved fresh checkpoint deployment ID |
| release | Approved fresh checkpoint release ID |
| pin | Lowercase SHA-256 of DER public SPKI matching production custody |
| previous | Newest retained healthy prior V2 checkpoint ID from the backup retention owner |
| previousRelease | That point's verified release directory name |
| previousMetadata | Lowercase SHA-256 of that exact independently verified post-drill transport sidecar |

Never enroll from SFTP data or the verification request. Confirm the previous point against the retained pair and its complete drill evidence. The production coverage gate independently binds the fresh point, both retained points and the after-checkpoint retention report. Any disagreement, unsupported format or missing point blocks the operation. Keep the enrollment stable through repeat verification.

## Validation before use

Check configuration syntax with sshd and visudo, then inspect effective per-user SSH and sudo policy, including all existing backup users. On an authorized isolated fixture confirm transfer df, mkdir, put -f and get, and denial of escapes, links, removal, shell, forwarding, PTY and access to checkpoints or secrets. Confirm the verifier denies SFTP, unknown commands and additional arguments. Check valid pair and bulk challenges twice with different nonces, then verify nonzero exit and empty stdout for contention, oversized input, key mismatch, missing or changed ciphertext, sidecar drift and a stalled request. The only success output is a bounded digest and proof. Recheck original backup owner capabilities and retained points. Stop on any discrepancy.

The synthetic Linux suite `test_native_engine_backup.py` exercises the verification logic and SSH rejection behavior with temporary files. Actual authentication, host installation, capability policy and network timeouts still need separately authorized validation.
