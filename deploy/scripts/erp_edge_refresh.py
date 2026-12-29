"""Refresh a qualified routing mount while retaining the armed application images."""
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
import erp_native_release as release
import native_postgres as pg
from native_advisory import InheritedHost
from native_provision import _write
from docker_engine_controller import require

ROOT, STATE, BASE = release.ROOT, release.STATE, release.BASE
EDGE = STATE/'erp-blue-green'


def review(digest, *, rotation=None):
    require(re.fullmatch('[a-f0-9]{64}',digest))
    authority = BASE/('refresh-'+digest+'.json')
    pg.owned(authority,stat.S_ISREG,0o400)
    raw = authority.read_bytes()
    require(len(raw)<=4096 and hashlib.sha256(raw).hexdigest()==digest)
    plan = json.loads(raw)
    fields = {'format','operations','treeSha256','arm','head','qualification','manifest','maintenancePlan'}
    if plan['format']=='sabalan-erp-edge-refresh-review/v2':
        require(set(plan)==fields | {'candidate'})
        require(re.fullmatch('[a-f0-9]{40}',plan['candidate']) and plan['candidate']!=plan['operations'])
    else:
        require(plan['format']=='sabalan-erp-edge-refresh-review/v1' and set(plan)==fields)
    require(re.fullmatch('[a-f0-9]{40}',plan['operations']))
    for k in ('treeSha256','arm','head','qualification','manifest','maintenancePlan'):
        require(re.fullmatch('[a-f0-9]{64}',plan[k]))
    require(release.HERE.parents[1]==BASE/('operator-'+plan['operations']))
    host = release.observer()
    require(host.private_observer_tree(BASE/plan['operations'])==plan['treeSha256'])
    require(host.file_digest(max((EDGE/'publications').glob('published-*.json')))==plan['head'])
    for name in ('protected-detach.json','ingress-transition.json'):
        require(not os.path.lexists(EDGE/name))
    adoption = EDGE/'adopted.json'
    pg.owned(adoption,stat.S_ISREG,0o400)
    result = subprocess.run(['/usr/bin/node','--input-type=module','-e',
                    'import {verifyRefreshQualification} from "./erp-edge-refresh.mjs";'
                    'const [plan,adoption]=JSON.parse(process.argv[1]);'
                    'console.log(JSON.stringify(await verifyRefreshQualification(plan,adoption)));',
                    json.dumps([plan,json.loads(adoption.read_bytes())])], cwd=release.HERE,check=True,
                    stdout=subprocess.PIPE,timeout=45)
    require(result.stdout in (b'true\n', b'false\n'))
    first = result.stdout == b'true\n'
    if rotation is not None:
        # Operator-only rotation. The Maintenance preflight and receipt
        # writer keep the original first-pair proof below.
        require('candidate' in plan and not first and host.edge_policy() == rotation
                and host.rotating(rotation) and rotation['observer'] == rotation['mounted'] == plan['operations']
                and rotation['observerSha256'] == rotation['mountedSha256'] == plan['treeSha256']
                and plan['candidate'] not in rotation['qualifications'])
    elif 'candidate' in plan:
        policy = host.edge_policy()
        require(first and policy['format']=='sabalan-erp-edge-recovery/v1')
        require(policy['operations']!=plan['operations'])
        subprocess.run(['/usr/bin/node','--input-type=module','-e',
                        'import {verifyNativeFirstPair} from "./erp-edge-refresh.mjs";'
                        'await verifyNativeFirstPair(...JSON.parse(process.argv[1]));',
                        json.dumps([plan,policy])], cwd=release.HERE,check=True,timeout=60)
    return plan, host, first


