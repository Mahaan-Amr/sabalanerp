import {compareLivePair,independent} from './verify-recovered-pair.mjs';
import {isDeepStrictEqual} from 'node:util';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const terminal='e146595c1c5d73c4b8d89b6ed95d55d29bc2b7bf174e8605324ad8cfc1a1253e';
const sha=data=>createHash('sha256').update(data).digest('hex');
const wire=value=>Buffer.from(JSON.stringify(value)+'\n');
function check(ok) { if (!ok) throw new Error('READER_APPROVAL_HOLD'); }
import {generateKeyPairSync,sign} from 'node:crypto';
import {createInterface} from 'node:readline';

function ingress() {
  const raw=execFileSync('/usr/bin/python3',['-B','native_observer.py'],{
    cwd:'/etc/sabalan-observer',env:{SSH_ORIGINAL_COMMAND:'readiness',PATH:'/usr/bin:/bin'},timeout:12000});
  const rows=JSON.parse(raw).readiness;
  check(rows.length===2 && rows.every(([domain,ip,redirect,status,cert],i)=>
    domain===['sabalanerp.com','inquiry.sabalanerp.com'][i] && ip===rows[0][1] &&
    redirect===301 && status===[200,410][i] && cert===rows[0][4] && /^[a-f0-9]{64}$/.test(cert)));
  return sha(raw);
}

export function validateRequest(request,expected) {
  const {pair,nonce,...scope}=request;
  check(/^[a-f0-9]{64}$/.test(nonce));
  check(isDeepStrictEqual(scope,{
    action:'rearm-reader-d139480a77c299a1',
    before:'9bd135a95c1874fde887220dcf0adde9858a25f1c32983d5249633d29f800295',
    after:'35d35353c1ae8001c7014c1d8346682c289ac5f2c3ee06a04f4d8e31dc967b5b',
    receipt:'32060fa157f82168277e9cb12ff6fab75a58a0eac8b1381a012054f8816aeac4',
    tree:'e7c6e614841b78f718e243f30da82548d54ae23afdce1c433cae87eaf5383212'
  }));
  compareLivePair(expected,pair);
}

export async function issue() {
  check(process.getuid()===0);
  const keys=generateKeyPairSync('ed25519');
  const key=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
  const lines=createInterface({input:process.stdin});
  process.stdout.write(key+'\n');
  const timeout=setTimeout(()=>process.exit(2),120000);
  for await (const line of lines) {
    check(line.length<8192);
    const request=JSON.parse(line);
    const expected=independent();
    validateRequest(request,expected);
    const probe=ingress();
    check(isDeepStrictEqual(expected,independent()) && ingress()===probe);
    const statement={request,terminal,probe,issued:Date.now()};
    const ticket=wire({statement,key,signature:sign(null,wire(statement),keys.privateKey).toString('base64')});
    const root='/srv/sabalanerp-recovery';
    const info=fs.lstatSync(root);
    check(fs.realpathSync(root)===root && info.uid===0 && !(info.mode&0o022));
    const file=path.join(root,'reader-approval-'+request.nonce+'.signed');
    const fd=fs.openSync(file,'wx',0o400);
    try {fs.writeFileSync(fd,ticket);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    const dir=fs.openSync(root,'r');
    try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
    check(fs.readFileSync(file).equals(ticket));
    process.stdout.write(ticket);
    clearTimeout(timeout);
    return;
  }
  process.exit(1);
}
