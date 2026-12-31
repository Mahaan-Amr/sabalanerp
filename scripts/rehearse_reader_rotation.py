import subprocess
from relay_reader_approval import program, witness, encode

fixture = r"""
import socket
require(Path('/etc/machine-id').read_text().strip()=='8bce91dde20e435c8b2ad4ff611b6f86')
require(socket.if_nameindex()==[(1,'lo')] and not Path('/run/docker.sock').exists())
os.umask(0o077)
base=Path('/root/infra06/reader-review-ff3e433da5a7')
require(digest(snapshot(base/NEXT))==AFTER and digest(snapshot(base/PRIOR))==BEFORE)
sys.path.insert(0,str(base/NEXT/'deploy/scripts'))
import erp_native_release as release,erp_release_operator as operator
host=release.observer()
class Lock:
    def check(self): pass
for fault in (1,2,3,4,5,0):
    root=base.parent/('rotation-test-'+secrets.token_hex(8))
    root.mkdir()
    archive=root/'archive'
    archive.mkdir()
    operator.RUNTIME=root
    authority=root/'committed'
    names=['native_postgres.py','same-release-host.py','erp-edge.json']
    def contents(sha):
        return {n: (base/sha/'deploy/scripts'/n).read_bytes() if n.endswith('.py') else sha.encode() for n in names}
    old,new=contents(PRIOR),contents(NEXT)
    for name,data in old.items():operator.exclusive(host,root/name,data)
    original=os.replace
    steps=[]
    def move(a,b):
        original(a,b)
        steps.append(b)
        if len(steps)==fault:raise RuntimeError('injected')
    os.replace=move
    def finish():
        if fault==4:raise RuntimeError('injected')
        operator.exclusive(host,authority,b'committed')
        if fault==5:raise RuntimeError('injected')
    try:
        replace_files(host,operator,Lock(),archive,new,authority,finish)
        require(fault==0)
    except RuntimeError as e:
        require(str(e)=='injected' and fault!=0)
    finally:os.replace=original
    require(snapshot(archive)==old)
    expected=new if fault in (0,5) else old
    require(all((root/n).read_bytes()==expected[n] for n in expected))
print('three interrupted writes, precommit, durable commit and success verified')
js=r'''
const {generateKeyPairSync,sign}=require('node:crypto');
const keys=generateKeyPairSync('ed25519');
const key=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
for(const issued of [Date.now(), Date.now()-120000]){
 const statement={issued,request:{nonce:'abc'},terminal:process.argv[1]};
 const signature=sign(null,Buffer.from(JSON.stringify(statement)+'\n'),keys.privateKey).toString('base64');
 console.log(JSON.stringify({key,statement,signature}));
}
'''
valid,expired=map(json.loads,subprocess.check_output(['/usr/bin/node','-e',js,TERMINAL]).splitlines())
key,request=valid['key'],valid['statement']['request']
verify(key,request,valid)
bad=deepcopy(valid)
bad['statement']['issued']-=1
for k,r,t in [(key,request,bad),(key,{},valid),('wrong',request,valid),(key,request,expired)]:
    try:verify(k,r,t)
    except (ValueError,subprocess.CalledProcessError):continue
    raise AssertionError()
print('valid signature and four denials verified')
"""
js = witness() + """
const request={action:'rearm-reader-d139480a77c299a1',nonce:'a'.repeat(64),pair:{worker:{pin:'p'},activeWorker:'p'},
before:'9bd135a95c1874fde887220dcf0adde9858a25f1c32983d5249633d29f800295',
after:'35d35353c1ae8001c7014c1d8346682c289ac5f2c3ee06a04f4d8e31dc967b5b',
receipt:'32060fa157f82168277e9cb12ff6fab75a58a0eac8b1381a012054f8816aeac4',
tree:'e7c6e614841b78f718e243f30da82548d54ae23afdce1c433cae87eaf5383212'};
const pair={worker:{pin:'p'}};
validateRequest(request,pair);
for(const field of Object.keys(request)){
  try{validateRequest({...request,[field]:'invalid'},pair);}catch{continue;}
  throw Error(field);
}
console.log('witness scope and seven denials verified');
"""
subprocess.run(['node','--input-type=module','-'],input=js.encode(),check=True)
subprocess.run(['wsl.exe','-d','sabalan-qa-558-d4e39d4c7a7a','-u','root','--cd','/','--','unshare','--net','python3','-IB','-'],
               input=(program()+fixture).encode(),check=True)
