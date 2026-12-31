"""Read the original publication and transport hold before any frontend change."""
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import BASE, require
from erp_sms_checkpoint import _same_json
from erp_sms_drain import _FORMAT
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker


# Use the startup readers. The stage and checkpoint commands have different
# phase contracts and must not be replayed against RELEASE_STARTED.
_READ = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {_smsFallbackPair} from './erp-edge-fallback.mjs';
import {BrowserOperationJournal} from './browser-operation-journal.mjs';
import {assertTerminalAcksIdle} from './erp-edge-retirement-channel.mjs';
import {assertProtectedLock} from './erp-protected-routing-owner.mjs';

const {target,head,service,holds,blue,green,worker,api,edge} = JSON.parse(fs.readFileSync(0,'utf8'));
const pair = await _smsFallbackPair({target,head});
assert.equal(pair.service,service);
assert.equal(pair.state.adoption.edgeImage,edge);
assert.equal(pair.state.adoption.blueImage,blue.image);
assert.equal(pair.previous.id,blue.build);
assert.equal(pair.current.id,green.build);
assert.equal(pair.current.image,green.image);
assert.equal(pair.old.image,worker);
assert.equal(pair.active.image,api);
const root = path.join(pair.state.root,'journals');
assertTerminalAcksIdle(root);
for (const kind of ['ui','api','socket']) {
  const directory = path.join(root,kind);
  const journal = new BrowserOperationJournal({directory,instanceId:'0'.repeat(64)});
  await journal.initialize();
  if (kind !== 'socket') {
    assert.equal((await journal.offlinePending()).length,0);
    continue;
  }
  await journal.bindRetainedSockets(path.join(pair.state.root,'publications'));
  const rows = await journal.socketAdmissionHolds();
  assert.equal(rows.length,5);
  const pending = rows.map(row => {
    for (const key of ['buildId','image','slotId','manifestSha256']) assert.equal(row[key],pair.old[key]);
    const raw = fs.readFileSync(path.join(directory,row.id+'.intent.json'));
    assert.deepEqual(JSON.parse(raw),row);
    return {id:row.id,sha256:createHash('sha256').update(raw).digest('hex')};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  assert.deepEqual(pending,holds);
  assert.deepEqual(await journal.retainedSocketIntents(),rows);
}
assert.deepEqual(await _smsFallbackPair({target,head}),pair);
assertTerminalAcksIdle(root);
assertProtectedLock('/opt/sabalanerp');
"""


def _release_edge(*, lock, session, pin, guard):
    """Borrow begin_release's stopped closure only while the whole cut is intact.
    It owns the lease, marker, retired PostgreSQL, created readers, original
    terminal claims and the running/stopped census. No launch authority.
    """
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and callable(guard))
        owner, held = os.getpid(), lock.check()
        original, armed = deepcopy((session, pin))
        operation = original['deploymentId']
        require(original['phase'] == 'RELEASE_STARTED' and original['bootstrap'] is False
                and re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only')
        fleet = armed['fleet']
        head = armed['release']['erpEdge']['head']
        roles = ('nginx', 'erp-release-edge', 'backend', 'frontend', 'frontend-green')
        api, = set(fleet) - set(roles)
        require(re.fullmatch('[a-f0-9]{64}', head) and set(roles) <= set(fleet)
                and re.fullmatch('backend-api-[a-f0-9]{48}', api))
        host = observer()
        receipt = BASE / ('transport-hold-' + operation + '.json')
        projection = (_FORMAT[:-1] + ',{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
                      '{{json (index .Config.Labels "io.sabalan.browser.build-id")}}]')

        def live():
            require(os.getpid() == owner and lock.check() == held and guard() is None
                    and lock.check() == held and _same_json(session, original) and _same_json(pin, armed))
            active, stamp = _private(host, ROOT / 'reports/deploy/active-deployment-session.json', 0o600, 1024**2)
            require(_same_json(active, original))
            return stamp

        def observe():
            hold, stamp = _private(host, receipt, 0o400, 65536)
            transport = hold['transport']
            carriers = transport['carriers']
            require(hold['format'] == 'sabalan-incident-transport-hold/v1' and hold['operation'] == operation
                    and hold['head'] == head and hold['originalEdge'] == fleet['erp-release-edge']['container']
                    and hold['businessOutcome'] == 'UNKNOWN' and hold['retirementAllowed'] is False
                    and type(hold['holds']) is list and len(hold['holds']) == 5 and transport['quiet'] is True and len(carriers) == 6
                    and transport['worker'] == fleet['backend']['container'] and transport['finished'] == carriers[2][3])
            builds = {}
            for role, prior in zip((*roles, api), carriers, strict=True):
                item = fleet[role]
                require(re.fullmatch('[a-f0-9]{64}', item['container']) and re.fullmatch('sha256:[a-f0-9]{64}', item['image']))
                require(prior[:2] == [item['container'], item['image']] and len(prior) == 5)
                if role in ('backend', api):
                    continue  # Receipt predates replacement. Never inspect a removed ID.
                raw = _docker('inspect', '--type=container', '--format', projection, item['container'])
                require(0 < len(raw) <= 4096)
                row = json.loads(raw, object_pairs_hook=_unique)
                require(len(row) == 20 and _same_json(row[:2] + row[15:18], prior))
                if role in ('frontend', 'frontend-green'):
                    builds[role] = dict(image=row[1], build=row[19])
                else:
                    require(row[18] == 'healthy')
                if role == 'erp-release-edge':
                    pid = row[7]
                    require(type(pid) is int and pid > 1 and pid == transport['pid'])
                    root = Path('/proc') / str(pid)
                    require(os.readlink(root / 'ns/net') == transport['net'] != os.readlink('/proc/self/ns/net'))
                    states = {line.split()[3] for table in ('tcp', 'tcp6')
                              for line in (root / 'net' / table).read_bytes().splitlines()[1:] if line.strip()}
                    require(b'0A' in states and states <= {b'0A', b'06'})
            return stamp, dict(target=original['targetCommit'], head=head, service=api, holds=hold['holds'],
                               blue=builds['frontend'], green=builds['frontend-green'], worker=fleet['backend']['image'],
                               api=fleet[api]['image'], edge=fleet['erp-release-edge']['image'])

        active_pin = live()
        stamp, facts = observe()
        result = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', _READ],
                                cwd=Path(__file__).parent, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                input=json.dumps(facts, allow_nan=False).encode(), pass_fds=(9,), timeout=90,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        require(result.returncode == 0 and observe() == (stamp, facts) and live() == active_pin)
        return True
    except Exception:
        raise RuntimeError('ERP_SMS_RELEASE_EDGE_HOLD') from None
