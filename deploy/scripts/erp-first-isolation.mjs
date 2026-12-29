import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {sha} from './qualified-erp-artifacts.mjs';
import {journalSources} from './erp-first-pair.mjs';

const cwd=fileURLToPath(new URL('.',import.meta.url));
const read=(name,encoding)=>fs.readFileSync(new URL(name,import.meta.url),encoding);
const host=`set -eu
cd /opt/sabalanerp
exec 9<.deploy-state/deployment.lock
flock -n 9
test "$(git rev-parse HEAD)" = c7cc8358d2a742f1d1623508d14060eabdbc0585
node /opt/sabalanerp-storage-79566b5332b93e4101109b2c8625528a3c213454/scripts/deployment-storage.mjs --engine-idle /opt/sabalanerp
test ! -e reports/deploy/active-deployment-session.json
umask 077
export PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C HOME=/root
op=/var/lib/sabalan-blue-green/operator-b06c61cdbe56848e02badf431878686dd5a68ebf
test "$(git -C "$op" rev-parse HEAD)" = b06c61cdbe56848e02badf431878686dd5a68ebf
test -z "$(git -C "$op" status --porcelain --untracked-files=all)"
test ! -e .deploy-state/erp-blue-green
test ! -L .deploy-state/erp-blue-green
test ! -e .deploy-state/system-recovery-backup-active.json
/usr/bin/systemd-run --quiet --wait --pipe --collect --service-type=exec -p DynamicUser=yes -p PrivateIPC=yes -p 'TemporaryFileSystem=/etc:ro' -p 'InaccessiblePaths=-/dev/mqueue -/dev/hugepages -/dev/shm' -p ProtectKernelLogs=yes -p ProtectClock=yes -p PrivateNetwork=yes -p PrivateDevices=yes -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes -p ProtectProc=invisible -p ProtectKernelTunables=yes -p ProtectControlGroups=yes -p RestrictNamespaces=yes -p CapabilityBoundingSet= -p UMask=0077 -p MemoryMax=128M -p TasksMax=24 -p CPUQuota=40% -p RuntimeMaxSec=45 -p TimeoutStopSec=3 -p LimitCORE=0 -p 'SystemCallFilter=~@network-io @mount @privileged @raw-io io_uring_setup io_uring_enter io_uring_register' -p SystemCallErrorNumber=EPERM -p 'TemporaryFileSystem=/run:rw,nodev,noexec,nosuid,size=12M,mode=1777' -p 'InaccessiblePaths=/opt /srv /var /tmp /mnt /media' /usr/bin/python3 -IB -
test .deploy-state/deployment.lock -ef /proc/self/fd/9`;

export function confinedJournal(pair,blue,green,source) {
  assert.deepEqual(blue,green);
  const files=Object.fromEntries(journalSources(source));
  for(const name of ['erp-first-confined.mjs','erp-first-effects.mjs']) files[name]=read(name,'base64');
  const payload=Buffer.from(JSON.stringify({pair,files,blue,green})).toString('base64');
  assert.ok(payload.length<2**21);
  const program=read('erp_first_confined.py','utf8');
  const input=program+"\nexecute('"+payload+"')\n";
  let raw;
  try {
    raw=execFileSync('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
      '-o','ConnectTimeout=15','sabalan-prod',host],{cwd,input,encoding:'utf8',stdio:'pipe',
        timeout:60000,maxBuffer:16384});
  } catch(error) {
    const code=String(error.stderr).match(/ERP_CONFINED_[A-Z_]+_[0-9]+/);
    const frames=[...String(error.stderr).matchAll(/File "<stdin>", line ([0-9]+)/g)].map(m=>m[1]);
    console.error(code?.[0]??'ERP_CONFINED_HOST_FAILURE',error.status,frames.join('/'));
    throw Error('ERP_FIRST_CONFINED_INCONCLUSIVE');
  }
  const value=JSON.parse(raw);
  assert.equal(value.format,'sabalan-private-file-effects/v2');
  assert.deepEqual(value.lostResponses,['promote','return']);
  assert.equal(value.receiptStore,'sqlite-tmpfs');
  assert.match(value.privateCommitSha256,/^[a-f0-9]{64}$/);
  assert.equal(value.productionAdmission,false);
  assert.equal(value.network,'socket-denied');
  assert.equal(value.storage,'private-tmpfs');
  assert.equal(value.provider,'file-only');
  assert.equal(value.database,'file-adapter');
  assert.equal(value.writeBoundary,'landlock-per-phase');
  assert.match(value.preservedSha256,/^[a-f0-9]{64}$/);
  assert.equal(value.heads.length,3);
  assert.equal(new Set(value.heads).size,3);
  for(const head of value.heads) assert.match(head,/^[a-f0-9]{64}$/);
  assert.deepEqual(value.result,{attempts:1,receipts:1,status:'SENT',head:value.heads[1],productionAdmission:false});
  return {...value,programSha256:sha(program),inputSha256:sha(payload),
    moduleHashes:Object.fromEntries(Object.entries(blue).map(([name,module])=>[name,sha(module)]))};
}
