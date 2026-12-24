"""Foreground WSL liveness only. No deployment, mounts or lock authority."""
import hashlib
import json
import os
from pathlib import Path
import re
import select
import stat
import sys
import time

ROOT=Path('/srv/sabalanerp-qa/interrupted-9a9b')
BOOT='0995811f-5f0e-41fd-aad9-a15497fe318a'


def check(ok):
    if not ok:
        raise RuntimeError('guardian')


def identity():
    check(Path('/proc/sys/kernel/random/boot_id').read_text().strip()==BOOT)
    p=Path('/proc/1')
    return dict(boot=BOOT, initBirth=(p/'stat').read_text().rsplit(')',1)[1].split()[19],
                pidNamespace=(p/'ns/pid').stat().st_ino, initMount=os.readlink(p/'ns/mnt'),
                initNet=os.readlink(p/'ns/net'),initExe=os.readlink(p/'exe'))


def publish(name,row,replace=False):
    data=json.dumps(row,sort_keys=True,separators=(',',':')).encode()+b'\n'
    tmp=ROOT/(name+'.pending' if replace else name)
    with tmp.open('xb') as f:
        os.fchmod(f.fileno(),0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    if replace:
        os.replace(tmp,ROOT/name)
    fd=os.open(ROOT,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return hashlib.sha256(data).hexdigest()


def custody():
    folder=ROOT/'once'
    if not folder.exists():
        return 'pending'
    try:
        if os.path.lexists(folder/'hold.json') or os.path.lexists(folder/'engine-exit.json'):
            return 'hold'
        data=(folder/'accepted.json').read_bytes()
        row=json.loads(data)
        p=Path('/proc',str(row['pid']))
        check((p/'stat').read_text().rsplit(')',1)[1].split()[19]==row['birth'])
        check(hashlib.sha256((p/'cmdline').read_bytes()).hexdigest()==row['command'])
        check((p/'fd'/str(row['lockFd'])).samefile(ROOT.parent/'edge-generation.lock'))
        check(re.search(r'FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+\S+:1254280 0 EOF',
                        (p/'fdinfo'/str(row['lockFd'])).read_text()))
        return hashlib.sha256(data).hexdigest()
    except Exception:
        return 'hold'


def main():
    os.umask(0o077)
    check(sys.flags.isolated and sys.dont_write_bytecode and os.getuid()==os.geteuid()==0
          and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa')
    file=ROOT/'interrupted_ui_guardian.py'
    for path,mode in ((ROOT,0o700),(file,0o400)):
        st=path.lstat()
        check(path.resolve()==path and st.st_uid==0 and stat.S_IMODE(st.st_mode)==mode)
    token,pin=sys.argv[1:]
    check(re.fullmatch('[a-f0-9]{64}',token) and Path(__file__)==file and file.stat().st_nlink==1
          and hashlib.sha256(file.read_bytes()).hexdigest()==pin)
    me=Path('/proc/self')
    init=identity()
    check((me/'ns/pid').stat().st_ino==init['pidNamespace'])
    check(not any(os.path.lexists(ROOT/name) for name in ('pulse','pulse.pending','interrupted','hold.json')))
    ready=publish('guardian.json',dict(init=init,token=token,operator=pin,pid=os.getpid(),
                  birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                  command=hashlib.sha256((me/'cmdline').read_bytes()).hexdigest(),releaseAdmission=False))
    try:
        seq=0
        last=time.monotonic()
        while True:
            check(select.select([sys.stdin],[],[],12)[0])
            line=sys.stdin.buffer.readline(256).decode('ascii').strip()
            seq+=1
            check(time.monotonic()-last<15 and re.fullmatch(str(seq)+' [a-f0-9]{64}',line))
            last=time.monotonic()
            check(identity()==init and not os.path.lexists(ROOT/'hold.json'))
            publish('pulse',dict(ready=ready,seq=seq,at=time.time_ns()//1000000,challenge=line.split()[1]),True)
            print(line,ready,custody(),flush=True)
    finally:
        publish('interrupted',dict(ready=ready,at=time.time_ns()//1000000))


if __name__=='__main__':
    try:
        main()
    except Exception:
        sys.exit('GUARDIAN_HOLD')
