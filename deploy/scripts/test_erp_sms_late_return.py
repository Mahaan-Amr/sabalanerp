"""Synthetic history only. No Engine, database, credentials or host access."""
import hashlib
import json
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
import unittest

from erp_sms_rollback_census import _late_reader_history


def encode(v):
    return (json.dumps(v, sort_keys=True, separators=(',', ':')) + '\n').encode()


def digest(v):
    return hashlib.sha256(encode(v)).hexdigest()


def active(n, role='standalone', **extra):
    instance = str(n)*48
    return dict(format='sabalan-runtime-native/v1', role=role, phase='ACTIVE',
                connection={'host':'/run/sabalan-postgres'}, commandSha256='b'*64,
                initialDatabase={'name':'sabalanerp','oid':'123'}, clusterIdentifier='987',
                previousSha256='a'*64, instanceId=instance, namespace='sabalan-rt-'+instance,
                guardian=dict(pid=1, bootId='boot', pidNamespace='pid:['+str(n)+']',
                              startTicks=str(n)), lock=dict(inode='2' if role=='erp-api' else '1'), **extra)


def terminal(claim):
    return dict(claim, phase='QUIESCENT', activeClaimSha256=digest(claim),
                databaseQuiet=True, nativeReaped=True, nativeStatus=0, stoppedBySignal=True)


