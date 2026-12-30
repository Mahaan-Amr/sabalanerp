"""Private backup-side child of the independent installation reviewer."""
import json
import os
import re
import resource
import signal
import stat
import subprocess
import sys
import time

from erp_sms_custody import _storage_lock
from independent_drill_restore import DOCKER, IMAGE, KEY, KEY_PIN, SAFE, docker, private_file, require, sha


WORKER = r"""'use strict';

// Inline Node payload for the isolated backup owner only. The wrapper pins
// the image and key, disables networking and logs, and owns both binary pipes.
const fs = require('node:fs');
const crypto = require('node:crypto');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function check(ok) { if (!ok) throw new Error(); }

const registry = process.argv.length === 2 && process.argv[1] === 'registry';
function checkIsolation() {
  check(process.platform === 'linux' && process.geteuid() === 0 && (registry || process.argv.length === 1));
  const tmp = fs.lstatSync('/tmp');
  const key = fs.lstatSync('/key.pem');
  check(tmp.isDirectory() && tmp.uid === 0 && (tmp.mode & 0o7777) === 0o700 &&
    fs.statfsSync('/tmp').type === 0x01021994 && key.isFile() && key.uid === 0 && key.nlink === 1 &&
    (key.mode & 0o7777) === 0o400 && key.size > 0 && key.size <= 65536);
  const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\n').map(line => line.split(' '));
  for (const [target, mode] of [['/tmp', 'rw'], ['/key.pem', 'ro']]) {
    const matches = mounts.filter(fields => fields[4] === target);
    check(matches.length === 1 && matches[0][5].split(',').includes(mode));
  }
  check(!mounts.some(fields => fields[4].startsWith('/tmp/')));
}

function checkEnvelope(bytes) {
  check(bytes.length > 28 && bytes.subarray(0, 8).equals(Buffer.from('SABREC01')));
  const size = bytes.readUInt32BE(8);
  check(size > 0 && size <= 16384 && bytes.length > size + 28 && bytes.length - size - 28 <= 529096);
  const header = JSON.parse(bytes.subarray(12, 12 + size).toString('utf8'));
  check(header.format === 'sabalan-recovery' && header.version === 2 && header.cipher === 'aes-256-gcm' &&
    header.keyWrapping === 'multi-recipient-v1' && Array.isArray(header.recipients) && header.recipients.length === 2);
  const [local, remote] = header.recipients;
  check(local.keyId === 'local-rollback' && local.algorithm === 'scrypt-aes-256-gcm' &&
    remote.keyId === 'remote-recovery' && remote.algorithm === 'rsa-oaep-sha256');
}

function checkMember(bytes, definitionSha256) {
  const end = bytes.indexOf(10);
  check(end > 0 && end < 4096);
  const definition = bytes.subarray(end + 1);
  check(definition.length > 1 && definition.length <= 525000 && definition.at(-1) === 10 &&
    sha(definition) === definitionSha256);
  const binding = JSON.parse(bytes.subarray(0, end).toString('utf8'));
  const saved = JSON.parse(definition.toString('utf8'));
  const { deploymentId, releaseId, targetCommit, inventorySha256, containerId, image, activeClaimSha256 } = binding;
  const expected = { format: 'sabalan-erp-worker-recovery/v1', deploymentId, releaseId, targetCommit,
    inventorySha256, containerId, image, activeClaimSha256, definitionSha256 };
  check(bytes.subarray(0, end + 1).equals(Buffer.from(JSON.stringify(expected) + '\n')) &&
    typeof releaseId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(releaseId) &&
    deploymentId === 'deploy-' + releaseId && typeof targetCommit === 'string' && /^[a-f0-9]{40}$/.test(targetCommit) &&
    [inventorySha256, containerId, activeClaimSha256].every(digest) &&
    typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image));
  // The definition belongs to the previous release, not the installation.
  check(saved.format === 'sabalan-erp-worker-definition/v1' && saved.deploymentId === deploymentId &&
    saved.inventorySha256 === inventorySha256 && saved.activeClaimSha256 === activeClaimSha256 &&
    saved.identity.containerId === containerId && saved.identity.imageId === image &&
    saved.config.Image === image && Array.isArray(saved.config.Env) && Array.isArray(saved.mounts) &&
    saved.hostConfig && typeof saved.hostConfig === 'object' && !Array.isArray(saved.hostConfig) &&
    digest(saved.snapshotSha256) && digest(saved.environmentBindSha256) &&
    typeof saved.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(saved.sourceCommit) &&
    typeof saved.releaseId === 'string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12,16}-release$/.test(saved.releaseId) &&
    definition.equals(Buffer.from(JSON.stringify(saved) + '\n')));
}

// The registry plaintext and transport keys never leave the isolated image.
function registryMeasurement(bytes, expected) {
  const end = bytes.indexOf(10);
  check(end > 0 && end < 4096);
  const binding = bytes.subarray(0,end);
  const member = bytes.subarray(end+1);
  check(member.length > 1 && member.length <= 525000 && sha(member) === expected);
  const {deploymentId,actor,operationId,releaseId} = JSON.parse(binding);
  check(digest(operationId) && deploymentId === 'deploy-'+releaseId && typeof actor === 'string' &&
    actor.length > 0 && binding.equals(Buffer.from(JSON.stringify({deploymentId,actor,operationId,releaseId,
      action:'initialize',previous:null,phase:'initial'}))));
  const {schema,base} = JSON.parse(member);
  check(schema === 'sabalan-biometric-registry/v1' && base && typeof base === 'object' &&
    !Array.isArray(base) && Object.keys(base).length && member.equals(Buffer.from(JSON.stringify({schema,base,entries:{}}))));
  return Buffer.from(sha(binding)+sha(member),'ascii');
}

async function main() {
  process.umask(0o077);
  checkIsolation();
  const { decryptRecoveryArchive } = require('/app/dist/services/recoveryCrypto.js');
  const frame = Buffer.alloc(128 + 600000);
  let length = 0, plaintext, pem;
  try {
    for await (const chunk of process.stdin) {
      check(Buffer.isBuffer(chunk) && length + chunk.length <= frame.length);
      length += chunk.copy(frame, length);
    }
    check(length > 128);
    const reference = frame.toString('latin1', 0, 64);
    const definitionSha256 = frame.toString('latin1', 64, 128);
    const ciphertext = frame.subarray(128, length);
    check(digest(reference) && digest(definitionSha256) && sha(ciphertext) === reference);
    checkEnvelope(ciphertext);
    const dir = fs.mkdtempSync('/tmp/worker-');
    try {
      const source = dir + '/member.sabrec';
      const output = dir + '/member.bin';
      fs.writeFileSync(source, ciphertext, {flag: 'wx', mode: 0o600});
      pem = fs.readFileSync('/key.pem');
      const key = crypto.createPrivateKey(pem);
      pem.fill(0);
      check(key.asymmetricKeyType === 'rsa');
      // The pinned CommonJS implementation passes this KeyObject directly
      // to privateDecrypt. It cannot be used as a local scrypt password.
      await decryptRecoveryArchive(source, output, key, reference);
      const stat = fs.lstatSync(output);
      check(stat.isFile() && stat.nlink === 1 && stat.uid === 0 && (stat.mode & 0o077) === 0 &&
        stat.size > 0 && stat.size <= 529096);
      plaintext = fs.readFileSync(output);
      if (registry) {
        const measurement = registryMeasurement(plaintext, definitionSha256);
        plaintext.fill(0);
        plaintext = measurement;
      } else checkMember(plaintext, definitionSha256);
    } finally {
      fs.rmSync(dir, {recursive: true, force: true});
    }
    await new Promise((resolve, reject) => {
      process.stdout.once('error', reject);
      process.stdout.write(plaintext, error => error ? reject(error) : resolve());
    });
  } finally {
    pem?.fill(0);
    plaintext?.fill(0);
    frame.fill(0);
  }
}

main().catch(() => { process.exitCode = 1; });
"""


