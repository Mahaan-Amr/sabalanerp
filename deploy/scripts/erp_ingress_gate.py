"""Use the actual private nginx listener for native maintenance gates."""
import json, os, re, stat, subprocess, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from native_advisory import InheritedHost
from native_provision import _write
import native_postgres as pg
STATE = Path('/opt/sabalanerp/.deploy-state')
COORD = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data')
from docker_engine_controller import require

guard = InheritedHost()
_, check, operation, mode, nginx, image = sys.argv
require(check == 'check' and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}', operation)
        and mode in ('RELEASE','ROLLBACK','PREVIOUS_UNCHANGED')
        and re.fullmatch('[a-f0-9]{64}', nginx)
        and re.fullmatch('sha256:[a-f0-9]{64}', image))

session = STATE.parent/'reports/deploy/active-deployment-session.json'
from erp_native_release import observer
observer().trusted(session)
bound = json.loads(session.read_bytes())
require(bound['deploymentId'] == operation and image == bound['rollbackReleaseSet']['nginx'])
def observe():
    guard.check()
    row, = json.loads(subprocess.check_output(
        ['/usr/bin/docker','inspect','--type=container','sabalanerp-nginx-1'],timeout=10))
    labels, state = row['Config']['Labels'], row['State']
    require(row['Id']==nginx and row['Image']==image and state['Running']
            and not state['Restarting'] and state['Health']['Status']=='healthy'
            and state['Pid']>1 and labels['com.docker.compose.project']=='sabalanerp'
            and labels['com.docker.compose.service']=='nginx'
            and any(m['Destination']=='/app/recovery-coordination' and m['Source']==str(COORD)
                    for m in row['Mounts']))
    return state['StartedAt'], state['Pid'], row['RestartCount']

start = observe()
prefix = 'ingress-' + operation + '-' + mode + '-' + nginx
for extension, data in (
    ('.hosts', b'127.0.0.1 localhost nginx\n::1 localhost ip6-localhost\n'),
    ('.yml', ('services:\n  deployment:\n    networks: !reset []\n    network_mode: container:'+nginx+'\n').encode())):
    path = STATE/(prefix+extension)
    if not os.path.lexists(path):
        _write(path,data,0o400)
    pg.owned(path,stat.S_ISREG,0o400)
    require(path.read_bytes()==data)
require(observe()==start)
print(':'.join(map(str,start)))