def preflight(digest, maintenance_sha, *pin_args):
    from erp_native_checkpoint import check_serving_catalog
    host_lock = InheritedHost()
    plan, host, first_pair = review(digest)
    # No fresh Socket.IO handshakes may be stranded by stopping this worker.
    # The protected post-drain check repeats the exact journal comparison.
    if host.restored_edge(host.edge_policy()):
        journal = EDGE/'journals'
        receipt = journal/('transport-hold-'+host.RESTORE_ID+'.json')
        require(host.file_digest(receipt)=='852a733038102e737b5890f18d3f2df9337de3a550454e3fd0796cca14e3f063')
        holds = json.loads(receipt.read_bytes())['holds']
        pending = {p.name.split('.')[0]:host.file_digest(p) for p in (journal/'socket').glob('*.intent.json')
                   if not os.path.lexists(p.with_name(p.name.replace('.intent.', '.complete.')))}
        require(pending == {row['id']:row['sha256'] for row in holds})
    require(maintenance_sha==plan['maintenancePlan'])
    host.units(True)
    host.verify_peer_names(set(os.listdir(ROOT/'deploy/runtime-peer')),True)
    pin, directory, pid = host.observe(False)
    policy = host.edge_policy()
    require(policy['format']=='sabalan-erp-edge-recovery/v1')
    require(pin['release']['erpEdge']['head']==plan['head'] and host.pin_digest(pin)==plan['arm'])
    require(host.readiness(pin,host.owner.read_state(host.authority_file(STATE,pin))[0],os.listdir(directory))=='ARMED')
    expected_fleet = {'backend','frontend','nginx','erp-release-edge'}
    if not first_pair:
        expected_fleet.add('frontend-green')
    require(set(pin['fleet']) == expected_fleet)
    require(pin['release']['heldBuyerSms']['count']==3)
    identity = pg.verify()
    check_serving_catalog(identity)
    graph = release.transport.render_graph(ROOT/'deploy/.env.prod',identity,ROOT)
    backend = pin['fleet']['backend']['container']
    if pin_args:
        operation, expected = pin_args
        require(re.fullmatch(release.RELEASE,operation) and backend==expected)
        graph = json.load(sys.stdin)
    role = release.transport.verify_control_graph(pin['release']['operation'],graph,backend)
    require(re.fullmatch(rb'[a-f0-9]{64}\n',role))
    release.transport.verify_runtime_login(identity,graph)
    postgres = release.rollback_image(pin['release'],identity)
    require(identity==pg.verify() and host.observe(False)==(pin,directory,pid))
    host_lock.check()
    if pin_args:
        _write(STATE/('database-roles-'+operation+'.sha256'),role,0o400)
    else:
        mounted = host.RECOVERY_EDGE if host.restored_edge(policy) else policy['operations']
        print(postgres,identity['socketGid'],mounted,pin['release']['commit'],
              pin['fleet']['backend']['image'],pin['fleet']['frontend']['image'],plan['operations'])


def record(digest,operation,advisory):
    from erp_native_checkpoint import read_checkpoint
    require(re.fullmatch(release.RELEASE,operation))
    lock = InheritedHost()
    plan, host, _ = review(digest)
    session_file = ROOT/'reports/deploy/active-deployment-session.json'
    host.trusted(session_file)
    release.release_lock('check-edge-gates',operation,advisory,session_file)
    session = json.loads(session_file.read_bytes())
    proof = read_checkpoint({key:session[key] for key in ('deploymentId','releaseId','targetCommit','leaseToken')})
    adoption = json.loads((EDGE/'adopted.json').read_bytes())
    require(session['targetCommit']==adoption['commit'])
    if adoption['deploymentId']=='deploy-20261228T153353Z-f7aa9e9013212de8-release':
        receipt_path = BASE/('transport-hold-'+operation+'.json')
        pg.owned(receipt_path,stat.S_ISREG,0o400)
        held = json.loads(receipt_path.read_bytes())
        require(held['format']=='sabalan-incident-transport-hold/v1'
                and held['operation']==operation and held['head']==plan['head']
                and held['transport']['quiet'] is True and held['retirementAllowed'] is False
                and held['businessOutcome']=='UNKNOWN')
        for intent in held['holds']:
            require(re.fullmatch('[a-f0-9]{32}',intent['id']))
            path = EDGE/'journals/socket'/(intent['id']+'.intent.json')
            require(host.file_digest(path)==intent['sha256'])
    checkpoint = proof['checkpoint']['checksum']
    require(re.fullmatch('[a-f0-9]{64}',checkpoint))
    receipt = dict(format='sabalan-erp-edge-refresh/v1',adoptionId=adoption['deploymentId'],deploymentId=operation,
                   originalCommit=adoption['commit'],backendImage=adoption['backendImage'],edgeImage=adoption['edgeImage'],
                   predecessorHead=plan['head'],mounted=plan['operations'],treeSha256=plan['treeSha256'],checkpoint=checkpoint)
    lock.check()
    _write(EDGE/('refresh-'+operation+'.json'),host.owner.encode(receipt),0o400)


if __name__=='__main__':
    require(Path.cwd()==ROOT)
    if sys.argv[1:]==['inherited']:
        InheritedHost().check()
    elif sys.argv[1]=='check':
        preflight(*sys.argv[2:])
    elif sys.argv[1]=='record':
        record(*sys.argv[2:])
    else:
        raise ValueError('unsupported refresh operation')
