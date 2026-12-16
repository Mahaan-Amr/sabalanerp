"""Host-side Engine outage protocol. No production mutation entry point."""
import json
import os
import re
import time


class Blocked(RuntimeError):
    pass


def require(condition):
    if not condition:
        raise Blocked("Engine recovery review required")


class Journal:
    """One persistent stop marker per deployment root, under deployment.lock."""
    def __init__(self, root, operation):
        require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", operation))
        self.complete = False
        self.root = root
        self.operation = operation
        self.path = root / "engine.active"
        self.archive = root / f"engine-{operation}.jsonl"

    def sync_directory(self):
        if os.name == "posix":
            fd = os.open(self.root, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    def __enter__(self):
        require(not self.archive.exists())
        try:
            self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_APPEND, 0o600)
        except FileExistsError as exc:
            raise Blocked("Outstanding Engine journal") from exc
        try:
            self.record("BEGIN")
            self.sync_directory()
        except BaseException:
            os.close(self.fd)
            raise
        return self

    def record(self, phase, **details):
        data = (json.dumps(dict(operation=self.operation, phase=phase, ns=time.time_ns(), **details)) + "\n").encode()
        require(os.write(self.fd, data) == len(data))
        os.fsync(self.fd)

    def __exit__(self, *exc):
        os.close(self.fd)
        if exc[0] or not self.complete:
            return
        os.link(self.path, self.archive)
        self.sync_directory()
        self.path.unlink()
        self.sync_directory()


def identity(value, length):
    require(isinstance(value, tuple) and len(value) == length and all(value))
    return value


def replace_engine(journal, site):
    """Trusted adapters perform each named gate and return its verified private receipt digest.

    The site must supervise the lease and both independent fences continuously, including
    during blocking calls. No receipt files or hook commands are accepted from users.
    """
    return _replace_engine(journal, site, None)


def _replace_engine(journal, site, activate):
    with Supervisor(site.ownership) as supervisor:
        result = _fenced_operation(journal, site, supervisor, activate)
    # Reopening ends the protected lease. Never attempt reverse after this point.
    try:
        _receipt(journal, site, "both-public-origins-terminal-zero-leases")
        journal.record(result)
        journal.complete = True
        return result
    except BaseException:
        journal.record("CONTROLLED_RECOVERY")
        raise


def _receipt(journal, site, gate):
    digest = site.evidence(journal.operation, gate)
    require(isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest))
    journal.record(gate, sha256=digest)


def _fenced_operation(journal, site, supervisor, activate):
    guard = supervisor.check

    def verify(*gates):
        for gate in gates:
            guard()
            _receipt(journal, site, gate)
            guard()

    try:
        verify("owner-outage-and-vendor-coverage", "both-storage-hosts", "signed-package-chain",
               "29.2.1-runtime-and-immutable-release", "no-foreign-workloads",
               "native-serving-and-recovery", "pg-and-control-plane-independent",
               "reverse-compatibility")
        if activate is None:
            verify("independent-fence")
        else:
            verify("observer-readiness")
            activate(journal, supervisor)
        fence = identity(site.verify_fence(), 2)
        require(fence[0] != fence[1])
        supervisor.fence = (site.verify_fence, fence)
        if activate is not None:
            verify("independent-fence")
        verify("inhibit-workers-and-auto-restarts", "drain-writers", "assert-native-closed",
               "fresh-encrypted-checkpoint", "local-decrypt-and-readiness",
               "independent-full-readback-manifest-archive-sidecars", "mask-units-and-package-hooks",
               "stop-engine-and-socket", "cold-state-independent-recovery",
               "both-storage-hosts", "reverify-six-and-roundtrip")
        journal.record("FORWARD_INTENT")
        guard()
        deadline = time.monotonic() + 900
        try:
            site.install("29.10.2")
        except Exception:
            healthy = False
        else:
            guard()
            try:
                healthy = site.unchanged_release("29.10.2") is True
            except Exception:
                healthy = False
        guard()
        if healthy and time.monotonic() < deadline:
            result = "UPGRADED"
        else:
            journal.record("TARGET_FAILED")
            verify("drain-writers", "assert-native-closed", "mask-units-and-package-hooks",
                   "stop-engine-and-socket", "checkpoint-still-valid-and-no-later-writes",
                   "verify-cold-state-and-original-release", "both-storage-hosts",
                   "reverify-six-and-installed-target-reverse")
            journal.record("REVERSE_INTENT")
            guard()
            site.install("29.2.1")
            verify("restore-compatible-cold-state-and-configuration")
            require(site.unchanged_release("29.2.1") is True)
            guard()
            result = "ROLLED_BACK"
        journal.record("REOPEN_INTENT", outcome=result)
        guard()
        limit = deadline if result == "UPGRADED" else None
        # The site prepares while watched. Its final, bounded compare-and-transfer
        # must itself atomically enforce the pins and monotonic deadline, ending
        # the lease and both fences together or leaving all three intact.
        def transfer(commit):
            with supervisor.lock:
                supervisor.check()
                require(limit is None or time.monotonic() < limit)
                started = time.monotonic()
                digest = commit()
                require(time.monotonic() - started < 10)
                require(limit is None or time.monotonic() < limit)
                require(isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest))
                supervisor.transferred = True
                supervisor.stop.set()
                journal.record("reopen", outcome=result, sha256=digest)

        site.reopen(operation=journal.operation, outcome=result,
                    version="29.10.2" if limit else "29.2.1",
                    owner=supervisor.owner, fence=fence, deadline=limit, transfer=transfer)
        require(supervisor.transferred)
        return result
    except BaseException:
        journal.record("CONTROLLED_RECOVERY")
        raise


