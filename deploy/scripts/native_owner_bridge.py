"""Borrow the existing deployment owner in one process. No acquisition or CLI."""
from contextlib import contextmanager
import base64
import hashlib
import hmac
import json
import re

from docker_engine_controller import Supervisor, require
from native_advisory import InheritedHost
from native_checkpoint import _checkpoint_row, _parse
from native_lease import holder_sql
import native_postgres as pg
from native_source import DockerSource, _docker, _direct


_ACTIVE = {'backend', 'frontend', 'postgres', 'nginx'}
_DORMANT = {'clamav', 'inquiry'}
# Docker renders the allowlist before returning inspect output to the caller.
_FORMAT = """[{{json .Id}},{{json .Image}},{{json (index .Config.Labels "com.docker.compose.project")}},
{{json (index .Config.Labels "com.docker.compose.service")}},{{json .State.Status}},
{{if .State.Health}}{{json .State.Health.Status}}{{else}}""{{end}},{{json .State.StartedAt}}
{{range .Config.Env}}{{if or (eq (index (split . "=") 0) "APP_COMMIT")
(eq (index (split . "=") 0) "DEPLOYMENT_RELEASE_ID")
(eq (index (split . "=") 0) "DEPLOYMENT_APPLICATION_TOPOLOGY")
(eq (index (split . "=") 0) "POSTGRES_USER")
(eq (index (split . "=") 0) "POSTGRES_DB")}},{{json .}}{{end}}{{end}}]""".replace('\n', ' ')


