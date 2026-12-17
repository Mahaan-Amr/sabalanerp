"""Single-use private PG15 restore. No enable, cleanup, promotion or public access."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time

from docker_engine_controller import require
from host_postgres import preflight
from native_handoff import digest
from native_provision import SCRIPT_SHA
import native_postgres as pg


CONFIG = b"""default_transaction_read_only = on
listen_addresses = ''
archive_mode = off
max_connections = 100
max_worker_processes = 8
max_wal_senders = 10
max_prepared_transactions = 0
max_locks_per_transaction = 64
wal_level = replica
wal_log_hints = off
default_text_search_config = 'pg_catalog.english'
timezone = 'UTC'
log_timezone = 'UTC'
lc_messages = 'en_US.utf8'
lc_monetary = 'en_US.utf8'
lc_numeric = 'en_US.utf8'
lc_time = 'en_US.utf8'
autovacuum = off
shared_preload_libraries = ''
session_preload_libraries = ''
local_preload_libraries = ''
"""


def _inactive():
    output = subprocess.check_output(
        ['/usr/bin/systemctl', 'show', pg.UNIT, '--all',
         '--property=ActiveState,UnitFileState,MainPID'], timeout=3, text=True, env=pg.ENV)
    require(dict(line.split('=', 1) for line in output.splitlines()) ==
            dict(ActiveState='inactive', UnitFileState='disabled', MainPID='0'))
    directory = Path(pg.SOCKET)
    if directory.exists():
        require(not any(directory.iterdir()))


def _configure(uid, system):
    # PhysicalBackup has verified this fresh private tree, including absence of links.
    data = pg.DATA
    gid = data.lstat().st_gid
    require(not {p.name for p in data.iterdir()} & {
        'postmaster.pid', 'standby.signal', 'recovery.signal', 'recovery.conf', 'tablespace_map'})
    for name in ('PG_VERSION', 'backup_label', 'global/pg_control'):
        pg.owned(data / name, stat.S_ISREG, 0o600, uid, gid)
    require((data / 'PG_VERSION').read_bytes() == b'15\n')
    with (data / 'global/pg_control').open('rb') as control:
        require(control.read(8) == int(system).to_bytes(8, 'little'))

    for name, content in [('postgresql.conf', CONFIG), ('postgresql.auto.conf', b'')]:
        path = data / name
        if path.exists():
            pg.owned(path, stat.S_ISREG, 0o600, uid, gid)
            path.unlink()
        with path.open('xb') as stream:
            stream.write(content)
            stream.flush()
            path.chmod(0o600)
            os.chown(path, uid, gid)
            os.fsync(stream.fileno())
        pg.owned(path, stat.S_ISREG, 0o600, uid, gid)
        require(path.read_bytes() == content)
    if os.name == 'posix':
        directory = os.open(data, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


# Remove the two private overrides. PostgreSQL then uses the normal defaults.
# The separate database-level fence stays in force until the guarded SQL reset.
SERVING_CONFIG = CONFIG.replace(b'default_transaction_read_only = on\n', b'').replace(
    b'autovacuum = off\n', b'')


def replace_defaults(private, *, serving):
    uid, gid = private._account
    require(pg.process(uid, gid) == private._server)
    current, wanted = (CONFIG, SERVING_CONFIG) if serving else (SERVING_CONFIG, CONFIG)
    path = pg.DATA / 'postgresql.conf'
    group = pg.DATA.lstat().st_gid
    pg.owned(pg.DATA, stat.S_ISDIR, 0o700, uid, group)
    pg.owned(path, stat.S_ISREG, 0o600, uid, group)
    require(path.read_bytes() == current)
    staging = pg.DATA / '.sabalan-postgresql.conf.new'
    with staging.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        os.fchown(stream.fileno(), uid, group)
        stream.write(wanted)
        stream.flush()
        os.fsync(stream.fileno())
        pg.owned(staging, stat.S_ISREG, 0o600, uid, group)
        require(os.path.samestat(os.fstat(stream.fileno()), staging.lstat()))
        os.replace(staging, path)
        directory = os.open(pg.DATA, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    require(path.read_bytes() == wanted and pg.process(uid, gid) == private._server)


class PrivateStart:
    def __init__(self, backup, pin):
        pg.check_identity(pin, pin)
        require(pin['auth'] == 'scram' and pin['database'] != 'postgres')
        self._pin = dict(pin, peerRole=pin['operator'])
        self._backup = backup
        self._used = False
        self._manifest = None

    def start_private(self, original, manifest, check):
        require(not self._used)
        self._used = True
        check()
        require(original[1][2:] == ('postgres', self._pin['systemIdentifier']))
        require(digest(manifest) == self._backup.revalidate(original, manifest, check))
        check()
        pin, uid, gid = pg.preflight()
        require(pin == self._pin)
        _inactive()
        check()
        _configure(uid, pin['systemIdentifier'])
        _inactive()
        check()
        # Leave the isolated unit and copy in place on any uncertain outcome.
        deadline = time.monotonic() + 20
        script = pg.BASE / 'native_postgres.py'
        pg.owned(script, stat.S_ISREG, 0o644)
        require(hashlib.sha256(script.read_bytes()).hexdigest() == SCRIPT_SHA)
        subprocess.check_output(['/usr/bin/systemctl', 'start', pg.UNIT], timeout=10, env=pg.ENV)
        self._account = uid, gid
        while time.monotonic() < deadline:
            check()
            try:
                server = pg.process(uid, gid)
                result = pg.bounded_query(pg.query_command(pin))
            except pg.Starting:
                time.sleep(0.2)
                continue
            pg.check_identity(pin, dict(result, auth='scram', imageSha256=pg.IMAGE_SHA))
            require(pg.process(uid, gid) == server)
            check()
            require(time.monotonic() < deadline)
            self._server = server
            self._manifest = manifest
            return manifest
        raise TimeoutError('private PostgreSQL readiness unproven')

    def destination_inventory(self, holder, manifest):
        # overlap owns the live lock checks on both sides of this observation.
        active, self._manifest = self._manifest, None
        pin = self._pin
        require(active == digest(manifest) and holder[2:] == ('postgres', pin['systemIdentifier'])
                and type(holder[0]) is int and holder[0] > 0
                and re.fullmatch(r'[0-9]+\.[0-9]{6}', holder[1]))
        require(pg.process(*self._account) == self._server)
        sql = Path(__file__).with_name('host_postgres.sql').read_text('ascii')
        command = [pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                   '-U', pin['operator'], '-d',
                   f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass",
                   '-c', sql]
        inventory = pg.bounded_query(command)
        require(pg.process(*self._account) == self._server)
        preflight(inventory)
        require(inventory['system'] == pin['systemIdentifier']
                and inventory['operator'] == pin['operator'] and inventory['database'] == pin['database'])
        result = hashlib.sha256(json.dumps(inventory, sort_keys=True).encode()).hexdigest()
        self._manifest = active
        return result
