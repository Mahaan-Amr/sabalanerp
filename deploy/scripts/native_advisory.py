"""Single-use native lock for a protected caller already holding deployment.lock."""
import os
from pathlib import Path
import re
import socket
import time
import subprocess

from docker_engine_controller import HostOwner
import native_postgres as pg


def require(condition):
    if not condition:
        raise RuntimeError("native advisory ownership unproven")


class InheritedHost:
    """Borrow the deployment shell's open file description without closing it."""
    fd = 9
    path = Path('/opt/sabalanerp/.deploy-state/deployment.lock')

    def __init__(self):
        from native_host_packages import _lock
        self._identity = _lock()
        self._parent_check = None

    def guard_parent(self, check):
        require(self._parent_check is None and callable(check))
        self._parent_check = check
        self.check()

    def check(self):
        from native_host_packages import _lock
        require(_lock() == self._identity)
        if self._parent_check is not None:
            self._parent_check()
        return self._identity


class NativeAdvisory:
    def __init__(self, host: HostOwner, operation: str):
        self._host = host
        self._operation = operation
        self._used = False
        self._active = False
        self._channel = self._child = None
        self._exchange = self._direction = None

    def _host_lock(self):
        if type(self._host) is InheritedHost:
            return self._host.check()
        require(isinstance(self._host, HostOwner))
        identity = self._host.check()
        info = Path(f"/proc/self/fdinfo/{self._host.fd}").read_text()
        require(re.search(rf"^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE {os.getpid()} \S+ 0 EOF$",
                          info, re.MULTILINE))
        return identity

    def __enter__(self):
        require(not self._used)
        self._used = True
        try:
            self._open()
            self._active = True
            self.check()
            return self
        except BaseException as error:
            self._close()
            if isinstance(error, Exception):
                raise RuntimeError("native advisory acquisition failed") from None
            raise

    def _open(self):
        self._lock = self._host_lock()
        require(re.fullmatch(r"[a-zA-Z0-9_-]{1,50}", self._operation))
        self._name = "sabalan-lock-" + self._operation
        self._pin, uid, gid = pg.preflight()
        pg.check_identity(self._pin, self._pin)
        require(self._pin["auth"] == "scram")
        self._account = uid, gid
        self._server = pg.process(uid, gid)
        command = [pg.PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", pg.SOCKET, "-p", "5432",
                   "-U", self._pin["operator"], "-d",
                   f"dbname=postgres require_auth=scram-sha-256 passfile={pg.BASE.as_posix()}/pgpass"]
        require(self._host_lock() == self._lock)
        self._channel, peer = socket.socketpair()
        with peer:
            self._child = subprocess.Popen(command, stdin=peer, stdout=peer,
                                           stderr=subprocess.DEVNULL, env=dict(pg.ENV, PGAPPNAME=self._name))
        self._session = self._query(acquire=True)

    @property
    def session(self):
        return self._session

    def binding(self, operation):
        """Return the verified host, session and application identity for this operation."""
        require(operation == self._operation and self._exchange is None)
        return self._lock, self.check(), self._pin.copy()

    def _query(self, *, acquire=False):
        proof = "pg_try_advisory_lock(741936425::bigint)" if acquire else """
            EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory'
              AND pid = pg_backend_pid() AND database = a.datid
              AND granted AND mode = 'ExclusiveLock'
              AND classid = 0 AND objid = 741936425 AND objsubid = 1)
        """
        pin = self._pin
        # Preserve the fixed OID for all ordinary lock owners. During the
        # original Maintenance exchange observe the complete name/OID pair in
        # the very same statement as the advisory proof.
        if self._exchange is None:
            marker = ""
            fixed = f"""AND EXISTS (SELECT FROM pg_database WHERE datname = '{pin["database"]}'
                           AND oid = {pin["databaseOid"]})"""
        else:
            require(self._active and not acquire)
            fixed = ""
            marker = ", " + self._exchange(self._direction)
        sql = f"""
            SELECT a.pid, extract(epoch FROM a.backend_start), current_database(),
                   (pg_control_system()).system_identifier::text, {proof}{marker}
              FROM pg_stat_activity a
             WHERE a.pid = pg_backend_pid() AND a.application_name = '{self._name}'
               AND current_database() = 'postgres' AND current_user = '{pin["operator"]}'
               AND (pg_control_system()).system_identifier::text = '{pin["systemIdentifier"]}'
               {fixed}
               AND current_setting('server_version_num') = '150016'
               AND current_setting('transaction_read_only') = 'on'
               AND current_setting('is_superuser') = 'on'
               AND current_setting('data_directory') = '{pg.GUEST}'
               AND current_setting('listen_addresses') = ''
               AND current_setting('unix_socket_directories') = '{pg.SOCKET}'
               AND current_setting('hba_file') = '/mnt/pg_hba.conf'
               AND current_setting('ident_file') = '/mnt/pg_ident.conf'
               AND NOT pg_is_in_recovery() AND inet_server_addr() IS NULL;
        """
        self._channel.settimeout(15)
        self._channel.sendall((" ".join(sql.split()) + "\n").encode())
        deadline = time.monotonic() + 15
        data = bytearray()
        while not data.endswith(b"\n"):
            remaining = deadline - time.monotonic()
            require(remaining > 0 and len(data) < 256)
            self._channel.settimeout(remaining)
            part = self._channel.recv(256 - len(data))
            require(part)
            data.extend(part)
        row = re.fullmatch(rb"([1-9]\d{0,9})\|(\d+\.\d{6})\|postgres\|(\d+)\|t(?:\|(before|after))?\n", data)
        require(row and row[3].decode() == pin["systemIdentifier"])
        if self._exchange is None:
            require(row[4] is None)
        else:
            require(row[4] is not None)
            direction = row[4].decode()
            require((self._direction is not None or direction == "before")
                    and (self._direction != "after" or direction == "after"))
            self._sampled = direction
        return int(row[1]), row[2].decode(), "postgres", pin["systemIdentifier"]

    def check(self):
        require(self._active)
        try:
            return self._verify()
        except BaseException as error:
            self._active = False
            if isinstance(error, Exception):
                raise RuntimeError("native advisory ownership lost") from None
            raise

    def _verify(self):
        require(self._host_lock() == self._lock and pg.process(*self._account) == self._server)
        current = self._query()
        require(current == self.session and self._child.poll() is None
                and self._host_lock() == self._lock)
        if self._exchange is not None:
            self._direction = self._sampled
        return current

    def _close(self):
        self._active = False
        if self._channel is not None:
            self._channel.close()
        if self._child is not None:
            try:
                require(self._child.wait(timeout=2) == 0)
            except subprocess.TimeoutExpired:
                self._child.kill()
                try:
                    self._child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    raise RuntimeError("native advisory client exit unconfirmed") from None
                raise RuntimeError("native advisory shutdown timed out") from None

    def __exit__(self, kind, value, trace):
        try:
            if kind is None:
                self.check()
        finally:
            self._close()