def _containers(images, serving_release, serving_commit, *, drained=False):
    require(set(images) == _ACTIVE and re.fullmatch('[a-zA-Z0-9_-]{1,160}', serving_release)
            and re.fullmatch('[a-f0-9]{40}', serving_commit))
    ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                  'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
    require(len(ids) == len(set(ids)) == 6 and all(re.fullmatch('[a-f0-9]{64}', c) for c in ids))
    rows = _docker('inspect', '--type=container', '--format', _FORMAT, *ids).splitlines()
    containers, births = {}, {}
    stopped = _DORMANT | ({'backend', 'frontend'} if drained else set())
    for expected, line in zip(ids, rows, strict=True):
        cid, image, project, name, status, health, birth, *entries = json.loads(line)
        require(project == 'sabalanerp' and name in _ACTIVE | _DORMANT and name not in containers
                and expected == cid and re.fullmatch('sha256:[a-f0-9]{64}', image) and birth
                and (name in _DORMANT or images[name] == image))
        require(status == 'exited' if name in stopped else status == 'running' and health == 'healthy')
        containers[name], births[name] = (cid, image), birth
        env = dict(item.split('=', 1) for item in entries)
        require(len(env) == len(entries))
        if name == 'backend':
            require(env['DEPLOYMENT_RELEASE_ID'] == serving_release and env['APP_COMMIT'] == serving_commit
                    and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only')
        if name == 'postgres':
            identity = dict(operator=env['POSTGRES_USER'], database=env['POSTGRES_DB'])
    return containers, births, identity


def _database(containers, identity):
    # Reject libpq connection strings and option injection before launching psql.
    require(identity['database'] != 'postgres'
            and all(re.fullmatch('[a-zA-Z_][a-zA-Z_0-9]{0,62}', v) for v in identity.values()))
    sql = """
        SELECT (pg_control_system()).system_identifier, oid, current_user, current_database()
          FROM pg_database WHERE datname = current_database() AND session_user = current_user
           AND current_setting('is_superuser') = 'on' AND NOT pg_is_in_recovery()
           AND inet_server_addr() IS NULL;
    """
    raw = _direct(containers['postgres'][0], identity, sql)
    require(raw.count(b'\n') == 1 and raw.endswith(b'\n'))
    system, oid, operator, database = raw[:-1].decode('ascii').split('|')
    require(identity == dict(operator=operator, database=database))
    pin = dict(identity, auth='scram', imageSha256=pg.IMAGE_SHA, databaseOid=oid, systemIdentifier=system)
    pg.check_identity(pin, pin)
    return pin


def probe(images, serving_release, serving_commit):
    """Read-only pre-acquisition inventory. Does not read credentials or prove ownership."""
    containers, _, identity = _containers(images, serving_release, serving_commit)
    return _database(containers, identity), containers


def _credential(cid, pin):
    # Compare locally against the verifier. Neither the password nor verifier
    # may appear in a command, SQL statement, log, or serialized receipt.
    template = ('{{range .Config.Env}}{{if eq (index (split . "=") 0) "POSTGRES_PASSWORD"}}'
                '{{json (slice . 18)}}{{end}}{{end}}')
    password = json.loads(_docker('inspect', '--type=container', '--format', template, cid)).encode('ascii')
    require(re.fullmatch(rb'[ -~]{1,1024}', password))
    verifier = _direct(cid, pin, """
        SELECT rolpassword FROM pg_authid WHERE rolname = current_user AND rolcanlogin
            AND (rolvaliduntil IS NULL OR rolvaliduntil > clock_timestamp());
    """)
    match = re.fullmatch(rb'SCRAM-SHA-256\$4096:([A-Za-z0-9+/]{22}==)\$.{44}:.{44}\n', verifier)
    require(match)
    salt = base64.b64decode(match[1], validate=True)
    salted = hashlib.pbkdf2_hmac('sha256', password, salt, 4096)
    stored = hashlib.sha256(hmac.digest(salted, b'Client Key', 'sha256')).digest()
    server = hmac.digest(salted, b'Server Key', 'sha256')
    expected = (b'SCRAM-SHA-256$4096:' + base64.b64encode(salt) + b'$' + base64.b64encode(stored)
                + b':' + base64.b64encode(server) + b'\n')
    require(hmac.compare_digest(verifier, expected))
    return password


def capture(operation, release, commit, *, images, serving_release, serving_commit):
    """Call at try_acquire_advisory success, before control acquire or drain."""
    require(re.fullmatch('[a-zA-Z0-9_-]{1,50}', operation)
            and re.fullmatch('[a-zA-Z0-9_-]{1,160}', release) and re.fullmatch('[a-f0-9]{40}', commit))
    host = InheritedHost()
    serving = images.copy(), serving_release, serving_commit
    snapshot = _containers(*serving)
    containers, _, identity = snapshot
    pin = _database(containers, identity)
    cid = containers['postgres'][0]
    row = _direct(cid, pin, f"""
        SELECT pid, extract(epoch FROM backend_start) FROM pg_stat_activity
         WHERE application_name = 'sabalan-lock-{operation}';
    """)
    match = re.fullmatch(rb'([1-9][0-9]{0,9})\|([0-9]+\.[0-9]{6})\n', row)
    require(match)
    session = int(match[1]), match[2].decode(), 'postgres', pin['systemIdentifier']
    holder = holder_sql(operation, pin, session, sleeping=True)
    require(_direct(cid, pin, 'SELECT ' + holder + ';') == b't\n')
    host.check()
    return _Bridge(host, serving, snapshot, pin, session, operation, release, commit)


class _Bridge:
    def __init__(self, host, serving, snapshot, pin, session, operation, release, commit):
        self._host, self._serving, self._snapshot = host, serving, snapshot
        self._pin, self._session = pin, session
        self._operation, self._release, self._commit = operation, release, commit
        self._used = False
        self._password = None

    @property
    def host(self):
        return self._host

    @property
    def pin(self):
        return self._pin.copy()

    @property
    def containers(self):
        return self._snapshot[0].copy()

    @property
    def password(self):
        require(self._password is not None)
        return self._password

    @contextmanager
    def begin(self, token):
        """One attempt after drain. Full checkpoint readback remains mandatory."""
        require(not self._used)
        self._used = True
        try:
            self.host.check()
            require(_containers(*self._serving, drained=True) == self._snapshot)
            images, serving_release, serving_commit = self._serving
            source = DockerSource(self.host, self.pin, self._session, self.containers,
                                  self._operation, token, self._release, self._commit,
                                  serving_release=serving_release, serving_commit=serving_commit)
            require(source._query('SELECT ' + source._holder + ';') == b't\n')
            row = _checkpoint_row(source, source._owner, self._release, self._commit)
            metadata = _parse(row)
            source._checkpoint_digest = hashlib.sha256(row).digest()
            require(metadata['id'] == metadata['deploymentId'] == self._operation
                    and metadata['releaseId'] == self._release and metadata['targetCommit'] == self._commit
                    and metadata['rollbackReleaseSet'] == images
                    and metadata['sourceDatabase'] == dict(name=self._pin['database'],
                        oid=self._pin['databaseOid'], systemIdentifier=self._pin['systemIdentifier']))
            require(_containers(*self._serving, drained=True) == self._snapshot)
            password = _credential(self.containers['postgres'][0], self.pin)
        except Exception:
            raise RuntimeError('original deployment ownership unproven') from None
        with Supervisor(source) as supervisor:
            try:
                _checkpoint_row(source, supervisor.owner, self._release, self._commit)
                require(_containers(*self._serving, drained=True) == self._snapshot)
                self._password = password
                yield supervisor
            finally:
                self._password = None