class DatabaseOwner:
    """One direct psycopg connection, closed by caller. Never pool or reacquire."""
    def __init__(self, connection, database, cluster):
        require(connection.autocommit and database and cluster)
        self.connection = connection
        self.session = self._query("pg_try_advisory_lock(741936425::bigint)")
        require(self.session[2:4] == (database, cluster))

    def _query(self, lock):
        row = self.connection.execute(f"""
            SELECT pg_backend_pid(), backend_start, current_database(),
                   (pg_control_system()).system_identifier::text, {lock}
              FROM pg_stat_activity WHERE pid = pg_backend_pid()
        """).fetchone()
        require(row and row[4] is True)
        return tuple(row[:4])

    def check(self):
        session = self._query("""
            EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory'
              AND pid = pg_backend_pid() AND granted AND mode = 'ExclusiveLock'
              AND classid = 0 AND objid = 741936425 AND objsubid = 1)
        """)
        require(session == self.session)
        return session

    def renew(self, operation, token, release, commit):
        """Heartbeat an already acquired protected lease. Never revive an expired row."""
        self.check()
        row = self.connection.execute("""
            UPDATE public.deployment_operations
               SET "heartbeatAt" = clock_timestamp() AT TIME ZONE 'UTC',
                   "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC',
                   "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + interval '60 seconds'
             WHERE id = %s AND "leaseToken" = %s AND "releaseId" = %s AND "targetCommit" = %s
               AND "activeKey" = 'production' AND "completedAt" IS NULL
               AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '20 seconds'
               AND pg_backend_pid() = %s
               AND EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory'
                  AND pid = pg_backend_pid() AND granted AND mode = 'ExclusiveLock'
                  AND classid = 0 AND objid = 741936425 AND objsubid = 1)
            RETURNING id
        """, (operation, token, release, commit, self.session[0])).fetchone()
        require(row == (operation,))
        return self.check()


def probe_https(host):
    from http.client import HTTPSConnection
    from secrets import token_hex
    client = HTTPSConnection(host, timeout=4)
    try:
        client.request("GET", "/?maintenance_probe=" + token_hex(16),
                       headers={"Cache-Control": "no-store, no-cache"})
        response = client.getresponse()
        return response.status, response.getheader("X-Sabalan-Fence")
    finally:
        client.close()


class EdgeFence:
    """Observe the prequalified external edge. A probe cannot establish durability."""
    def __init__(self, hosts, operation, probe=probe_https):
        self.hosts = identity(hosts, 2)
        require(all(re.fullmatch(r"[a-z0-9.-]+", h) and not h.endswith(".") for h in hosts))
        require(hosts[0] != hosts[1] and operation)
        self.operation = operation
        self.probe = probe

    def check(self):
        for host in self.hosts:
            require(self.probe(host) == (503, self.operation))
        return self.hosts


class HostOwner:
    """Hold the protected release's existing flock in the host process."""
    def __init__(self, repository):
        self.path = repository / ".deploy-state" / "deployment.lock"

    def __enter__(self):
        import fcntl
        import stat
        require(os.geteuid() == 0 and self.path.resolve(strict=True) == self.path)
        self.fd = os.open(self.path, os.O_RDWR | os.O_NOFOLLOW)
        try:
            info = os.fstat(self.fd)
            require(info.st_uid == 0 and stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.check()
        except BaseException:
            os.close(self.fd)
            raise
        return self

    def check(self):
        info = os.fstat(self.fd)
        require(os.path.samestat(info, self.path.lstat()))
        return info.st_dev, info.st_ino

    def __exit__(self, *exc):
        os.close(self.fd)


class Supervisor:
    """Poll the independent owner during long-running actions and latch the first gap."""
    def __init__(self, renew):
        import threading
        self.renew = renew
        self.lock = threading.RLock()
        self.transferred = False
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._watch)
        self.owner = None
        self.fence = None
        self.last = time.monotonic()

    def check(self):
        with self.lock:
            try:
                require(not self.stop.is_set())
                start = time.monotonic()
                current = identity(self.renew(), 3)
                require(self.owner is None or self.owner == current)
                self.owner = current
                if self.fence:
                    probe, expected = self.fence
                    require(probe() == expected)
                require(time.monotonic() - self.last < 35)
                self.last = start
            except BaseException:
                self.stop.set()
                raise

    def _watch(self):
        while not self.stop.wait(10):
            try:
                self.check()
            except Exception:
                return

    def __enter__(self):
        self.check()
        self.thread.start()
        return self

    def __exit__(self, *exc):
        with self.lock:
            lost = self.stop.is_set() and not self.transferred
            self.stop.set()
        self.thread.join()
        if not exc[0]:
            require(not lost)
