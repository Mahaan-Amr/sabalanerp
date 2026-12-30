import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';

export const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
export const hash = value=>sha(JSON.stringify(value));
export const digest = value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const image = value=>typeof value==='string' && /^sha256:[a-f0-9]{64}$/.test(value);
export function check(value) { if (!value) throw new Error('ERP_READER_PREVIEW_UNPROVEN'); }

// Only the private definition serializer uses the inventory schema. No live
// heartbeat, live inventory event, index or permission to replace readers.
export function previewInventory(scope,original,{observedAt,nonce}) {
  const {deploymentId,releaseId,targetCommit,maintenanceSha256,operatorPlanSha256,publicationSha256,
    rollbackReleaseSet:images,controlImage,databaseOid,systemIdentifier,socketGid,maintenanceImages} = scope;
  const {content,contentSha256} = maintenanceImages;
  check(typeof releaseId==='string' && /^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(releaseId) &&
    deploymentId==='deploy-'+releaseId && typeof targetCommit==='string' && /^[a-f0-9]{40}$/.test(targetCommit) &&
    [databaseOid,systemIdentifier].every(v=>typeof v==='string' && /^[1-9][0-9]*$/.test(v)) &&
    Number.isSafeInteger(socketGid) && socketGid>0 && Number.isSafeInteger(observedAt) && observedAt>0 &&
    [maintenanceSha256,operatorPlanSha256,publicationSha256,contentSha256,nonce].every(digest) &&
    maintenanceImages.planSha256===maintenanceSha256 && content.applicationCommit===targetCommit &&
    same(content.target,{composeFile:'docker-compose.prod.yml',qaPlanSha256:null}) &&
    image(controlImage) && content.images.backend.image===controlImage);
  const roles=Object.keys(images).sort();
  check(same(roles,['backend',...(Object.hasOwn(images,'clamav')?['clamav']:[]),'frontend','nginx','postgres']) &&
    roles.every(k=>image(images[k])) && controlImage!==images.backend);
  const rollbackReleaseSetSha256=hash(roles.map(k=>[k,images[k]]));
  const {rollbackBuildId,priorWorker,readers,carriers}=original;
  check(original.publicationSha256===publicationSha256 && digest(priorWorker) &&
    Array.isArray(readers) && readers.length>0 && Array.isArray(carriers) && carriers.length===2);
  const [worker,api]=carriers;
  const builds=new Set();
  for (const r of readers) {
    check(typeof r.buildId==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(r.buildId) &&
      !builds.has(r.buildId) && image(r.image) &&
      same(r,{service:r.service,buildId:r.buildId,image:r.image}) &&
      (r.service==='backend'?r.image===images.backend:r.service==='backend-api-'+sha(r.buildId).slice(0,48)));
    builds.add(r.buildId);
  }
  const retained=readers.filter(r=>r.service!=='backend');
  check((rollbackBuildId===null || builds.has(rollbackBuildId)) && retained.length===1 &&
    api.service===retained[0].service && api.image===retained[0].image && worker.service==='backend' &&
    worker.image===images.backend && worker.id!==api.id && worker.activeClaimSha256===priorWorker &&
    api.activeClaimSha256!==priorWorker);
  for (const {id,status,health,activeClaimSha256,mountsSha256,instanceSha256,lifetimeSha256} of carriers)
    check(status==='running' && health==='healthy' &&
      [id,activeClaimSha256,mountsSha256,instanceSha256,lifetimeSha256].every(digest));
  return {format:'sabalan-biometric-reader-inventory/v1',deploymentId,releaseId,targetCommit,maintenanceSha256,
    preview:{format:'sabalan-biometric-definition-preview/v1',operatorPlanSha256,contentSha256,databaseOid,
      systemIdentifier,socketGid,observedAt,nonce},rollbackReleaseSetSha256,publicationSha256,rollbackBuildId,
    priorWorker,previousBackend:images.backend,candidateBackend:controlImage,readers,carriers};
}

export function previewBinding(inventory,definitionSha256) {
  check(digest(definitionSha256) && inventory.preview.format==='sabalan-biometric-definition-preview/v1' &&
    !Object.hasOwn(inventory,'heartbeat'));
  const {deploymentId,releaseId,targetCommit,previousBackend:image,priorWorker:activeClaimSha256}=inventory;
  return {format:'sabalan-erp-worker-recovery/v1',deploymentId,releaseId,targetCommit,
    inventorySha256:hash(inventory),containerId:inventory.carriers[0].id,image,activeClaimSha256,definitionSha256};
}
