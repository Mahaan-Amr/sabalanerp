"""Single-use recovery reader rotation. Run only through the authenticated relay."""
import base64
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import stat
import subprocess
import sys
import time

from stage_recovery_reader import AFTER, BEFORE, NEXT, PRIOR, checked, digest, require, snapshot

OLD = '9bd135a95c1874fde887220dcf0adde9858a25f1c32983d5249633d29f800295'
NEW = '35d35353c1ae8001c7014c1d8346682c289ac5f2c3ee06a04f4d8e31dc967b5b'
APPROVAL = '32060fa157f82168277e9cb12ff6fab75a58a0eac8b1381a012054f8816aeac4'
PREVIOUS = '24dff20771c7b3887f41c9bf1dfb4dc901cbe28b8783f0fbc4f8c8d6605c6c0f'
TERMINAL = 'e146595c1c5d73c4b8d89b6ed95d55d29bc2b7bf174e8605324ad8cfc1a1253e'


def verify(key, request, ticket):
    script = """
const crypto=require('node:crypto');
const ticket=JSON.parse(require('node:fs').readFileSync(0));
const key=crypto.createPublicKey({key:Buffer.from(ticket.key,'base64'),format:'der',type:'spki'});
if(key.asymmetricKeyType!=='ed25519' ||
   !crypto.verify(null,Buffer.from(JSON.stringify(ticket.statement)+'\\n'),key,
                  Buffer.from(ticket.signature,'base64'))) process.exit(1);
"""
    s = ticket['statement']
    require(ticket['key'] == key)
    subprocess.run(['/usr/bin/node', '-e', script], check=True, timeout=8,
                   input=json.dumps(ticket).encode())
    require(key == ticket['key'] and request == s['request'] and s['terminal'] == TERMINAL
            and 0 <= time.time()*1000 - s['issued'] < 90000)


def replace_files(host, operator, lock, archive, files, authority, finish):
    runtime = operator.RUNTIME
    old = {}
    for name in files:
        source = runtime / name
        checked(source)
        require(stat.S_IMODE(source.stat().st_mode) == 0o400)
        old[name] = source.read_bytes()
        operator.exclusive(host, archive / name, old[name])

    def change(name, before, after):
        lock.check()
        destination = runtime / name
        temp = runtime / ('.reader-' + secrets.token_hex(16))
        operator.exclusive(host, temp, after)
        require(destination.read_bytes() == before)
        os.replace(temp, destination)
        host.sync(runtime)
        require(destination.read_bytes() == after)

    try:
        for name in files:
            change(name, old[name], files[name])
        finish()
    except BaseException:
        # Publication is the commit point. Never withdraw a possibly armed reader.
        if not os.path.lexists(authority):
            for name in reversed(files):
                if (runtime / name).read_bytes() != old[name]:
                    try:
                        change(name, files[name], old[name])
                    except Exception:
                        # A rename can complete even if its caller sees an error.
                        lock.check()
                        require((runtime / name).read_bytes() == old[name])
                        host.sync(runtime)
            require(all((runtime / k).read_bytes() == v for k,v in old.items()))
        raise


def rearm(key, pair_js):
    os.umask(0o077)
    root = Path('/var/lib/sabalan-blue-green')
    for directory in (root, *root.parents):
        checked(directory, True)
    folder = root / NEXT
    staged = snapshot(folder)
    require(digest(staged) == AFTER and digest(snapshot(root / PRIOR)) == BEFORE)
    sys.path.insert(0, str(folder / 'deploy/scripts'))
    import erp_native_release as release
    import erp_release_operator as operator
    from native_advisory import InheritedHost
    host, lock = release.observer(), InheritedHost()
    pin, directory, pid, status = operator.observe(host, lock)
    require(status == 'READY_UNARMED' and host.pin_digest(pin) == OLD)
    policy = host.edge_policy()
    require(policy['observer'] == PRIOR and policy['observerSha256'] == BEFORE)
    epoch = root / ('qualification-' + policy['bootstrap'])
    operator.reviewed(host, epoch / 'approved-reader-47fa17c1b8c54ba9.json', PREVIOUS)
    receipt = epoch / 'approved-reader-d139480a77c299a1.json'
    require(not os.path.lexists(receipt))
    policy.update(observer=NEXT, observerSha256=AFTER)
    approval = dict(edge=policy['operations'], operations=NEXT, observerTreeSha256=AFTER)
    require(host.pin_digest(approval) == APPROVAL)
    files = {name: staged['deploy/scripts/'+name] for name in ('native_postgres.py','same-release-host.py')}
    files['erp-edge.json'] = host.owner.encode(policy)
    future = deepcopy(pin)
    for name,data in files.items():
        future['release']['host'][name] = hashlib.sha256(data).hexdigest()
    future['release']['erpEdge']['policySha256'] = host.pin_digest(policy)
    host.verify_review(future, NEW)
    authority = host.authority_file(operator.STATE, future)
    require(not os.path.lexists(authority))
    pair = json.loads(subprocess.check_output(['/usr/bin/node','--input-type=module','-','primary'],
                                             input=pair_js, timeout=40))
    request = dict(action='rearm-reader-d139480a77c299a1', nonce=secrets.token_hex(32),
                   before=OLD, after=NEW, receipt=APPROVAL, tree=AFTER, pair=pair)
    print(json.dumps(request, separators=(',', ':')), flush=True)
    signal.alarm(40)
    raw = sys.stdin.buffer.readline(8192)
    signal.alarm(0)
    ticket = json.loads(raw)
    verify(key, request, ticket)
    require(operator.observe(host, lock) == (pin, directory, pid, status))
    lock.check()
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    archive = root / ('reader-before-' + NEXT)
    archive.mkdir(mode=0o700)
    host.sync(root)
    operator.exclusive(host, archive / 'approval.signed', raw)
    operator.exclusive(host, receipt, host.owner.encode(approval))

    def finish():
        for _ in range(2):
            require(operator.observe(host, lock) == (future, directory, pid, status))
        verify(key, request, ticket)
        lock.check()
        host.publish(authority, future)
        require(operator.observe(host, lock) == (future, directory, pid, 'ARMED'))
        release.enrollment('preview', policy['bootstrap'])
        operator.arm(host, lock, future['release']['erpEdge']['head'], verify_only=True, previous=future)

    replace_files(host, operator, lock, archive, files, authority, finish)
