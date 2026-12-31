// Isolated native copy only. No service lifecycle, restore, or release authority.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function requireProof(ok) {
  if(!ok) throw Error('QA_NATIVE_COPY_EVIDENCE_HOLD');
}
const previous='c7cc8358d2a742f1d1623508d14060eabdbc0585';
const checkpoint='deploy-20261228T175252Z-f7d5949766506ebe-release';
const ledger='10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6';
const images=Object.freeze({
  backend:'sha256:9ed2e17d514d544c2ee895d38f4020bf719766900b2340342032ffd1e1a9dfe9',
  frontend:'sha256:99d21dabb0426602c812cd61a3f860a351b52e63e1d9d69eb42b2d221b960b25',
  nginx:'sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10',
  postgres:'sha256:5fe8ca7fc662071188c30271cb870d1ce9a6ec4578c934b064697ae77a9241e1'
});

export function checkLedger(rows) {
  requireProof(rows.length===558 && rows.every(([name,bytes])=>typeof name==='string' && Buffer.isBuffer(bytes)));
  const observed=sha(rows.map(([name,bytes])=>name+':'+sha(bytes)).join('\n'));
  requireProof(observed===ledger);
  return observed;
}

export function checkHistoricalRollback(rows) {
  requireProof(equal(rows, ['9ebd7c9cda5d63a3866550a4b2eb3f7797ed4f05d070b2c0722c720c00b9ca4a']));
}

export function checkApplied(rows) {
  requireProof(rows.length===558 && rows.every(row=>row.finished===true && row.rolledBack===false &&
    typeof row.name==='string' && /^[0-9a-f]{64}$/.test(row.checksum)));
  requireProof(sha(rows.map(row=>row.name+':'+row.checksum).join('\n'))===ledger);
  return ledger;
}

export function checkNativeInputs(raw,retirement) {
  requireProof(Buffer.isBuffer(raw) && Buffer.isBuffer(retirement) &&
    sha(raw)==='4bc1869d078451cdd40954c88d4338a390e3049eb6dac24a9c1c9f00d91772e1' &&
    sha(retirement)==='d832114535a530a24ea0add829ca482e83b321a2c00f893e5f763807ae952953');
  const source=JSON.parse(raw), archive=JSON.parse(retirement), m=source.manifest;
  requireProof(source.id===checkpoint && source.deploymentId===checkpoint && source.targetCommit===previous &&
    source.remoteVerified===true && source.restoreVerified===true && source.localRestoreVerified===true &&
    source.independentRestoreVerified===false && source.lastDrill==null &&
    source.size===2407233665 && source.checksum==='d625a3eaecdc108f5d1d2cd04bc0e635ea5b3b6f06f5fb9698d99117d91745a6' &&
    equal(source.rollbackReleaseSet,images) && m.commit===previous && m.formatVersion===2 &&
    m.applicationTopology==='erp-only' && m.packageType==='COMPLETE' && m.sanitized===false &&
    m.components.every(c=>typeof c.path==='string' && !c.path.startsWith('inquiry/')) &&
    archive.format==='sabalan-retired-inquiry-archive/v1' &&
    archive.archiveSha256==='c0b89742157475d38e7711b1a216c556d1bdb9163da898fbdeceb9b6b203134d' &&
    equal(archive,m.inquiryRetirementArchive) && equal(archive,source.inquiryRetirementArchive));
  return Object.freeze({qaOnly:true,productionAdmission:false,previous,checkpoint,images,
    expectedBytes:source.size,expectedSha256:source.checksum,archiveSha256:archive.archiveSha256});
}

export function checkDatabaseBoundary(target,source,current,promoted) {
  const oid=v=>typeof v==='string' && /^[1-9][0-9]{0,9}$/.test(v);
  const cluster=v=>typeof v==='string' && /^[1-9][0-9]{0,19}$/.test(v);
  requireProof(typeof promoted==='boolean' && cluster(source.systemIdentifier) && cluster(target.systemIdentifier) &&
    target.systemIdentifier!==source.systemIdentifier && oid(source.oid) && oid(target.oid) && oid(current.oid) &&
    (promoted ? target.oid!==current.oid : target.oid===current.oid) &&
    /^[0-9a-f]{64}$/.test(target.markerSha256) && current.markerSha256===target.markerSha256 &&
    current.systemIdentifier===target.systemIdentifier && current.local===true && current.admitted===true &&
    current.name==='sabalanerp' && current.owner==='sabalanerp' && current.version==='15.16' &&
    current.locale==='en_US.utf8');
}
