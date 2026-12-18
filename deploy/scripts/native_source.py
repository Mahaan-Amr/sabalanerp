"""Borrow the fenced Docker deployment's original locks. No acquisition or CLI."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time

from docker_engine_controller import require
from native_advisory import InheritedHost
from native_lease import LeaseSQL
from native_handoff import PEERS, QUIET, QUIET_BASE
from host_postgres import preflight


def _docker(*args, sql=''):
    result = subprocess.run(['/usr/bin/docker', '--host=unix:///var/run/docker.sock', *args],
                            input=sql.encode('ascii'), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={'PATH': '/usr/bin:/bin'}, timeout=8)
    require(result.returncode == 0)
    return result.stdout


def _direct(cid, pin, sql):
    return _docker('exec', '-i', cid, '/usr/bin/env', '-i',
                   'PATH=/usr/local/bin:/usr/bin:/bin', 'PGCONNECT_TIMEOUT=3',
                   'PGOPTIONS=-c search_path=pg_catalog -c statement_timeout=4000',
                   'psql', '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', '/var/run/postgresql',
                   '-p', '5432', '-U', pin['operator'], '-d', pin['database'], sql=sql)


class DockerSource:
    """Supervisor callback pinned by the protected caller before handoff."""

    def __init__(self, host, pin, session, containers, operation, token, release, commit,
                 *, serving_release, serving_commit):
        require(type(host) is InheritedHost and type(session) is tuple
                and pin['auth'] == 'scram' and pin['database'] != 'postgres')
        lease = LeaseSQL(operation, token, release, commit)
        self._pin = pin.copy()
        self._lease = lease
        self._checkpoint_digest = None
        self._renewal = lease.renewal(pin, session, sleeping=True)
        self._holder = lease.holder(pin, session, sleeping=True)
        self._host = host
        self._owner = host.check(), session, operation
        self._containers = {name: tuple(containers[name]) for name in ('postgres', 'backend')}
        for cid, image in self._containers.values():
            require(re.fullmatch('[a-f0-9]{64}', cid) and re.fullmatch('sha256:[a-f0-9]{64}', image))
        # A fresh operation can drain a backend still serving the previous release.
        require(re.fullmatch(r'[a-zA-Z0-9_-]{1,160}', serving_release)
                and re.fullmatch(r'[a-f0-9]{40}', serving_commit))
        self._serving = {'DEPLOYMENT_RELEASE_ID': serving_release, 'APP_COMMIT': serving_commit}
        self._lost = False

    def _inspect(self):
        require(self._host.check() == self._owner[0])
        rows = json.loads(_docker('inspect', '--type=container',
                                  *(cid for cid, image in self._containers.values())))
        for (service, (cid, image)), row in zip(self._containers.items(), rows, strict=True):
            labels = row['Config']['Labels']
            require(row['Id'] == cid and row['Image'] == image
                    and labels['com.docker.compose.project'] == 'sabalanerp'
                    and labels['com.docker.compose.service'] == service)
            if service == 'postgres':
                require(row['State']['Status'] == 'running')
            else:
                require(row['State']['Status'] == 'exited')
                for name, value in self._serving.items():
                    require([entry for entry in row['Config']['Env']
                             if entry.partition('=')[0] == name] == [name + '=' + value])

    def _query(self, sql):
        return _direct(self._containers['postgres'][0], self._pin, sql)

    def __call__(self):
        require(not self._lost)
        self._lost = True
        self._inspect()
        require(self._query(self._renewal) == b'1\n')
        require(self._query('SELECT ' + self._holder + ';') == b't\n')
        self._inspect()
        self._lost = False
        return self._owner

    def source_quiet(self, original, sql):
        require(not self._lost and original == self._owner)
        self._lost = True
        require(sql == QUIET.format(holder=self._owner[1][0]))
        self._inspect()
        self._quiet_probe(f"({QUIET_BASE}) AND ({self._holder})", PEERS.format(holder=self._owner[1][0]),
                          sql + ' AND ' + self._holder + ';')
        self._lost = False
        return True

    def _quiet_probe(self, base, peers, strict, *, inspect=None):
        inspect = self._inspect if inspect is None else inspect
        # A local health probe may briefly connect without ever sending SQL.
        # Only a single newborn, queryless client merits a fresh observation.
        probe = f"""
            WITH peers AS MATERIALIZED ({peers})
            SELECT CASE
              WHEN ({base}) IS NOT TRUE THEN 'f'
              WHEN NOT EXISTS (SELECT FROM peers) THEN 't'
              WHEN (SELECT count(*) FROM peers) = 1 AND EXISTS (
                  SELECT FROM peers WHERE backend_type = 'client backend'
                    AND client_addr IS NULL AND state = 'idle'
                    AND backend_start BETWEEN statement_timestamp() - interval '1 second'
                                          AND statement_timestamp()
                    AND xact_start IS NULL AND query_start IS NULL AND coalesce(query, '') = ''
              ) THEN 'starting'
              ELSE 'f' END;
        """
        result = self._query(probe)
        if result == b'starting\n':
            time.sleep(0.2)
            inspect()
            result = self._query(strict)
        require(result == b't\n')
        inspect()

    def source_inventory(self, original, pin):
        require(not self._lost and original == self._owner and self._pin == pin)
        self.source_quiet(original, QUIET.format(holder=self._owner[1][0]))
        return self._inventory()

    def _inventory(self, *, without_closure=False):
        require(not self._lost)
        pin = self._pin
        self._lost = True
        sql = Path(__file__).with_name('host_postgres.sql').read_text('ascii')
        if without_closure:
            # Compare to the pre-change baseline separately. Physical copy
            # comparisons always include the full catalog, including this row.
            marker = 'FROM pg_db_role_setting s)'
            require(sql.count(marker) == 1)
            sql = sql.replace(marker, f"""FROM pg_db_role_setting s
                WHERE NOT (s.setdatabase = {pin['databaseOid']} AND s.setrole = 0
                           AND s.setconfig = ARRAY['default_transaction_read_only=on']))""")
        inventory = json.loads(self._query(sql))
        preflight(inventory)
        require(inventory['system'] == pin['systemIdentifier']
                and inventory['operator'] == pin['operator'] and inventory['database'] == pin['database'])
        require(self._query('SELECT ' + self._holder + ';') == b't\n')
        self._inspect()
        self._lost = False
        return hashlib.sha256(json.dumps(inventory, sort_keys=True).encode()).hexdigest()
