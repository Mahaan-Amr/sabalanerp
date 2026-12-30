"""Private child of biometric-legacy-archive.mjs. No restore or signing authority."""
import json
import os
import re
import resource
import signal
import stat
import subprocess
import sys

from erp_sms_custody import _storage_lock
from erp_worker_custody import _dispose, _key_pin
from independent_drill_restore import DOCKER, IMAGE, SAFE, KEY, UID, docker, require


# The normal recoveryCrypto helper requires a writable destination. Authenticate
# the identical v2 framing here with Node crypto and discard plaintext in memory.
ARCHIVE = r"""'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

function check(ok) { if (!ok) throw new Error(); }
function bytes(value,length) {
  const b=Buffer.from(value,'base64');
  check(b.length===length && b.toString('base64')===value);
  return b;
}

function openHeader(encoded,privateKey) {
  const h=JSON.parse(encoded);
  check(encoded.equals(Buffer.from(JSON.stringify(h))) && h.format==='sabalan-recovery' &&
    h.version===2 && h.cipher==='aes-256-gcm' && h.keyWrapping==='multi-recipient-v1' &&
    Array.isArray(h.recipients) && h.recipients.length===2);
  const [local,remote]=h.recipients;
  check(local.keyId==='local-rollback' && local.algorithm==='scrypt-aes-256-gcm' &&
    remote.keyId==='remote-recovery' && remote.algorithm==='rsa-oaep-sha256' &&
    privateKey.asymmetricKeyType==='rsa' && privateKey.asymmetricKeyDetails.modulusLength>=2048);
  bytes(local.salt,16); bytes(local.iv,12); bytes(local.tag,16); bytes(local.wrappedKey,32);
  const key=crypto.privateDecrypt({key:privateKey,padding:crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash:'sha256'},bytes(remote.wrappedKey,privateKey.asymmetricKeyDetails.modulusLength/8));
  try {
    const d=crypto.createDecipheriv('aes-256-gcm',key,bytes(h.iv,12),{authTagLength:16});
    d.setAAD(encoded);
    return d;
  } finally { key.fill(0); }
}

async function authenticate(stream,privateKey,expected) {
  const encrypted=crypto.createHash('sha256');
  const plaintext=crypto.createHash('sha256');
  let pending=Buffer.alloc(0),d,length=0;
  function consume(chunk) {
    length+=chunk.length;
    plaintext.update(chunk);
    chunk.fill(0);
  }
  for await (const chunk of stream) {
    encrypted.update(chunk);
    pending=Buffer.concat([pending,chunk]);
    if (!d) {
      if (pending.length<12) continue;
      const end=12+pending.readUInt32BE(8);
      check(pending.subarray(0,8).equals(Buffer.from('SABREC01')) && end>12 && end<=16396);
      if (pending.length<end) continue;
      d=openHeader(pending.subarray(12,end),privateKey);
      pending=pending.subarray(end);
    }
    if (pending.length>16) {
      consume(d.update(pending.subarray(0,-16)));
      pending=pending.subarray(-16);
    }
  }
  check(d && pending.length===16 && length>0);
  d.setAuthTag(pending);
  consume(d.final());
  check(encrypted.digest('hex')===expected);
  return plaintext.digest('hex');
}

async function main() {
  check(process.platform==='linux' && process.geteuid()===0 && process.argv.length===2 &&
    /^[a-f0-9]{64}$/.test(process.argv[1]));
  const key=fs.lstatSync('/key.pem');
  check(key.isFile() && key.uid===0 && key.nlink===1 && (key.mode & 0o7777)===0o400 &&
    key.size>0 && key.size<=65536);
  const mounts=fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\n')
    .map(line=>line.split(' ')).filter(fields=>fields[4]==='/key.pem');
  check(mounts.length===1 && mounts[0][5].split(',').includes('ro'));
  const pem=fs.readFileSync('/key.pem');
  try {
    const k=crypto.createPrivateKey(pem);
    pem.fill(0);
    process.stdout.write(await authenticate(process.stdin,k,process.argv[1]));
  } finally { pem.fill(0); }
}
main().catch(()=>{process.exitCode=1;});
"""


def _measure():
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.argv[0] == "-c" and len(sys.argv) == 3
            and re.fullmatch("[a-f0-9]{64}", sys.argv[2]))
    source = os.fstat(0)
    require(stat.S_ISREG(source.st_mode) and source.st_uid == source.st_gid == UID
            and source.st_nlink == 1 and stat.S_IMODE(source.st_mode) == 0o600
            and source.st_size > 28 and os.lseek(0, 0, os.SEEK_CUR) == 0)
    out = os.fstat(1).st_mode
    require(stat.S_ISSOCK(out) or stat.S_ISFIFO(out))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    held = _storage_lock(9)
    key = _key_pin()
    for sig in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.SIG_IGN)
    cid = docker("create", "-i", "--network=none", "--read-only", "--pull=never",
                 "--log-driver=none", "--ulimit=core=0", "--security-opt=no-new-privileges",
                 "--cap-drop=ALL", "--user=0:0", "--workdir=/app", "--entrypoint=/usr/local/bin/node",
                 "--restart=no", "--pids-limit=32", "--memory=256m", "--memory-swap=256m",
                 "--mount", f"type=bind,src={KEY},dst=/key.pem,readonly", IMAGE, "-e", ARCHIVE, sys.argv[2])
    require(re.fullmatch("[a-f0-9]{64}", cid))
    try:
        info, = json.loads(docker("inspect", "--type=container", cid))
        host = info["HostConfig"]
        mount, = info["Mounts"]
        require(info["Id"] == cid and info["Image"] == IMAGE and info["State"]["Status"] == "created"
                and host["NetworkMode"] == "none" and host["ReadonlyRootfs"] and not host["Privileged"]
                and host["LogConfig"]["Type"] == "none" and mount["Type"] == "bind"
                and mount["Source"] == str(KEY) and mount["Destination"] == "/key.pem" and not mount["RW"]
                and _key_pin() == key and _storage_lock(9) == held)
        result = subprocess.run([*DOCKER, "start", "-ai", cid], stdin=0, env=SAFE, check=True,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=120)
        require(docker("inspect", "--type=container", "--format",
                       "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}", cid) == "exited 0 false")
    finally:
        _dispose(cid)
    after = os.fstat(0)
    require(os.path.samestat(source, after) and source.st_ctime_ns == after.st_ctime_ns
            and source.st_size == after.st_size == os.lseek(0, 0, os.SEEK_CUR)
            and _storage_lock(9) == held and _key_pin() == key and re.fullmatch(b"[a-f0-9]{64}", result.stdout))
    require(sys.stdout.buffer.write(result.stdout) == 64)
    sys.stdout.buffer.flush()
