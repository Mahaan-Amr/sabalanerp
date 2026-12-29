"""Passive diagnostic for the installed Sabalan operator. No release authority."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

STATE = Path('/opt/sabalanerp/.deploy-state')
HOST = '/etc/sabalan-runtime/same-release-host.py'


def require(ok):
    if not ok:
        raise ValueError('inconclusive')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def live():
    # The installed check owns the lock, native SQL allowlist, guardian,
    # recovery arm, delivery holds, edge verification and paired API health.
    result = subprocess.run(['/usr/bin/python3', '-IB', HOST, 'check'],
                            env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'},
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=150, check=True)
    status, checksum, data = result.stdout.decode().split(' ', 2)
    pin = json.loads(data)
    encoded = (json.dumps(pin, sort_keys=True, separators=(',', ':')) + '\n').encode()
    require(status == 'ARMED' and checksum == digest(encoded) and 'native' in pin['release'])
    return checksum, pin


def route(record, fleet):
    registry = record['registry']
    build = registry['current']['erp']
    require(re.fullmatch('erp_[a-z0-9_-]{8,90}', build))
    binding, = [b for b in registry['apiBindings'] if b['buildId'] == build]
    service = 'backend'
    if binding['slotId'] != 'backend_single':
        slot = digest(build.encode())
        service = 'backend-api-' + slot[:48]
        require(binding['slotId'] == 'backend_api_' + slot and fleet[service]['slot'] == slot)
        require(fleet[service]['container'] != fleet['backend']['container'])
    require(binding['image'] == fleet[service]['image'])
    return binding


def history(edge, fleet):
    files = sorted((STATE / 'erp-blue-green/publications').glob('published-*.json'))
    require(files)
    # Only report consecutive records still backed by live immutable services.
    cursor = edge['head']
    records = []
    hashes = []
    for path in reversed(files[-4:]):
        require(not path.is_symlink() and path.stat().st_size <= 8 * 1024**2)
        raw = path.read_bytes()
        require(digest(raw) == cursor)
        row = json.loads(raw)
        hashes.append(cursor)
        records.append(row)
        cursor = row['previousPublicationSha256']
    current = route(records[0], fleet)
    result = dict(head=edge['head'], build=current['buildId'], binding=current,
                  paired=current['slotId'] != 'backend_single', observedReturn=False)
    if len(records) < 3:
        return result
    retirement = 'sabalan-browser-publication/erp-retirement-v1'
    if records[0]['format'] == retirement:
        return result
    offset = 2 if records[1]['format'] == retirement else 1
    if len(records) <= offset + 1:
        return result
    previous = records[offset]['registry']['current']['erp']
    original = records[offset + 1]['registry']['current']['erp']
    if original != current['buildId'] or previous == original:
        return result
    green = route(records[offset], fleet)
    require(route(records[offset + 1], fleet) == current)
    require(green in records[0]['registry']['apiBindings'])
    require(current in records[offset]['registry']['apiBindings'])
    if offset == 2:
        require(route(records[1], fleet) == green and current in records[1]['registry']['apiBindings'])
    result.update(observedReturn=True, priorBuild=previous, blueHead=hashes[offset + 1],
                  greenHeads=hashes[1:offset + 1], priorBinding=green,
                  distinctApi=green['slotId'] != current['slotId'])
    return result


def snapshot(expected):
    require(os.getuid() == 0 and re.fullmatch('[a-f0-9]{40}', expected))
    checksum, pin = live()
    release, fleet = pin['release'], pin['fleet']
    require(release['commit'] == expected and 'privateGreen' not in release)
    edge = release.get('erpEdge')
    apis = sum(name.startswith('backend-api-') for name in fleet)
    require(edge or not apis)
    output = dict(format='sabalan-passive-observation/v1', productionAdmission=False,
                  workerCommit=expected, arm=checksum, workerClaim=pin['activeSha256'],
                  observedAt=int(time.time()),
                  continuity=digest(json.dumps([release['system'], release['oid'], release['operation'],
                                                fleet['backend'], release.get('heldBuyerSms'),
                                                release.get('buyerSmsReviewSha256')], sort_keys=True).encode()),
                  heldSms=(release.get('heldBuyerSms') or {}).get('count', 0),
                  apiCarriers=apis, topology='edge' if edge else 'direct',
                  deliveryUniqueness='unproven', durableRead='unproven')
    if edge:
        output.update(history(edge, fleet))
        require(live() == (checksum, pin))
    return output


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        print(json.dumps(snapshot(sys.argv[1]), sort_keys=True))
    except Exception:
        sys.exit('ERP_PASSIVE_OBSERVATION_INCONCLUSIVE')
