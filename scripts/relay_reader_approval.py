"""Forward only public statements over two pinned, independent SSH sessions."""
import base64
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent


def source(name):
    return (HERE / name).read_text(encoding='utf8').replace('\r\n', '\n')


def encode(value):
    return base64.b64encode(value.encode()).decode()


def program():
    return source('stage_recovery_reader.py').split("if __name__ ==")[0] + '\n' + '\n'.join(
        line for line in source('rearm_recovery_reader.py').splitlines()
        if not line.startswith('from stage_recovery_reader import '))


def witness():
    pair = 'data:text/javascript;base64,' + encode(source('verify-recovered-pair.mjs'))
    return source('reader-witness.mjs').replace('./verify-recovered-pair.mjs', pair)


def relay():
    ssh = ['ssh', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes','-oConnectTimeout=12']
    # Read the program on the first line. The second line is the authenticated response.
    launch = """exec /usr/bin/python3 -IB -c 'import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))' check"""
    command = 'set -eu; cd /opt/sabalanerp; exec 9<.deploy-state/deployment.lock; flock -xn 9; ' + launch
    js = encode(witness() + '\nawait issue();')
    node = """exec /usr/bin/node --input-type=module -e 'await import("data:text/javascript;base64,"+process.argv[1])' """
    with subprocess.Popen(ssh + ['sabalan-backup', node + js], stdin=-1, stdout=-1, stderr=-1) as backup:
        key = backup.stdout.readline(100).strip().decode()
        if len(base64.b64decode(key, validate=True)) != 44:
            raise RuntimeError('WITNESS_UNAVAILABLE')
        with subprocess.Popen(ssh + ['sabalan-prod', command], stdin=-1, stdout=-1) as primary:
            code = program() + f"\nrearm({key!r},base64.b64decode('{encode(source('verify-recovered-pair.mjs'))}'))"
            primary.stdin.write(encode(code).encode() + b'\n')
            primary.stdin.flush()
            request = primary.stdout.readline(8192)
            if json.loads(request)['action'] != 'rearm-reader-d139480a77c299a1':
                raise RuntimeError('REQUEST_HOLD')
            response, _ = backup.communicate(request, timeout=35)
            if backup.returncode or len(response) >= 8192 or json.loads(response)['key'] != key:
                raise RuntimeError('WITNESS_HOLD')
            out, _ = primary.communicate(response, timeout=200)
            print(out.decode())
            if primary.returncode or not out.startswith(b'ARMED '):
                raise RuntimeError('CHECK_DURABLE_STATE')


if __name__ == '__main__':
    relay()
