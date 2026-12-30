"""Measure the candidate Compose graph without creating or changing any service."""
import hashlib
import json
import os
import re
import subprocess

from erp_native_release import observer
from erp_release_operator import ROOT, ENV_FILE, require
from erp_sms_lease import _unique
from native_source import _docker
from native_postgres_transport import pinned_overlays


def _release_performance(*, session, identity, worker, measured, stopped):
    # The first installation had no protected pointer at deployment-prepared.
    # Measure only the read-only mount already observed on the enrolled reader.
    # This never authorizes a carrier or supplies an overlay to a launcher.
    stopped()
    plan = session['maintenanceImages']['content']
    commit = session['targetCommit']
    previous = session['rollbackReleaseSet']
    backend = session['controlImage']
    frontend = plan['images']['frontend']
    require(session['phase'] == 'RELEASE_STARTED' and session['bootstrap'] is False
            and re.fullmatch('[a-f0-9]{40}', commit) and commit == plan['applicationCommit']
            and not previous.get('clamav') and 'preservedClamav' not in session
            and backend == plan['images']['backend']['image'] != previous['backend'])
    source = '/var/lib/sabalanerp/biometric-registry'
    target = '/run/sabalan-biometric-registry'
    key = 'BIOMETRIC_WORKSTATION_REGISTRY_DIR'
    host = observer()
    files = pinned_overlays()
    settings = host.file_digest(ENV_FILE)

    def verify():
        stopped()
        require(host.file_digest(ENV_FILE) == settings and pinned_overlays() == files)
        projection = ('[{{json .Id}},{{json .Image}},{{json .State.Status}},{{json .Mounts}}'
                      '{{range .Config.Env}}{{if eq (index (split . "=") 0) "' + key + '"}},{{json .}}{{end}}{{end}}]')
        raw = _docker('inspect', '--type=container', '--format', projection, worker)
        require(0 < len(raw) <= 65536)
        cid, image, state, mounts, setting = json.loads(raw, object_pairs_hook=_unique)
        require((cid, image, state, setting) == (worker, previous['backend'], 'created', key + '=' + target))
        mount, = [m for m in mounts if m.get('Source') == source or m['Destination'] == target
                  or m['Destination'].startswith(target + '/') or target.startswith(m['Destination'] + '/')]
        require(mount['Source'] == source and mount['Destination'] == target and mount['Type'] == 'bind'
                and mount['RW'] is False and mount['Propagation'] == 'rprivate')
        return raw

    def git(*args):
        return subprocess.run(['/usr/bin/git', '--no-replace-objects', *args], cwd=ROOT, timeout=15,
            env=dict(PATH='/usr/bin:/bin', GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='', GIT_TERMINAL_PROMPT='0'),
            stdin=subprocess.DEVNULL, capture_output=True, check=True).stdout

    before = verify()
    require(git('rev-parse', commit + '^{tree}').decode().strip() == plan['applicationTree'])
    base = git('show', commit + ':docker-compose.prod.yml')
    require(0 < len(base) <= 1024**2)
    values = dict(PERFORMANCE_RELEASE_SCHEMA_HASH=measured['schemaHash'],
                  PERFORMANCE_RELEASE_POLICY_HASH=measured['policyHash'])
    env = dict(PATH='/usr/bin:/bin', APP_COMMIT=commit, DEPLOYMENT_RELEASE_ID=session['releaseId'],
               DEPLOYMENT_RUNTIME_RELEASE_ID='', DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only',
               DEPLOYMENT_BACKEND_IMAGE=backend, DEPLOYMENT_FRONTEND_IMAGE=frontend['image'],
               DEPLOYMENT_BROWSER_BUILD_ID=frontend['browser']['id'], DEPLOYMENT_INQUIRY_IMAGE='',
               DEPLOYMENT_NGINX_IMAGE=previous['nginx'], DEPLOYMENT_POSTGRES_IMAGE=previous['postgres'],
               PERFORMANCE_RELEASE_COMMIT=commit, PERFORMANCE_RELEASE_SOURCE_HASH=plan['applicationSourceHash'],
               PERFORMANCE_RELEASE_BACKEND_IMAGE=backend, PERFORMANCE_RELEASE_FRONTEND_IMAGE=frontend['image'],
               PERFORMANCE_RELEASE_INQUIRY_IMAGE='', SABALAN_POSTGRES_SOCKET_GID=str(identity['socketGid']),
               PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH='', PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH='',
               COMPOSE_PROFILES='', COMPOSE_PROJECT_NAME='sabalanerp', **values)
    binding = dict(services=dict(backend=dict(image=backend, environment={key: target}, volumes=[
        dict(type='bind', source=source, target=target, read_only=True,
             bind=dict(create_host_path=False, propagation='rprivate'))])))
    # Both inputs remain private. Explicit project directory preserves relative
    # paths when Compose reads the pinned Git blob from the anonymous descriptor.
    fd = os.memfd_create('release-compose', os.MFD_CLOEXEC)
    try:
        require(os.write(fd, base) == len(base))
        os.lseek(fd, 0, os.SEEK_SET)
        args = ['/usr/bin/docker', '--host=unix:///var/run/docker.sock', 'compose',
                '--project-directory', str(ROOT), '--env-file', str(ENV_FILE),
                '-f', f'/proc/{os.getpid()}/fd/{fd}', '-f', files[0], '-f', files[1], '-f', '-', 'config']
        yaml = subprocess.run(args, cwd=ROOT, input=json.dumps(binding).encode(), env=env, timeout=30,
                              capture_output=True, check=True).stdout
        require(0 < len(yaml) <= 16 * 1024**2 and yaml.endswith(b'\n'))
        normalized = b'\n'.join(line for line in yaml.split(b'\n')
                                 if not re.search(rb'PERFORMANCE_(RUNTIME|RELEASE)_INFRASTRUCTURE_HASH:', line))
        digest = hashlib.sha256(normalized).hexdigest()
    finally:
        os.close(fd)
    require(verify() == before)
    return dict(values, PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH=digest, PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH=digest)
