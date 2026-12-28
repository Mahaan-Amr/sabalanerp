import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, randomBytes} from 'node:crypto';
import {verifyQaCheckpointKeys} from '../../deploy/scripts/erp-edge-qa-runtime.mjs';

test('QA prefix requires a configured rollback secret and a usable RSA recovery recipient',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:3072});
  const pem=publicKey.export({format:'pem',type:'spki'});
  const secret=randomBytes(32).toString('hex');
  assert.equal(verifyQaCheckpointKeys(secret,pem),undefined);
  for(const [local,remote] of [['',pem],['CHANGE_ME'+secret,pem],[secret,''],
    [secret,privateKey.export({format:'pem',type:'pkcs8'})],[secret,'-----BEGIN PUBLIC KEY-----\nbad'],
    [secret,generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'})]]) {
    assert.throws(()=>verifyQaCheckpointKeys(local,remote),{message:'ERP_EDGE_QA_CHECKPOINT_KEYS_INVALID'});
  }
});
