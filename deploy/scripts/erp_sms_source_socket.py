"""Live source reads and private handoff from the administrative SSH relay."""
import base64
import hashlib
import json
import os
import re
import socket
import stat
import struct
import threading
import time

from erp_release_operator import BASE, require
from erp_sms_admin_channel import _admin_session
from erp_sms_checkpoint import _same_json
from erp_sms_return import sms_installation_bytes
from native_advisory import InheritedHost


def _serve_source(*, lock, deadline, custody_source, installation, reference, stage, before=False, accept_grant=None,
                  terminal_checksum=None, terminal_ms=None, restored_oid=None):
    """Serve one local peer synchronously. CLOSE is transport EOF, never a receipt."""
    check_stage, notify = stage
    terminal = terminal_checksum is not None
    require(not terminal or (not before and re.fullmatch('[a-f0-9]{64}', terminal_checksum)))
    require((terminal_ms is not None) == terminal)
    if restored_oid is not None:
        require(terminal and re.fullmatch('[1-9][0-9]{0,9}', restored_oid) and int(restored_oid) <= 4294967295)
    if terminal:
        require(type(terminal_ms) is int and 0 < terminal_ms - time.time_ns() // 1_000_000 <= 900000)
    path = BASE / 'sms-source.sock'
    owner = os.getpid()
    created = None
    directory = node = None

    def guard():
        require(os.getpid() == owner and os.geteuid() == os.getegid() == 0
                and lock.fd == 9 and lock.check() == held)
        parent = os.fstat(directory)
        require(parent.st_uid == 0 and not parent.st_mode & 0o022
                and BASE.resolve(strict=True) == BASE and os.path.samestat(parent, BASE.lstat()))
        if created is not None:
            current = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
            require(os.path.samestat(created, current) and stat.S_ISSOCK(current.st_mode)
                    and current.st_uid == current.st_gid == 0 and current.st_nlink == 1
                    and stat.S_IMODE(current.st_mode) == 0o600)
        remaining = deadline - time.monotonic()
        if terminal:
            remaining = min(remaining, (terminal_ms * 1_000_000 - time.time_ns()) / 1e9)
        require(0 < remaining <= 900)
        return min(remaining, 1.0)

    def serve(peer):
        credentials = struct.Struct('3i')
        pid, uid, gid = credentials.unpack(peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, credentials.size))
        require(pid > 1 and uid == gid == 0)
        admin = _admin_session(pid)
        stored = None
        issued = False
        seen = set()
        pending = bytearray()
        while True:
            limit = 8192 if before and stored and not issued else 72
            while b'\n' not in pending:
                require(len(pending) < limit)
                peer.settimeout(guard())
                try:
                    chunk = peer.recv(limit - len(pending))
                except socket.timeout:
                    continue
                require(chunk)
                pending.extend(chunk)
            check_stage()
            line, _, pending = pending.partition(b'\n')
            guard()
            if line == b'CLOSE':
                require(seen and not pending)
                # Retain the socket inode and FD9 until the reader has
                # checked this EOF under its original peer credentials.
                peer.shutdown(socket.SHUT_WR)
                while True:
                    peer.settimeout(guard())
                    try:
                        require(peer.recv(1) == b'')
                        break
                    except socket.timeout:
                        continue
                guard()
                return stored
            admin()
            if before and stored and line.startswith(b'ISSUE '):
                require(not issued and not pending and callable(accept_grant))
                issued = True
                match = re.fullmatch(rb'ISSUE ([a-f0-9]{64}) ([A-Za-z0-9+/]+={0,2})', line)
                require(match)
                digest = match[1].decode('ascii')
                raw = base64.b64decode(match[2], validate=True)
                require(base64.b64encode(raw) == match[2] and hashlib.sha256(raw).hexdigest() == digest)
                guard()
                accept_grant(raw, digest, stored, admin)
                admin()
                peer.settimeout(guard())
                peer.sendall(b'BOUND\n')
                try:
                    import syslog
                    remaining = int((deadline - time.monotonic()) * 1000)
                    syslog.syslog(syslog.LOG_INFO, f'ERP_SMS_GRANT bound_sent remaining_ms={remaining}')
                except Exception:
                    pass  # Local evidence only. This does not prove peer receipt.
                continue
            require(stored is None)
            if before and line.startswith(b'DRAIN '):
                require(seen and not pending)
                _, _, (drain, _, _) = custody_source()
                admin()
                stored = hashlib.sha256(drain).hexdigest()
                require(line == b'DRAIN ' + stored.encode('ascii'))
                peer.settimeout(guard())
                peer.sendall(b'BOUND\n')
                continue
            if line.startswith(b'STORED '):
                require(not before)
                digest = expected
                require(seen and not pending and line == b'STORED ' + digest.encode('ascii'))
                # Only the still-connected administrative session may report
                # the completed independent SSH result before closing stdin.
                _, _, fresh = custody_source()
                admin()
                require(_same_json(fresh, original))
                stored = digest
                peer.settimeout(guard())
                peer.sendall(b'BOUND\n')
                continue
            match = re.fullmatch(rb'READ ([0-9a-f]{64})', line)
            require(match is not None)
            nonce = match[1].decode('ascii')
            require(nonce not in seen)
            seen.add(nonce)
            identity, checkpoint, evidence = custody_source()
            guard()
            message = dict(nonce=nonce, identity=identity, checkpoint=checkpoint)
            if before:
                drain, hold, lease = evidence
                require(type(drain) is bytes and 0 < len(drain) <= 65536
                        and type(hold) is bytes and 0 < len(hold) <= 16384)
                message.update(lease=lease, drain=base64.b64encode(drain).decode('ascii'),
                               hold=base64.b64encode(hold).decode('ascii'))
                del drain, hold
            else:
                require(_same_json(evidence, original) and _same_json(reference, original)
                        and checkpoint['deploymentId'] == evidence['deploymentId']
                        and checkpoint['targetCommit'] == evidence['targetCommit']
                        and sms_installation_bytes(identity, evidence) == installation)
                message.update(catalog=evidence, reference=original, installation=encoded)
                if terminal:
                    require(checkpoint['checksum'] == terminal_checksum)
                    if restored_oid is None:
                        message['completed'] = expected
                    else:
                        require(identity['databaseOid'] != restored_oid)
                        message['restoredOid'] = restored_oid
            raw = (json.dumps(message, sort_keys=True, ensure_ascii=True, allow_nan=False,
                              separators=(',', ':')) + '\n').encode('ascii')
            require(len(raw) <= 96 * 1024**2)
            with memoryview(raw) as data:
                offset = 0
                while offset < len(data):
                    peer.settimeout(guard())
                    try:
                        count = peer.send(data[offset:offset + 262144])
                    except socket.timeout:
                        continue
                    require(count > 0)
                    offset += count
            del raw, message, identity, checkpoint, evidence
            guard()

    try:
        try:
            require(threading.current_thread() is threading.main_thread()
                    and type(lock) is InheritedHost and lock.fd == 9
                    and type(deadline) in (float, int) and callable(custody_source)
                    and type(before) is bool)
            if before:
                require(installation is None and reference is None and callable(accept_grant))
            else:
                require(accept_grant is None and type(installation) is bytes and 0 < len(installation) <= 16384 and type(reference) is dict)
                original = reference.copy()
                encoded = base64.b64encode(installation).decode('ascii')
                expected = hashlib.sha256(installation).hexdigest()
                if terminal and restored_oid is None:
                    row = json.loads(installation)
                    latest = dict(database=row['database'], databaseOid=row['databaseOid'],
                        systemIdentifier=row['systemIdentifier'], latest_deployment_id=original['deploymentId'],
                        latest_target_commit=original['targetCommit'], checkpoint_sha256=terminal_checksum,
                        installation_sha256=expected)
                    expected = hashlib.sha256((json.dumps(latest, sort_keys=True,
                        separators=(',', ':')) + '\n').encode('ascii')).hexdigest()
            held = lock.check()
            directory = os.open(BASE, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY | os.O_CLOEXEC)
            guard()
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                # Bind exclusively. Never unlink an existing name, even on EADDRINUSE.
                mask = os.umask(0o177)
                try:
                    listener.bind(os.fspath(path))
                finally:
                    os.umask(mask)
                node = os.open(path.name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
                info = os.fstat(node)
                require(stat.S_ISSOCK(info.st_mode) and info.st_uid == info.st_gid == 0
                        and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)
                created = info
                guard()
                listener.listen(1)
                guard()
                if restored_oid is not None:
                    notify(f'RESTORED {terminal_ms} {restored_oid}\n'.encode('ascii'))
                elif terminal:
                    notify(b'TERMINAL ' + str(terminal_ms).encode('ascii') + b'\n')
                else:
                    notify(b'BEFORE\n' if before else b'AFTER\n')
                while True:
                    check_stage()
                    listener.settimeout(guard())
                    try:
                        peer, _ = listener.accept()
                        break
                    except socket.timeout:
                        continue
                with peer:
                    listener.close()
                    result = serve(peer)
                    guard()
                    return result
        finally:
            try:
                if created is not None and os.getpid() == owner:
                    named = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
                    require(os.path.samestat(created, named))
                    os.unlink(path.name, dir_fd=directory)
            finally:
                try:
                    if node is not None:
                        os.close(node)
                finally:
                    if directory is not None:
                        os.close(directory)
    except Exception:
        raise RuntimeError('ERP_SMS_SOURCE_SOCKET_HOLD') from None
