"""Private supervised service transitions for the native Engine boundary."""
import hashlib
import json
import re

import native_engine_masks as interlocks
from native_engine_packages import NEW, OLD, UNITS, _install_phases, _read, _validate
from docker_engine_controller import require


class NativeEngineService:
    def __init__(self, masks, engine_id, containers, assert_closed):
        require(type(masks) is interlocks.NativeEngineMasks and callable(assert_closed)
                and isinstance(engine_id, str) and engine_id.strip()
                and isinstance(containers, dict)
                and set(containers) == {'backend', 'frontend', 'nginx', 'postgres', 'clamav', 'inquiry'})
        for pin in containers.values():
            require(isinstance(pin, tuple) and len(pin) == 2
                    and all(isinstance(value, str) for value in pin)
                    and re.fullmatch('[a-f0-9]{64}', pin[0])
                    and re.fullmatch('sha256:[a-f0-9]{64}', pin[1]))
        self.ids = sorted(cid for cid, _ in containers.values())
        require(len(set(self.ids)) == 6)
        self.containers = containers.copy()
        self.engine_id = engine_id
        self.masks = masks
        self.assert_closed = assert_closed
        self.original = None
        self.stopped = None

    def _fleet(self, version):
        from native_source import _docker
        from native_source_fence import manual_stop

        info = json.loads(_docker('info', '--format', '{{json .}}'))
        require(info['ID'] == self.engine_id and info['ServerVersion'] == version
                and info['LiveRestoreEnabled'] is False and info['Swarm']['LocalNodeState'] == 'inactive')
        spaces = _read('/usr/bin/ctr', 'namespaces', 'list', '--quiet').decode().split()
        require('moby' in spaces and set(spaces) <= {'moby', 'plugins.moby'})
        for space in spaces:
            require(not _read('/usr/bin/ctr', '-n', space, 'tasks', 'list', '--quiet').strip())
        require(sorted(_docker('ps', '--all', '--no-trunc', '-q').decode().split()) == self.ids)
        fleet = {}
        for row in json.loads(_docker('inspect', '--type=container', *self.ids)):
            labels = row['Config']['Labels']
            name = labels.get('com.docker.compose.service')
            state = row['State']
            require(name in self.containers and name not in fleet
                    and labels.get('com.docker.compose.project') == 'sabalanerp'
                    and (row['Id'], row['Image']) == self.containers[name]
                    and row['HostConfig']['RestartPolicy'] == dict(Name='unless-stopped', MaximumRetryCount=0)
                    and state['Running'] is state['Paused'] is state['Restarting'] is False
                    and state['Status'] == 'exited' and state['Pid'] == 0)
            fleet[name] = (self.containers[name], row['RestartCount'], state['StartedAt'],
                           state['FinishedAt'], manual_stop(row))
        require(fleet.keys() == self.containers.keys())
        return fleet

    def _masked(self, version):
        m = self.masks
        rows = m.host.history(m.journal, m.supervisor)
        phases = _install_phases(version)
        _validate(rows, phases[:phases.index('stop-engine-and-socket', len(m.prefix))], m.journal.operation)
        require(rows[:-1] == m.prefix and rows[-1]['sha256'] == m.digest
                and m.created == {p: m._identity(p) for p in m.paths}
                and all(m.pins[p][2] == m._identity(p) for p in m.drops.values()))
        interlocks._absent(m.marker)
        interlocks._units(True)
        self._closed()
        require(m.host.history(m.journal, m.supervisor) == rows)

    def _closed(self):
        proof = self.assert_closed()
        require(proof is None or proof is True)

    def _receipt(self, action, version, fleet):
        evidence = [self.masks.journal.operation, action, self.masks.digest, self.engine_id, version, fleet]
        return hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()

    def stop(self):
        m = self.masks
        version = m.version
        require(version in (NEW, OLD) and self.stopped is None
                and (self.original is None) == (version == NEW))
        self._masked(version)
        fleet = self._fleet(OLD if version == NEW else NEW)
        self._masked(version)
        interlocks._systemctl('stop', *UNITS)
        m.host.cold(m.journal.operation)
        self._masked(version)
        receipt = self._receipt('stop', version, fleet)
        if version == NEW:
            self.original = fleet
        self.stopped = version, receipt, len(m.prefix) + 1
        return receipt

    def start(self):
        """Synchronous callback inside NativeEngineMasks.remove, before permit revocation."""
        m = self.masks
        require(self.stopped is not None and not m.created and m._start_fd is not None)
        version, receipt, index = self.stopped
        fd = m._start_fd

        def permitted():
            self._closed()
            interlocks._units(False, m.drops)
            rows = m._guard(permit=fd)
            require(rows == m.prefix and rows[index]['phase'] == 'stop-engine-and-socket'
                    and rows[index]['sha256'] == receipt
                    and rows[-1]['phase'] == ('PACKAGES_FORWARD_VERIFIED' if version == NEW
                                              else 'restore-compatible-cold-state-and-configuration'))

        permitted()
        interlocks._systemctl('start', *UNITS)
        permitted()
        states = interlocks._systemctl('is-active', *UNITS).stdout.splitlines()
        require(states == [b'active'] * len(UNITS) and self._fleet(version) == self.original)
        permitted()
        self.stopped = None
        return self._receipt('start', version, self.original)
