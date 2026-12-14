import assert from 'node:assert/strict';
import path from 'node:path';
import {createPublicKey, verify} from 'node:crypto';
import {readPinnedContent} from './prebuilt-release-plan.mjs';

const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const image = /^sha256:[a-f0-9]{64}$/;

/** Approval for a named native qualification is verified independently of
 * the images and host assertions. It authorizes no release by itself. */
export function verifyErpNativeQualification({file, sha256, secretDirectory, repository, operation, forRollback=false}) {
  const raw = readPinnedContent(file,sha256,{privatePlan:true,maximum:64 * 1024});
  const {payload,signature} = JSON.parse(raw);
  assert.ok(typeof payload === 'string' && typeof signature === 'string' && /^[a-zA-Z0-9_-]+$/.test(payload)
    && /^[a-zA-Z0-9_-]{86}$/.test(signature),'ERP_EDGE_NATIVE_QUALIFICATION_FORMAT');
  const publicKey = path.join(secretDirectory,'erp-edge-qualification-public.pem');
  const key = createPublicKey(readPinnedContent(publicKey,undefined,{maximum:4096}));
  assert.equal(key.asymmetricKeyType,'ed25519','ERP_EDGE_NATIVE_QUALIFICATION_KEY');
  const body = Buffer.from(payload,'base64url');
  assert.equal(body.toString('base64url'),payload);
  assert.ok(verify(null,Buffer.concat([Buffer.from('sabalan-erp-native-edge-qualification/v1\n'),body]),key,
    Buffer.from(signature,'base64url')),'ERP_EDGE_NATIVE_QUALIFICATION_SIGNATURE');
  const decision = JSON.parse(body);
  assert.equal(decision.format,'sabalan-erp-native-edge-qualification/v1');
  assert.equal(decision.operation,operation);
  assert.equal(decision.repository,repository);
  assert.match(decision.servingCommit,commit);
  assert.match(decision.candidateCommit,commit);
  assert.match(decision.backendImage,image);
  assert.match(decision.blueImage,image);
  assert.match(decision.greenImage,image);
  assert.match(decision.edgeImage,image);
  for (const field of ['nativeHostEvidenceSha256','currentDataRollbackEvidenceSha256','interruptedPublicationEvidenceSha256','workerEvidenceSha256']) {
    assert.match(decision[field],digest);
  }
  const expires = Date.parse(decision.expiresAt);
  assert.ok(Number.isFinite(expires) && (forRollback || expires > Date.now()),'ERP_EDGE_NATIVE_QUALIFICATION_EXPIRED');
  return decision;
}
