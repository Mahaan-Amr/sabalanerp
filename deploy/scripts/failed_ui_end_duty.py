"""Only the two original 9a9b idle custodians. No retry, handoff or closure authority."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import runpy
import select
import signal
import stat
import sys
import time

BASE = Path('/srv/sabalanerp-qa/ui-9a9bac9b5b2740488a7a0c3dcd03832f')
IN = BASE/'end-duty-review'
CLOSURE = BASE/'failed-closure-review/failed_ui_closure.py'
PIN = '5307498ec7c3e1731a49082b848e8e18ef7f1824e86df1175e45bed21a4d7512'
HOLD = BASE/'synthetic/fd9/hold.py'
TARGETS = {
    'anchor': (418646, 3447168, 418643,
               '3d396ee8ec50c0196adba4ba32df9b67ba2f7948b25e5911bf04786f545cd8d4',
               '1fe5a54d45cef6fae74b0fefc371d3884bf85e4366e7e2e0ff63b22dbe73d57c'),
    'holder': (155881, 2872890, 155880,
               'a419840d43cc2212ed92fab47e0e0c029c1da6c72577c8bf678f170d34919d70',
               '833f207dcf0ba467f36b92adab4d6a4381127c1e52c93fdbdf20bb41fc13e2c8')
}
STATE = Path('/opt/sabalanerp/.deploy-state')
COORD = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data')
LOCKS = {401362: STATE/'deployment.lock', 528372: COORD/'deployment-runtime-control.lock'}
OUTER = [4026532848,4026531833,4026532850]
INNER = [4026532939,4026532866,4026532850]
ANCHOR = [4026533176,4026532866,4026532850]
ANCHOR_INFO = 'c841cff3e8c229cd866fe60b55470b4eabde0d827b6860d9055ecf933dbec6f7'
ANCHOR_VIEWS = {1678:'/usr/local/bin',1694:'/opt/sabalanerp',1695:'/var/lib/docker',
                1823:'/opt/sabalan-edge-5dfbcca6',1769:'/opt/sabalan-edge-a4a703b8'}
PROC = Path('/proc')
ME = PROC/'self'


def require(ok):
    if not ok:
        raise ValueError()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return
    require(False)


def load():
    st = CLOSURE.lstat()
    require(CLOSURE.resolve()==CLOSURE and stat.S_ISREG(st.st_mode) and st.st_uid==0
            and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==0o400 and st.st_dev==os.makedev(8,112))
    data = CLOSURE.read_bytes()
    require(sha(data)==PIN and os.path.samestat(st,CLOSURE.lstat()))
    spec = importlib.util.spec_from_file_location('incident_closure',CLOSURE)
    module = importlib.util.module_from_spec(spec)
    exec(compile(data,str(CLOSURE),'exec'),module.__dict__)
    return module


def ns(p):
    return [(p/'ns'/k).stat().st_ino for k in ('mnt','net','pid')]


def alive(fd):
    require(not select.select([fd],[],[],0)[0])


RETURN_HISTORY = {
    'fd9-owner.json':'88a198b822ae42334a9135f872257302267dae3105cae61295fd53bca96687a1',
    'fd9-post-adoption.json':'e68e118fcef72efe9c3615e305b68d6d5112b945b942202c019a4b2978d97140',
    'fd9-record-ui-two-return.json':'34fe2237efa581cfe5fca87cd97846a7fad56671c43e951a41a96887dc7223f4',
}


def returned(m,refs):
    holder = refs['holder']
    if 'returnedOFD' not in holder:
        return False
    # Historical equality only. Never take a new reference to either lock.
    proof = m.read(IN/'fd9-returned.json',holder['returnedOFD'])
    require(proof['format']=='failed-ui-returned-ofd/v1' and proof['boot']==m.BOOT
            and proof['generation']==m.GEN and proof['history']==RETURN_HISTORY
            and proof['holder']==[155881,2872890,9] and proof['fdinfo']==holder['fds']['9']['info']
            and proof['device']=='7:2' and proof['inode']==401362 and proof['mountId']==1386
            and proof['fdinfo']=='b43038f29c81762cbe329d295b2bc2f2e01273f6210fc3135a85afc51ed745a0'
            and proof['comparison']=='KCMP_FILE' and proof['historicalBooleanReceipts'] is True
            and proof['releaseAdmission'] is False)
    m.yes(proof,'independentReview','sameFD9','borrowerExited','noReopen','continuityVerified')
    m.raw(IN/'fd9-info',proof['fdinfo'])
    # These are the actual preserved Boolean receipts of the earlier comparison.
    # No numeric receipt was issued. A new KCMP borrower would violate the fence.
    def flags(x,key):
        if isinstance(x,dict):
            for k,v in x.items():
                if k==key:
                    yield v
                yield from flags(v,key)
        elif isinstance(x,list):
            for v in x:
                yield from flags(v,key)
    for name,pin in RETURN_HISTORY.items():
        doc = json.loads(m.raw(IN/name,pin,32*1024**2),object_pairs_hook=m.unique)
        if name!='fd9-owner.json':
            key = 'primaryFD9Restored' if name=='fd9-post-adoption.json' else 'sameFD9'
            found = list(flags(doc,key))
            require(found and all(x is True for x in found))
    return True


def returned_info(info):
    require([line.split() for line in info.splitlines()]==[
        [b'pos:',b'0'],[b'flags:',b'02500002'],[b'mnt_id:',b'1386'],[b'ino:',b'401362'],
        b'lock: 1: FLOCK ADVISORY WRITE 0 07:02:401362 0 EOF'.split()])
    mount, = [line.split() for line in (PROC/'155881/mountinfo').read_text().splitlines()
              if line.split()[0]=='1386']
    require(mount[2]=='7:2' and LOCKS[401362].is_relative_to(Path(mount[4])))
    require((PROC/'155881/root'/LOCKS[401362].relative_to('/')).samefile(LOCKS[401362]))


EXECUTABLES = {
    'anchor': str(BASE/'direct-guest/usr/bin/python3.12'),
    'holder': '/usr/bin/python3.12',
}
EXECUTABLE_SHA256 = '665275d9e92ca17f6d04903b20c235ff1071d121c0a920ce1e08b6f234c7091a'


def executable(stage, p):
    # Read the kernel's running executable, never resolve the display path in
    # the caller's root. The two names are stage-specific even on the same inode.
    link = p/'exe'
    expected = EXECUTABLES[stage]
    require(os.readlink(link)==expected)
    with link.open('rb') as binary:
        st = os.fstat(binary.fileno())
        require(stat.S_ISREG(st.st_mode) and (st.st_dev,st.st_ino)==(185,1837)
                and os.path.samestat(st,link.stat()))
        require(hashlib.file_digest(binary,'sha256').hexdigest()==EXECUTABLE_SHA256)
        end = os.fstat(binary.fileno())
        require(os.path.samestat(st,end) and (st.st_size,st.st_mtime_ns,st.st_ctime_ns)==
                (end.st_size,end.st_mtime_ns,end.st_ctime_ns)
                and os.readlink(link)==expected and os.path.samestat(end,link.stat()))


def process(stage, refs, handles):
    pid,birth,ppid,command,source = TARGETS[stage]
    row = refs[stage]
    p,parent = PROC/str(pid),PROC/str(ppid)
    spaces_for_target = ANCHOR if stage=='anchor' else INNER
    for n,path,spaces in ((pid,p,spaces_for_target),(ppid,parent,OUTER)):
        alive(handles[n])
        fields = (path/'stat').read_text().rsplit(')',1)[1].split()
        require(int(fields[19])==birth and path.stat().st_uid==0 and ns(path)==spaces)
        if n==pid:
            require(fields[0]=='S' and int(fields[1])==ppid)
    require((parent/'comm').read_text().strip()==f'Relay({pid})' and os.readlink(parent/'exe')=='/init')
    require(sha((parent/'cmdline').read_bytes())==row['parentCommand'])
    children = [int(x) for task in (parent/'task').iterdir() for x in (task/'children').read_text().split()]
    require(children==[pid])
    executable(stage,p)
    require((p/'comm').read_text().strip()==row['comm'])
    cmd = (p/'cmdline').read_bytes()
    require(sha(cmd)==command and cmd.endswith(b'\0'))
    args = cmd[:-1].split(b'\0')
    if stage=='anchor':
        require(args[2]==b'-c' and sha(args[3])==source)
    else:
        st = HOLD.lstat()
        require(HOLD.resolve()==HOLD and stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1
                and not st.st_mode & 0o077 and sha(HOLD.read_bytes())==source)
    require(row['pid']==pid and row['birth']==birth and row['parent']==ppid
            and row['command']==command and row['source']==source)
    require([task.name for task in (p/'task').iterdir()]==[str(pid)] and not (p/'task'/str(pid)/'children').read_text().strip())
    status = dict(line.split(':',1) for line in (p/'status').read_text().splitlines() if ':' in line)
    require(status['Uid'].split()==['0']*4 and status['Threads'].strip()=='1' and status['TracerPid'].strip()=='0')
    require(status['State'].split()[0]=='S' and (p/'syscall').read_text().split()[0]=='34'
            and (p/'wchan').read_text().strip()=='__do_sys_pause')
    for key,value in dict(SigPnd=0,ShdPnd=0,SigBlk=0,SigIgn=0x1001000,SigCgt=2).items():
        require(int(status[key],16)==value)
    expected = {'0','1','2','7'} | ({'9'} if stage=='holder' else set())
    require(set(row['fds'])==expected=={fd.name for fd in (p/'fd').iterdir()})
    for n in expected:
        fd = p/'fd'/n
        st = fd.stat()
        link = os.readlink(fd)
        info = (p/'fdinfo'/n).read_bytes()
        require(row['fds'][n]==dict(dev=st.st_dev,inode=st.st_ino,link=link,info=sha(info)))
        if n=='9':
            require(link==str(LOCKS[401362]) and st.st_dev==os.makedev(7,2) and st.st_ino==401362)
            if 'returnedOFD' in row:
                returned_info(info)
            else:
                require(re.search(rb'FLOCK\s+ADVISORY\s+WRITE\s+155881\s+07:02:401362 0 EOF\b',info))
        else:
            require(b'lock:' not in info)
            if n=='7':
                require(link in ('/dev/ptmx','/dev/pts/ptmx') and stat.S_ISCHR(st.st_mode) and st.st_rdev==os.makedev(5,2))
            else:
                require(stat.S_ISFIFO(st.st_mode) and link==f'pipe:[{st.st_ino}]')
    alive(handles[ppid])
    alive(handles[pid])


def anchor_review(m,c):
    # The independent post-drain observation is part of the pinned anchor state.
    row = m.read(IN/'anchor-view.json',c['anchorView'])
    require(row['format']=='failed-ui-anchor-view/v1' and row['generation']==m.GEN and row['boot']==m.BOOT
            and row['pid']==418646 and row['birth']==3447168 and row['namespaces']==ANCHOR
            and row['mountinfoSha256']==ANCHOR_INFO and row['releaseAdmission'] is False
            and row['observedAt']<=c['observedAt'] and 0<=m.now()-row['observedAt']<900000)
    m.after_support(row['observedAt'])
    m.yes(row,'independentReview','postDrain','soleTask','noReferences','noPendingTransfers','noSharedPeers')
    m.raw(IN/'anchor-mountinfo',ANCHOR_INFO,16*1024**2)


def anchor_scan(m,rows,pg,handle):
    # Equivalent to closure.scan(rows,pg) while the one known extra view is live.
    alive(handle)
    require(m.mounts()==rows and pg['mountNamespace'] not in (m.MNT,ANCHOR[0]))
    peers = {t.split(':')[1] for line in rows.values() if line.split()[2]=='7:2'
             for t in m.tags(line) if t.startswith('shared:')}
    views,references,members = {m.MNT:rows.values()},set(),[]
    for p in PROC.glob('[0-9]*'):
        try:
            space = (p/'ns/mnt').stat().st_ino
            require((space==ANCHOR[0])==(p.name=='418646'))
            if space==ANCHOR[0]:
                require(ns(p)==ANCHOR and sha((p/'mountinfo').read_bytes())==ANCHOR_INFO)
            if space not in views:
                views[space] = (p/'mountinfo').read_text().splitlines()
            for task in (p/'task').iterdir():
                try:
                    require((task/'ns/mnt').stat().st_ino==space)
                    if space==ANCHOR[0]:
                        members.append((p.name,task.name))
                    for fd in (task/'fd').iterdir():
                        try:
                            if match:=re.fullmatch(r'mnt:\[(\d+)\]',os.readlink(fd)):
                                references.add(int(match[1]))
                        except (FileNotFoundError,ProcessLookupError):
                            require(not os.path.lexists(fd))
                except (FileNotFoundError,ProcessLookupError):
                    require(not task.exists())
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())
    require(members==[('418646','418646')] and pg['mountNamespace'] in views)
    found = []
    for space,lines in views.items():
        if space in (pg['mountNamespace'],ANCHOR[0]):
            pin = ANCHOR_INFO if space==ANCHOR[0] else pg['mountinfoSha256']
            require(sha(('\n'.join(lines)+'\n').encode())==pin)
        for line in lines:
            fields = line.split()
            if ' - nsfs ' in line and (match:=re.fullmatch(r'/?mnt:\[(\d+)\]',fields[3])):
                references.add(int(match[1]))
            if space in (m.MNT,pg['mountNamespace']):
                continue
            require(not fields[4].startswith(str(m.MOUNT))
                    and not any(t.partition(':')[2] in peers for t in m.tags(line)))
            if fields[2]=='7:2':
                require(space==ANCHOR[0])
                found.append((int(fields[0]),fields[4]))
    require(sorted(found)==sorted(ANCHOR_VIEWS.items()) and references<=views.keys()
            and not references.intersection((m.MNT,ANCHOR[0])))
    require(ns(PROC/'418646')==ANCHOR and sha((PROC/'418646/mountinfo').read_bytes())==ANCHOR_INFO)
    alive(handle)


def lock_scan(held,returned_ofd):
    for inode,path in LOCKS.items():
        st = path.lstat()
        require(path.resolve()==path and st.st_dev==os.makedev(7,2) and st.st_ino==inode and st.st_uid==0
                and stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size==0)
    locks = [line for line in (PROC/'locks').read_text().splitlines()
             if re.search(r'\b07:02:(401362|528372)\b',line)]
    if held and not returned_ofd:
        require(len(locks)==1 and re.fullmatch(r'\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+155881\s+07:02:401362 0 EOF',locks[0]))
    else:
        require(not locks)
    owners = []
    for p in PROC.glob('[0-9]*'):
        for task in (p/'task').iterdir():
            for fd in (task/'fd').iterdir():
                try:
                    st = fd.stat()
                except FileNotFoundError:
                    # Only our own transient directory listing descriptor may disappear.
                    require(task.name==p.name==str(os.getpid()) and not os.path.lexists(fd))
                    continue
                if st.st_dev==os.makedev(7,2) and st.st_ino in LOCKS:
                    owners.append((p.name,task.name,fd.name,st.st_ino))
            for line in (task/'maps').read_text().splitlines():
                fields = line.split()
                require(fields[3]!='07:02' or int(fields[4]) not in LOCKS)
    require(owners==([('155881','155881','9',401362)] if held else []))
    for pid in (539172,539206):
        absent(PROC/str(pid))
    for path in (COORD/'deployment-maintenance.json',COORD/'pending-restore.json',
                 COORD/'deployment-lease.json',BASE/'synthetic/reports/active-deployment-session.json',
                 BASE/'synthetic/reports/active-deployment.jsonl',
                 Path('/opt/sabalanerp/reports/deploy/active-deployment-session.json')):
        absent(path)


def evidence(m,row,minimum):
    refs = row['evidence']
    require(len({x['sha256'] for x in refs})==len(refs)>=minimum)
    for ref in refs:
        require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}',ref['name']))
        m.raw(IN/ref['name'],ref['sha256'],32*1024**2)


def review(m,stage,pin,decision,previous):
    g = m.read(IN/(stage+'-decision.json'),pin)
    require(g['format']=='failed-ui-end-duty/v1' and g['action']=='END_'+stage.upper()+'_ONLY'
            and g['generation']==m.GEN and g['boot']==m.BOOT and g['engineId']==m.ENGINE
            and g['custody']==m.CUSTODY and g['freeze']==m.ISSUED_FREEZE and g['closureOperator']==PIN
            and g['previous']==previous and g['signal']=='SIGTERM' and g['pid']==TARGETS[stage][0]
            and g['releaseAdmission'] is g['shutdownAuthorized'] is g['detachAuthorized'] is False
            and g['releaseGeneration'] is g['replay'] is g['apiAdmission'] is g['qualified'] is False)
    m.fresh(g)
    m.digest(g['nonce'])
    m.raw(Path(__file__),g['operatorSha256'],256*1024)
    m.yes(g,'independentReview','exclusiveWindow','twoRecoveryPoints','holdsPreserved','referenceAware',
          'dutyEnded','noPendingWork','noConcurrentChange','termAuthorized','exactTargetOnly','pidfdOnly',
          'finalCheckpointVerified','independentReadback','sourceAndLoopVerified','signalDispositionVerified')
    require(g['fd9ReleaseAuthorized'] is (stage=='holder'))
    for key in ('localSix','capacity','recoveryPoints','drain','accounting'):
        row = m.read(IN/(stage+'-'+key+'.json'),g[key])
        require(row['format']=='end-duty-'+key+'/v1' and row['releaseAdmission'] is False
                and row['generation']==m.GEN and row['stage']==stage and row['target']==g['pid']
                and row['boot']==m.BOOT and row['observedAt']<=g['issuedAt'] and 0<=m.now()-row['observedAt']<900000)
        m.after_support(row['observedAt'])
        m.yes(row,'independentReview','holdsPreserved')
        if key=='localSix':
            m.yes(row,'sixHealthy','unchanged')
        if key=='capacity':
            m.yes(row,'bothHosts','sufficient','referenceAware')
        if key=='recoveryPoints':
            m.yes(row,'twoVerified','offsite','independentReadback')
        if key=='drain':
            m.yes(row,'postgresOnly','allWritersFenced','workersStopped','noPendingTransfers','dutyEnded',
                  'noActiveLease','noIncidentDemand','noPendingWork','allReadersDrained','noOpenOperation')
            require(row['state']==g['state'] and row['postgres']==g['postgres'])
        if key=='accounting':
            if 'returnedOFD' in g:
                require(row['returnedOFD']==g['returnedOFD'] and row['noProcLockRow'] is True)
            require(row['custodians']==g['custodians'] and row['previous']==previous and row['deadline']>=g['deadline']
                    and row['deploymentInode']==401362 and row['runtimeInode']==528372 and row['device']=='7:2'
                    and row['soleOwner']==[155881,9] and row['method'] in ('kernel-reference-census','continuous-provenance'))
            m.yes(row,'allTasks','allNamespaces','allFileTables','queueCoverage','noHiddenReferences',
                  'noNewBorrowers','independentSource','continuousFence','noUnaccountedTransfers')
            for k in ('runtimeOwners','borrowers','queuedRights','inflightTransfers','untrackedReferences',
                      'fixedFiles','otherKernelHolders','pendingHandoffs','unknowns'):
                require(type(row[k]) is int and row[k]==0)
            require(set(row['sources'])=={'lock','descriptors','queues','kernel','fence','namespaces'})
            require(len(set(row['sources'].values()))==6)
            for name,digest in row['sources'].items():
                m.raw(IN/(stage+'-'+name+'.json'),digest,32*1024**2)
            for name in ('queues','kernel','fence'):
                source = m.read(IN/(stage+'-'+name+'.json'),row['sources'][name])
                require(source['format']=='end-duty-'+name+'/v1' and source['boot']==m.BOOT
                        and source['generation']==m.GEN and source['stage']==stage and source['custodians']==g['custodians']
                        and source['method']==row['method'] and source['observedAt']<=row['observedAt']
                        and source['deadline']>=g['deadline'] and source['releaseAdmission'] is False
                        and 0<=m.now()-source['observedAt']<900000)
                m.after_support(source['observedAt'])
                m.yes(source,'independentReview','completeCoverage','noUncertainty')
                if name=='queues':
                    m.yes(source,'scmRightsCovered','allSocketQueues','unreachableQueuesCovered','inflightCovered')
                if name=='kernel':
                    m.yes(source,'fixedFilesCovered','kernelPinsCovered','allFileTables','noOtherDescription')
                if name=='fence':
                    m.yes(source,'activeThroughout','noNewTransfers','noNewBorrowers','independentEnforcement')
                evidence(m,source,1)
        evidence(m,row,2 if key in ('capacity','recoveryPoints','drain') else 1)
    proof = m.read(IN/(stage+'-inspection.json'),g['inspectionRecord'])
    require(proof['format']=='failed-ui-idle-inspection/v1' and proof['stage']==stage and proof['request']==g['request']
            and proof['inspection']==g['inspection'] and proof['boot']==m.BOOT and proof['operatorSha256']==g['operatorSha256']
            and proof['signalAuthorized'] is proof['releaseAdmission'] is False
            and proof['observedAt']<=g['issuedAt'] and 0<=m.now()-proof['observedAt']<900000)
    require(m.digest(proof['challenge'])==g['challenge']!=g['nonce'] and g['inspectionReviewed'] is True)
    if decision is not None:
        require(g==decision)
    return g


def original(m,c):
    T = m.T
    START,DAEMON,OPERATOR,GEN,CUSTODY = m.START,m.DAEMON,m.OPERATOR,m.GEN,m.CUSTODY
    UI,VAULT,S,DISK,ENGINE,MNT,NET = m.UI,m.VAULT,m.S,m.DISK,m.ENGINE,m.MNT,m.NET
    raw,read,renewed,incident = m.raw,m.read,m.renewed,m.incident
    start = T['obj'](UI/'start.json', START)
    auth = T['obj'](VAULT/'start-v2.json', start['authorization'])
    freeze = renewed(T,c['freeze'])
    daemon = read(BASE/'daemon.json', DAEMON)
    require(auth['format'] == 'held-ui-successor/v2' and auth['action'] == 'START_ONE_EMPTY_UI_V2'
            and auth['seedAuthorized'] is False and auth['emptyOnly'] is True
            and auth['engineAuthorized'] is True and auth['deletionAuthorized'] is False
            and auth['releaseGeneration'] is False and auth['newInode'] == 1970324838631720)
    require(start['newGeneration'] == auth['newGeneration'] == freeze['generation'] == GEN
            and start['custody'] == auth['custody'] == CUSTODY
            and start['operatorSha256'] == auth['operatorSha256'] == OPERATOR
            and start['reservation'] == auth['reservation'] == freeze['reservation']
            and start['emptyEngineOnly'] is True and start['seedAuthorized'] is False)
    raw(S/'held_ui_successor_v2.py', OPERATOR)
    raw(S/'held_ui_successor.py', '249bca2b39663eed126974a2fce8365884a9d375a60b47b28de3811cbcb2e324')
    require(T['proof'](auth['allocation'])['backing']['path'] == str(DISK)
            and start['allocation'] == auth['allocation']['sha256'])
    require(freeze['format'] == 'held-ui-empty-engine-freeze/v1' and freeze['independentReview'] is True
            and freeze['engineId'] == ENGINE and freeze['startup'] == START and freeze['daemon'] == DAEMON
            and freeze['seedAuthorized'] is False and start['at'] < freeze['issuedAt'] < c['observedAt'])
    require(start['mount'] == daemon['mount'] == auth['newMountNamespace'] == f'mnt:[{MNT}]'
            and daemon['net'] == f'net:[{NET}]' and daemon['device'] == '/dev/loop2'
            and start['generationFd'] == 5 and start['pid'] == 144156 and daemon['pid'] == 144310
            and str(start['birth']) == '2722403' and str(daemon['birth']) == '2741345')
    incident(c)
    return c, start


def write(m,out,name,**fields):
    data = (json.dumps(dict(fields,boot=m.BOOT,generation=m.GEN,operator=sha(Path(__file__).read_bytes()),
                            observedAt=m.now(),releaseAdmission=False,releaseGeneration=False,shutdownAuthorized=False),
                       sort_keys=True,separators=(',',':'))+'\n').encode()
    file = out/(name+'.json')
    with file.open('xb') as f:
        os.fchmod(f.fileno(),0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    m.T['sync'](out)
    m.raw(file,sha(data))
    return sha(data)


def previous_step(m,stage,previous):
    first = BASE/'end-duty-anchor-once'
    if stage=='anchor':
        absent(first)
        require(previous is None)
        return None
    absent(PROC/'418646')
    absent(first/'hold.json')
    m.T['directory'](first)
    receipt = m.read(first/'completed.json',previous)
    for name,pin in [('intent',receipt['intent']),('anchor-decision',receipt['decision'])]:
        if name=='intent':
            item = m.read(first/'intent.json',pin)
            require(item['target']==418646 and item['decision']==receipt['decision'] and item['stage']=='anchor'
                    and item['generation']==m.GEN and item['boot']==m.BOOT and item['operator']==receipt['operator'])
        else:
            prior = m.read(IN/'anchor-decision.json',pin)
            require(prior['operatorSha256']==receipt['operator'] and prior['pid']==418646 and prior['previous'] is None
                    and prior['issuedAt']<=item['observedAt']<=receipt['observedAt']<prior['deadline'])
    require(receipt['stage']=='anchor' and receipt['generation']==m.GEN and receipt['boot']==m.BOOT
            and receipt['operator']==sha(Path(__file__).read_bytes()) and receipt['target']==418646
            and receipt['fd9Held'] is True and receipt['observedExit'] is True
            and receipt['releaseAdmission'] is receipt['releaseGeneration'] is receipt['shutdownAuthorized'] is False)
    return prior


def run():
    require(len(sys.argv)==4 and sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.uname().machine=='x86_64' and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    mode,stage,pin = sys.argv[1:]
    require(mode in ('inspect','end-duty') and stage in TARGETS)
    require(Path.cwd()==IN and Path(__file__)==IN/'failed_ui_end_duty.py'
            and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa' and ns(ME)==OUTER)
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL='C',HOME='/root')
    m = load()
    m.after_support(m.now())
    require(m.BASE==BASE and m.BOOT=='c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40'
            and sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())==m.BOOT)
    m.raw(m.S/'held_ui_transfer.py',m.TRANSFER)
    m.T = runpy.run_path(str(m.S/'held_ui_transfer.py'))
    for folder in (m.S,m.UI,m.VAULT,BASE,m.IN,IN):
        m.T['directory'](folder)
    out = BASE/('end-duty-'+stage+'-once')
    absent(out)
    request = m.read(IN/(stage+'-request.json'),pin if mode=='inspect' else
                     m.read(IN/(stage+'-decision.json'),pin)['request'])
    require(request['format']=='failed-ui-end-duty-request/v1' and request['stage']==stage
            and request['target']==TARGETS[stage][0] and request['generation']==m.GEN and request['boot']==m.BOOT
            and request['signalAuthorized'] is request['releaseAdmission'] is False)
    m.raw(Path(__file__),request['operatorSha256'],256*1024)
    m.fresh(request)
    m.digest(request['nonce'])
    previous = request['previous']
    prior = previous_step(m,stage,previous)
    if prior:
        first = m.read(BASE/'end-duty-anchor-once/completed.json',previous)
        require(first['observedAt']<=request['issuedAt'] and prior['nonce']!=request['nonce'])
    g = None
    if mode=='end-duty':
        g = review(m,stage,pin,None,previous)
        for k in ('operatorSha256','state','custodians','postgres','boot','generation','previous'):
            require(request[k]==g[k])
        proof = m.read(IN/(stage+'-inspection.json'),g['inspectionRecord'])
        require(g['nonce']!=request['nonce'] and request['issuedAt']<=proof['observedAt']<=g['issuedAt']
                and g['deadline']<=request['deadline'])
        if prior:
            require(g['nonce']!=prior['nonce'] and g['accounting']!=prior['accounting']
                    and g['issuedAt']>=first['observedAt'])
        request_pin = g['request']
    else:
        request_pin = pin
        absent(IN/(stage+'-decision.json'))
    def state():
        m.raw(IN/(stage+'-request.json'),request_pin)
        c = m.read(IN/(stage+'-state.json'),request['state'])
        require(c['format']=='failed-ui-pre-duty/v1' and c['stage']==stage and c['releaseAdmission'] is False
                and c['fd9Closed'] is False and c['deploymentLockInode']==401362 and c['runtimeLockInode']==528372)
        m.yes(c,'rollbackVerified','journalClosed','noActiveOperation','noActiveLease','noUnresolvedClaim',
              'noOutstandingHold','writersFenced','rollbackHealthy','holdsPreserved','independentReview')
        if stage=='anchor':
            anchor_review(m,c)
        pg = m.read(IN/(stage+'-postgres.json'),request['postgres'])
        require(pg['mountNamespace'] not in (4026532848,4026532942,m.MNT,ANCHOR[0]) and type(pg['pid']) is int and pg['pid']>1)
        require(pg['generation']==m.GEN and pg['engineId']==m.ENGINE and pg['independentReview'] is True
                and pg['format']=='failed-ui-postgres/v1' and pg['releaseAdmission'] is False)
        refs = m.read(IN/(stage+'-custodians.json'),request['custodians'])
        require(set(refs)==({'holder','anchor'} if stage=='anchor' else {'holder'}))
        if returned(m,refs):
            if g:
                require(g['returnedOFD']==refs['holder']['returnedOFD'])
        elif g:
            require('returnedOFD' not in g)
        if prior:
            earlier = m.read(IN/'anchor-custodians.json',prior['custodians'])
            require(earlier['holder']==refs['holder'])
        for item in (pg,c):
            m.after_support(item['observedAt'])
            require(item['observedAt']<=request['issuedAt'] and m.now()-item['observedAt']<900000)
        return c,pg,refs

    c,pg,refs = state()
    start = original(m,c)[1]
    _,receiver,passive,escrow = m.escrow(m.T)
    engines = {pid:os.pidfd_open(pid) for pid in (144156,144310)}
    people = {pid:os.pidfd_open(pid) for role in refs for pid in (TARGETS[role][0],TARGETS[role][2])}
    target = TARGETS[stage][0]
    target_fd = people[target]
    m.live(144156,2722403,'/usr/bin/python3.12',start['commandSha256'])
    m.T['locked'](PROC/'144156/fd/5',PROC/'144156/fdinfo/5')
    require(m.LIB.setns(engines[144156],0x00020000|0x40000000)==0)
    os.chdir(IN)
    require(ns(ME)==INNER and Path.cwd()==IN and (BASE/'filesystem').stat().st_dev==m.DEV
            and Path('/var/lib/docker').samefile(m.MOUNT/'docker'))
    rows = m.mounts()
    require(m.pins(rows)==pg['rows'])
    claimed = False

    def fence(done=False):
        for folder in (m.OUT,m.TRANSPORT,BASE/'transport-once',BASE/'closure-once',IN/'hold.json',
                       m.UI/'engine-exit.json',out/'hold.json'):
            absent(folder)
        if not claimed:
            absent(out)
        if stage=='anchor':
            absent(BASE/'end-duty-holder-once')
        else:
            previous_step(m,stage,previous)
        m.raw(CLOSURE,PIN,256*1024)
        m.raw(Path(__file__),request['operatorSha256'],256*1024)
        require(state()==(c,pg,refs))
        m.incident(c)
        m.raw(m.UI/'start.json',m.START)
        m.raw(BASE/'daemon.json',m.DAEMON)
        m.raw(m.VAULT/'freeze-2.json',m.ISSUED_FREEZE)
        m.fresh(request)
        if g:
            review(m,stage,pin,g,previous)
        escrow()
        m.disk()
        m.engine(start,pg,engines)
        m.live_history(c)
        m.edge_views(rows,pg)
        if stage=='anchor' and not done:
            process(stage,refs,people)
            anchor_scan(m,rows,pg,target_fd)
        else:
            m.scan(rows,pg)
        lock_scan(not (done and stage=='holder'),returned(m,refs))
        for role in refs:
            if done and role==stage:
                absent(PROC/str(target))
            else:
                process(role,refs,people)
        m.fresh(request)
        if g:
            m.fresh(g)

    def stable():
        fence()
        lineage = m.idle(pg,c)
        # Compare PostgreSQL's clock independently of the host and require expired tokens.
        sql = """BEGIN READ ONLY; SELECT
            clock_timestamp()>TIMESTAMPTZ '2026-12-25T18:49:20.785Z'
            AND NOT EXISTS (SELECT FROM public.deployment_operations
                WHERE "activeKey" IS NOT NULL OR "completedAt" IS NULL OR "leaseExpiresAt">=clock_timestamp())
            AND NOT EXISTS (SELECT FROM public.recovery_operations)
            AND NOT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory'); ROLLBACK;"""
        require(m.docker('exec',pg['postgresId'],'psql','-XAtq','-v','ON_ERROR_STOP=1','-U',
                         'sabalan_qa_control','-d','sabalanerp_qa_road_legacy','-c',sql).stdout.strip()==b't')
        fence()
        return sha(json.dumps(dict(stage=stage,target=target,request=request_pin,lineage=lineage,fd9Held=True,
                              generation=m.GEN,boot=m.BOOT),sort_keys=True,separators=(',',':')).encode())

    first_scan = stable()
    time.sleep(1)
    require(first_scan==stable())
    if not g:
        print(json.dumps(dict(format='failed-ui-idle-inspection/v1',stage=stage,request=request_pin,
                              inspection=first_scan,operatorSha256=request['operatorSha256'],boot=m.BOOT,
                              observedAt=m.now(),challenge=os.urandom(32).hex(),signalAuthorized=False,
                              releaseAdmission=False),sort_keys=True,separators=(',',':')),flush=True)
        return
    require(g['inspection']==first_scan)
    fence()
    out.mkdir(mode=0o700)
    claimed = True
    try:
        m.T['sync'](BASE)
        m.T['directory'](out)
        intent = write(m,out,'intent',stage=stage,target=target,decision=pin,request=request_pin,
                       previous=previous,inspection=first_scan)
        require(m.read(out/'intent.json',intent)['target']==target)
        fence()
        # Last check binds the same non-reusable kernel handle to the exact approved idle task.
        process(stage,refs,people)
        require(not os.path.lexists(out/'hold.json'))
        m.fresh(g)
        alive(target_fd)
        signal.pidfd_send_signal(target_fd,signal.SIGTERM)
        m.wait(target_fd,target)
        fence(True)
        m.idle(pg,c)
        fence(True)
        if stage=='holder':
            m.no_deployment_owner(c)
        result = write(m,out,'completed',stage=stage,target=target,decision=pin,previous=previous,
                       intent=intent,observedExit=True,fd9Held=stage=='anchor')
    except BaseException:
        write(m,out,'hold',stage=stage,target=target,decision=pin,retry=False)
        raise
    print('END_DUTY_REVIEW_REQUIRED',stage,result,flush=True)


if __name__=='__main__':
    try:
        run()
    except Exception as exc:
        tb = exc.__traceback__
        lines = []
        while tb:
            if tb.tb_frame.f_code.co_filename==__file__:
                lines.append(str(tb.tb_lineno))
            tb = tb.tb_next
        sys.exit('END_DUTY_STOP:'+ '-'.join(lines))