def _key_pin():
    before = KEY.lstat()
    require(KEY.resolve(strict=True) == KEY and 0 < private_file(KEY, {0o400}) <= 65536
            and sha(KEY.read_bytes()) == KEY_PIN)
    after = KEY.lstat()
    require(os.path.samestat(before, after) and before.st_ctime_ns == after.st_ctime_ns)
    return after.st_dev, after.st_ino, after.st_ctime_ns


def _dispose(cid):
    # As in the independent restore owner, retain the inherited lock during
    # daemon outages. Only address the full ID returned by our own create.
    removal_requested = False
    while True:
        try:
            if removal_requested:
                # A lost rm reply is ambiguous. A successful Engine census
                # includes stopped containers too. Never infer absence from
                # a failed inspect, a timeout or a missing client process.
                listed = docker("container", "ls", "--all", "--quiet", "--no-trunc", "--filter", f"id={cid}")
                if not listed:
                    return
                if listed != cid:
                    time.sleep(1)
                    continue
            state = docker("inspect", "--type=container", "--format", "{{.State.Status}}", cid)
            if state in ("exited", "created", "dead"):
                removal_requested = True
                if docker("rm", cid) == cid:
                    return
            elif state == "running":
                docker("kill", cid)
        except (OSError, subprocess.SubprocessError):
            pass
        time.sleep(1)


def _read_worker():
    _read_member(False)


def _measure_registry():
    _read_member(True)


def _read_member(registry):
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.argv[0] == "-c")
    for fd in (0, 1):
        mode = os.fstat(fd).st_mode
        require(stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    held = _storage_lock(9)
    frame = sys.stdin.buffer.read(600129)
    require(128 < len(frame) <= 600128 and re.fullmatch(b"[a-f0-9]{128}", frame[:128])
            and sha(frame[128:]).encode() == frame[:64])
    key = _key_pin()
    for sig in (signal.SIGINT, signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.SIG_IGN)
    cid = docker("create", "-i", "--network=none", "--read-only", "--pull=never",
                 "--log-driver=none", "--ulimit=core=0", "--security-opt=no-new-privileges",
                 "--cap-drop=ALL", "--user=0:0", "--workdir=/app", "--entrypoint=/usr/local/bin/node",
                 "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=4m,mode=0700", "--restart=no",
                 "--pids-limit=32", "--memory=256m", "--memory-swap=256m",
                 "--mount", f"type=bind,src={KEY},dst=/key.pem,readonly", IMAGE, "-e", WORKER, *(["registry"] if registry else []))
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
        result = subprocess.run([*DOCKER, "start", "-ai", cid], input=frame, env=SAFE, check=True,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
        require(docker("inspect", "--type=container", "--format",
                       "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}", cid) == "exited 0 false")
    finally:
        _dispose(cid)
    require(_storage_lock(9) == held and _key_pin() == key and 1 < len(result.stdout) <= 529096)
    if registry:
        require(re.fullmatch(b"[a-f0-9]{128}", result.stdout) and result.stdout[64:] == frame[64:128])
    require(sys.stdout.buffer.write(result.stdout) == len(result.stdout))
    sys.stdout.buffer.flush()