class History(unittest.TestCase):
    def setUp(self):
        self.original = active(1)
        self.api = active(2, 'erp-api', workerSha256=digest(self.original), commit='8'*40,
                          buildId='erp_previous', edgeAddress='127.0.0.1')
        self.worker = dict(active(3), previousSha256=digest(terminal(self.original)))
        self.bound = dict(active(4, 'erp-api', workerSha256=digest(self.worker), commit='8'*40,
                          buildId='erp_previous', edgeAddress='127.0.0.1'), previousSha256=digest(terminal(self.api)))
        self.slot = hashlib.sha256(self.api['buildId'].encode()).hexdigest()
        self.base = (digest(self.original), digest(self.api))
        self.source = dict(systemIdentifier='987', databaseOid='123', database='sabalanerp')
        self.host = SimpleNamespace(PG_SOCKET='/run/sabalan-postgres', trusted=lambda *args:None,
            owner=SimpleNamespace(encode=encode, verify_standalone=lambda *a,**kw:None, assert_closed=self.read))
        self.root = Path('private')
        self.paths = (self.root, self.root/'erp-api'/self.slot)
        self.records = {}
        for directory, old in zip(self.paths, [self.original, self.api]):
            self.records[directory/'deployment-runtime-history'/(digest(terminal(old))+'.json')] = terminal(old)
        self.rebind()

    def rebind(self):
        self.actors = tuple((c['namespace'],digest(c)) for c in [self.worker,self.bound])
        for directory, current in zip(self.paths,[self.worker,self.bound]):
            self.records[directory/'deployment-runtime-native.json'] = terminal(current)

    def read(self, directory, filename='deployment-runtime-native.json'):
        row = self.records.get(directory/filename)
        return row, encode(row)

    def verify(self):
        return _late_reader_history(host=self.host, root=self.root, database=self.source,
            baseline=self.base, slot=self.slot, actors=self.actors)

    def test_original_pair_candidate_and_retained_api(self):
        self.assertEqual(self.verify(), tuple(digest(terminal(row)) for row in (self.worker,self.bound)))

    def test_reject_missing_or_modified_predecessor(self):
        path = next(iter(self.records))
        self.records[path]['databaseQuiet'] = False
        self.assertRaises(ValueError, self.verify)
        del self.records[path]
        self.assertRaises(ValueError, self.verify)

    def test_reject_dirty_nonterminal_or_ambiguous_exit(self):
        for index in range(2):
            row = self.records[self.paths[index]/'deployment-runtime-native.json']
            for k,v in dict(nativeStatus=False,stoppedBySignal=1,databaseQuiet=False,nativeReaped=False,
                            activeClaimSha256='3'*64,phase='ACTIVE',nativePid=42).items():
                with self.subTest(k=k,index=index):
                    saved = deepcopy(row)
                    row[k] = v
                    self.assertRaises(ValueError, self.verify)
                    row.clear()
                    row.update(saved)

    def test_wrong_worker_or_changed_api_even_with_new_active_hash(self):
        for k,v in dict(workerSha256=digest(self.original),commit='7'*40,edgeAddress='10.0.0.1',
                        previousSha256='7'*64,initialDatabase=dict(name='sabalanerp',oid='999'),
                        lock=dict(inode='42'),buildId='erp_forged',productionInterruptionSha256='2'*64).items():
            with self.subTest(k=k):
                saved = deepcopy(self.bound)
                self.bound[k] = v
                self.rebind()
                self.assertRaises(ValueError, self.verify)
                self.bound = saved

    def test_same_digest_or_namespace_or_foreign_cluster(self):
        self.actors=(self.actors[0],self.actors[0])
        self.assertRaises(ValueError, self.verify)
        self.rebind()
        self.source['systemIdentifier']='999'
        self.assertRaises(ValueError, self.verify)

    def test_reject_new_process_after_observation(self):
        old=self.actors
        self.worker['guardian']['startTicks']='456'
        self.bound['workerSha256']=digest(self.worker)
        self.rebind()
        self.actors=old
        self.assertRaises(ValueError, self.verify)

    def fleet(self):
        role='backend-api-'+self.slot[:48]
        roles=('backend',role,'frontend','frontend-green','nginx','erp-release-edge')
        rows={}
        session=dict(phase='RELEASE_STARTED',bootstrap=False,previousApplicationTopology='erp-only',
                     targetApplicationTopology='erp-only',controlImage='sha256:'+'8'*64,
                     rollbackReleaseSet=dict(backend='sha256:'+'1'*64,postgres='sha256:'+'9'*64))
        def instant(seconds):
            return '2026-01-01T00:00:0'+str(seconds)+'.000Z'
        base={}
        ids=('a'*64,'b'*64)
        pin=dict(fleet={},activeSha256=self.base[0])
        for i,name in enumerate(roles):
            old=str(i+1)*64
            image='sha256:'+old
            item=dict(image=image,container=old)
            pin['fleet'][name]=item
            if name==role:
                item['slot']=self.slot
            row=[old,image,'/sabalanerp-'+name+'-1','sabalanerp',name,'False','exited',0,0,
                 False,False,False,False,False,'',instant(1),instant(2),0]
            if i>3:
                row[6:8]=['running',420+i]
                row[10]=True
            base[name]=list(row)
            if i<2:
                row[0]=ids[i]
                row[15:17]=[instant(3+i),instant(6-i)]
                if not i:
                    row[1]=session['controlImage']
            rows[row[0]]=row+[dict(Name='no',MaximumRetryCount=0),row[1]]
        retired=('f'*64,)
        inventory=[*rows,retired[0]]
        def engine(*args):
            if args[0]=='ps':
                return '\n'.join(inventory).encode()
            self.assertEqual(args[0],'inspect')
            return encode(rows[args[-1]])
        self.host.owner.assert_api_fleet_closed=lambda _:None
        baseline=(base,None,self.base)
        return session,pin,baseline,ids,retired,inventory,rows,engine,instant

    def test_live_stop_remeasures_guardians_then_reaps_exact_identities(self):
        self.stop_pair('RELEASE_STARTED',None)

    def test_gated_stop_requires_original_report_at_each_lease(self):
        self.stop_pair('GATES_PASSED',dict(checkpoint='a'*64,started='2026-01-02T00:00:00.123456Z',
            paper='b'*64,receipt=None,digest='c'*64,size=4096))

    def stop_pair(self, expected, frozen):
        import time
        from unittest.mock import patch,Mock
        import erp_sms_rollback_census as census
        session,pin,baseline,ids,retired,inventory,rows,engine,instant=self.fleet()
        session.update(phase=expected,deploymentId='operation',targetCommit='8'*40)
        browsers={}
        for n,(cid,row) in enumerate(rows.items()):
            row.extend([False,'SIGTERM'])
            if n<4:
                row[6:8]=['running',23+n]
                row[10]=True
                row[15:17]=[instant(3+n),'0001-01-01T00:00:00Z']
            if n in (2,3):
                row[18]['Name']='unless-stopped'
                browsers[row[4]]=encode(row[:18])

        class Lock:
            fd=9
            def check(self):
                return 1
        measurements=[]
        def lease(*args,phase,worker=None,pair=None,return_report=None):
            self.assertEqual(phase,expected)
            self.assertEqual(return_report,frozen)
            n=2 if pair else 1 if worker else 0
            measurements.append(n)
            def check():
                actual=pair() if pair else (worker(),) if worker else ()
                self.assertEqual(actual,self.actors[:n])
            return check,{},1

        seen=[]
        def shutdown(cmd,**kw):
            cid=cmd[-1]
            self.assertEqual(cmd[-4:],['stop','--timeout','-1',cid])
            seen.append(cid)
            row=rows[cid]
            ns=time.time_ns()
            row[6:8]=['exited',0]
            row[10]=False
            row[16]=time.strftime('%Y-%m-%dT%H:%M:%S',time.gmtime(ns//10**9))+('.%09dZ'%(ns%10**9))
            return SimpleNamespace(returncode=0,stderr=b'',stdout=(cid+'\n').encode())
        def read(marker):
            value=[self.worker,self.bound][self.paths.index(marker.parent)]
            return value,encode(value)
        self.host.owner.read_state=read
        self.host.verify_fd9=Mock()
        self.host.verify_guardian=Mock()
        self.host.verify_old_namespace=Mock()
        reviewer=CandidateStop()
        reviewer.setUp()
        owner=SimpleNamespace(getpid=lambda:99,geteuid=lambda:0,getegid=lambda:0)
        with (patch.object(census,'_DIRECTORY',self.root),patch.object(census,'_docker',engine),
              patch.object(census,'_retired_postgres',return_value=retired),
              patch.object(census,'InheritedHost',Lock),patch.object(census,'os',owner),
              patch('erp_native_release.ROOT',Path.cwd()),patch('erp_sms_lease._checkpoint_lease',lease),
              patch.object(Path,'read_text',autospec=True,side_effect=lambda path:ids[int(path.parent.name)-23]),
              patch('subprocess.run',shutdown)):
            stops=census._stop_candidate(lock=Lock(),host=self.host,session=session,pin=pin,baseline=baseline,
                ids=ids,actors=self.actors,browsers=browsers,identity=self.source,advisory_pid=111,metadata={},
                facts=[1],guard=lambda:None,approve=reviewer.grant,deadline=reviewer.until,return_report=frozen)
            self.assertEqual(measurements,[2,1,0])
            self.assertEqual(seen,['4'*64,'3'*64,ids[1],ids[0]])
            self.assertEqual(set(stops),set(browsers))
            self.assertTrue(self.host.verify_fd9.called and self.host.verify_guardian.called)
            self.assertTrue(self.host.verify_old_namespace.called)
            for row in rows.values():
                del row[20:]
            observe,_,_=census._late_candidate_census(host=self.host,session=session,database=self.source,
                pin=pin,baseline=baseline,ids=ids,actors=self.actors,guard=lambda:None,quiet=lambda:None,
                browser_stops=stops)
            self.assertEqual(observe(),list(ids))
            rows['3'*64][16]=instant(7)
            self.assertRaises(ValueError,observe)

    def test_engine_inventory_rechecks_only_the_bound_pair_without_signalling(self):
        from unittest.mock import patch
        import erp_sms_rollback_census as census
        from erp_sms_restored_surroundings import _pre_restore_claims
        session,pin,baseline,ids,retired,inventory,rows,engine,instant=self.fleet()
        with patch.object(census,'_DIRECTORY',self.root),patch.object(census,'_docker',engine),patch.object(census,'_retired_postgres',return_value=retired):
            observe,claims,terminals=census._late_candidate_census(host=self.host,session=session,database=self.source,
                pin=pin,baseline=baseline,ids=ids,actors=self.actors,guard=lambda:None,quiet=lambda:None)
            self.assertEqual(observe(),list(ids))
            self.assertEqual(claims(),terminals)
            self.assertEqual(_pre_restore_claims(pin,baseline),self.base)
            self.assertEqual(_pre_restore_claims(dict(pin,closedCandidate=(self.actors,terminals)),baseline),
                             tuple(a[1] for a in self.actors))
            for cid,k,value in [(ids[0],8,1),(ids[1],6,'running'),(ids[0],15,instant(4)),(ids[1],17,1),
                                ('3'*64,15,instant(4)),('5'*64,6,'exited')]:
                with self.subTest(k=k,cid=cid):
                    previous=rows[cid][k]
                    rows[cid][k]=value
                    self.assertRaises(ValueError,observe)
                    rows[cid][k]=previous
            inventory.append('e'*64)
            self.assertRaises(ValueError,observe)


class GateReturnBoundary(unittest.TestCase):
    def test_gate_pass_does_not_authorize_a_post_review_return(self):
        from unittest.mock import patch,Mock
        from contextlib import ExitStack
        import erp_sms_gate_owner as owner
        for failure in ('transition','admission','verification'):
            with self.subTest(failure=failure), ExitStack() as stack:
                operation='deploy-test'
                started=dict(deploymentId=operation,phase='RELEASE_STARTED')
                passed=dict(started,phase='GATES_PASSED')
                events=[]
                pins=[1,2]
                report=dict(format='report')
                receipt=dict(DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256='a'*64)
                frozen=dict(checkpoint='b'*64,started='2026-01-02T00:00:00.123456Z',
                            paper='c'*64,receipt=None,digest='d'*64,size=1024)
                def compare(document=None,phase_cut=None):
                    if document is not None:
                        self.assertEqual(document,report)
                        return frozen
                    events.append(phase_cut[2])
                def bind(check):
                    self.assertIsNone(check())
                    events.append('bound')
                compare.retain_gate_files=bind
                compare.begin_enrollment_check=lambda:events.append('revoked')
                def transition():
                    if failure=='transition':
                        raise ValueError()
                    return passed,2,'transition'
                def admission():
                    events.append('admission')
                    if failure=='admission':
                        raise ValueError()
                def enrollment(**kw):
                    events.append('verification')
                    raise ValueError()
                install=stack.enter_context
                install(patch.object(owner,'_run_native_gates',return_value=(
                    pins,report,receipt,lambda:(pins,report),Mock(),lambda:70,{},{})))
                install(patch.object(owner,'_sms_checkpoint_retention',return_value=receipt))
                install(patch.object(owner,'_drained_command',side_effect=lambda **kw:([],dict(receipt))))
                install(patch.object(owner,'_render_checkpoint'))
                install(patch.object(owner,'_verify_started'))
                install(patch.object(owner.transport,'verify_control_graph',return_value=True))
                install(patch.object(owner.transport,'verify_original_roles',return_value=True))
                install(patch.object(owner.subprocess,'run'))
                install(patch('erp_sms_gates_journal._gates_journal',
                              return_value=(transition,lambda:(passed,2,'renewal'))))
                install(patch('erp_sms_checkpoint_owner._configuration_cut',side_effect=enrollment))
                with self.assertRaisesRegex(RuntimeError,'ERP_SMS_RELEASE_GATES_HOLD'):
                    owner._run_release_gates(lock=None,session=started,identity={},pin=dict(release=dict(operation=operation)),
                        candidate='a'*64,deadline=90,boundary=lambda *args:None,checkpoint_hash='b'*64,
                        live_pair=compare,guard=lambda:None,admission=admission,maintenance='a'*64,plan_raw=b'')
                self.assertEqual(events, ['bound'] if failure=='transition' else
                    ['bound','transition','renewal','admission']+(['revoked','verification'] if failure=='verification' else []))


class CandidateStop(unittest.TestCase):
    def setUp(self):
        import time
        def row(i):
            return [str(i)*64,'2026-01-02T01:00:00.123Z','0001-01-01T00:00:00Z',100+i]
        self.state = dict(step='api', readers=[row(1),row(2)], browsers=[row(3),row(4)])
        self.actions, self.decisions, self.leases = [], [], []
        self.until = time.monotonic()+100
        self.expiry = time.time_ns()//1_000_000+60000

    def grant(self, digest):
        self.decisions.append(digest)
        return dict(format='sabalan-candidate-stop-approval/v1', stopSha256=digest, expiresAt=self.expiry,
                    decisionSha256='ab'[len(self.decisions)-1]*64, operationId='cd'[len(self.decisions)-1]*64)

    def stop(self, cid, seconds):
        import time
        self.assertGreater(seconds,8)
        self.actions.append(cid[0])
        ns = time.time_ns()
        stamp = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(ns//10**9))+('.%09dZ' % (ns%10**9))
        row, = [r for r in self.state['browsers'] + self.state['readers'] if r[0]==cid]
        row[2:4] = [stamp,0]
        if cid[0] in '12':
            self.state['step'] = 'worker' if cid[0]=='2' else 'closed'

    def run_steps(self, approve=None, signal=None):
        from erp_sms_rollback_census import _stop_authorized_readers
        return _stop_authorized_readers(snapshot=lambda:deepcopy(self.state), guard=lambda:None,
            signal=signal or self.stop, approve=approve or self.grant, deadline=self.until,
            lease=lambda n:lambda:self.leases.append(n))

    def test_separate_reviews_then_quiet_lease(self):
        self.assertEqual(len(self.run_steps()),4)
        self.assertEqual(self.actions,list('4321'))
        self.assertEqual(len(set(self.decisions)),2)
        self.assertEqual(self.leases,[2,2,2,2,1,1,0])

    def test_reused_operation_stops_before_worker(self):
        self.assertRaises(ValueError,self.run_steps,lambda d:dict(self.grant(d),operationId='f'*64))
        self.assertEqual(self.actions,list('432'))

    def test_lost_reply_not_retried(self):
        def lost(cid, seconds):
            self.stop(cid,seconds)
            raise TimeoutError
        self.assertRaises(TimeoutError,self.run_steps,None,lost)
        self.assertEqual(self.actions,['4'])

    def test_expired_or_swapped_approval(self):
        for fields in [dict(expiresAt=0),dict(stopSha256='0'*64)]:
            self.assertRaises(ValueError,self.run_steps,lambda d:dict(self.grant(d),**fields))
        self.assertEqual(self.actions,[])

    def test_substitution_during_review(self):
        def swapped(digest):
            self.state['readers'][0][0]='0'*64
            return self.grant(digest)
        self.assertRaises(ValueError,self.run_steps,swapped)
        self.assertEqual(self.actions,[])

    def test_unrelated_lifetime_changed(self):
        def swapped(cid, seconds):
            self.stop(cid,seconds)
            self.state['readers'][0][3]+=1
        self.assertRaises(ValueError,self.run_steps,None,swapped)
        self.assertEqual(self.actions,['4'])
