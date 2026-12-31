import fs from 'node:fs';
import type { Prisma } from '@prisma/client';
import { catalogHash, type CatalogDatabaseIdentity, readProtectedCatalogRestore, sameCatalogDatabase } from './protectedCatalogPortability';

type Evidence = {
  source: CatalogDatabaseIdentity;
  target: CatalogDatabaseIdentity;
  receiptHash: string;
  reportHash: string;
  bootHash: string;
  selector?: string;
  backup?: string;
  transport?: string;
  role?: string;
};

const identity = (db: CatalogDatabaseIdentity) => catalogHash([db.name,db.systemIdentifier,db.oid].join(':'));

// The predecessor's ledger remains byte-identical. Only the authenticated
// copy on the isolated engine can prove the additional cross-cluster hop.
export function matchesRestoredQaCatalog(e: Evidence): boolean {
  return e.role === 'control' && e.backup === 'qa' && e.transport === 'native-postgres-v1'
    && /^[a-f0-9]{64}$/.test(e.selector || '')
    && e.bootHash === '45ded020859b08228db16b47bee1f1256c1cc2c79efd81837d053f5e7636e9dd'
    && e.reportHash === '315b6bbcdaaa794486800fcb16b152dc32030f7a6cf3610df791a670cda163ab'
    && e.receiptHash === 'd4e35647f17d6aed42460b550dc0d8a55c53231bd2f4a11e2e5e01d9d1ac87eb'
    && identity(e.source) === 'd901c478323bcf6567a9f786fa78170305d8ee6b44910daa78afedcc7ee5d1b7'
    && identity(e.target) === '561c9876a8475efa73c38cf633b92ca136d2bf5b2d38b6eb48432e1b55f5a08b';
}

// The caller still verifies the logical catalog projection and every
// subsequent local rollback certificate. This function grants no DDL.
export async function verifiedQaCatalogOrigin(tx: Prisma.TransactionClient, migration: string, logs: string,
  source: CatalogDatabaseIdentity, live: CatalogDatabaseIdentity, checkpoint?: CatalogDatabaseIdentity) {
  const env = process.env;
  if (env.SABALAN_BACKUP_TARGET !== 'qa' || env.BACKEND_RUNTIME_ROLE !== 'control'
    || migration !== '20261227100000_paper_delivery_receipt' || process.platform !== 'linux'
    || process.getuid?.() !== 0 || env.SMS_IR_API_URL !== 'http://127.0.0.1:9'
    || !/^qa-disabled-[a-zA-Z0-9]{32,}$/.test(env.SMS_IR_API_KEY || '')) return false;
  const file = '/run/sabalan-qa/verified.json';
  const mounts = fs.readFileSync('/proc/self/mountinfo','utf8').split('\n')
    .map(line => line.split(' ')).filter(parts => parts[4] === file);
  if (mounts.length !== 1 || !mounts[0][5].split(',').includes('ro') || fs.realpathSync(file) !== file) return false;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== 0 || (stat.mode & 0o7777) !== 0o600 || stat.size > 4096) return false;
  const raw = fs.readFileSync(file,'utf8');
  const target = {name:'sabalanerp',systemIdentifier:live.systemIdentifier,oid:'119501'};
  if (!matchesRestoredQaCatalog({source,target,role:env.BACKEND_RUNTIME_ROLE,backup:env.SABALAN_BACKUP_TARGET,
    transport:env.SABALAN_DATABASE_TRANSPORT, selector:env.SABALAN_QA_PLAN_SHA256,
    bootHash:catalogHash(fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()),
    reportHash:catalogHash(raw),receiptHash:catalogHash(logs)})) return false;
  const report = JSON.parse(raw);
  if (report.oid !== target.oid || report.phase !== 'verified'
    || report.qaOnly !== true || report.productionAdmission !== false) return false;
  if (!sameCatalogDatabase(checkpoint ?? live, target)) {
    // A second QA checkpoint may follow the first exercised rollback.
    // Verify both the first copy and the intervening database exchange.
    if (!checkpoint) return false;
    const prior = readProtectedCatalogRestore('/app/recovery-coordination');
    if (!prior || !sameCatalogDatabase(prior.database,checkpoint)
      || !sameCatalogDatabase(prior.source.database,target) || prior.source.migrationName !== migration
      || prior.source.physicalColumns !== null || prior.source.receiptSha256 !== catalogHash(logs)) return false;
    const finished = await tx.recoveryOperation.findUnique({
      where: {id:prior.operationId}, select: {status:true,source:true,encryptedSha256:true},
    });
    if (finished?.source !== 'RESTORED' || finished.status !== 'COMPLETED'
      || finished.encryptedSha256 !== prior.checkpointSha256) return false;
  }
  const restored = await tx.recoveryOperation.findUnique({
    where: {id:'qa-production-copy-d3faa79f-c369-4bcc-b489-58754373becb'},
    select: {status:true,source:true,packageType:true,encryptedSha256:true,completedAt:true},
  });
  return restored?.source === 'RESTORED' && restored.status === 'COMPLETED' && restored.packageType === 'COMPLETE'
    && restored.encryptedSha256 === report.expectedSha256 && restored.completedAt?.toISOString() === '2026-12-31T10:33:29.507Z';
}
