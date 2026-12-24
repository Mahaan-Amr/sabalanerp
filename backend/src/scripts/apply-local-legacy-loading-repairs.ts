import { readFile } from 'node:fs/promises';
import { prisma } from '../lib/prisma';
import { planLegacyLoadingRepair, repairLegacyLoading } from '../services/legacyLoadingRepair';

// Local only. Input is a reviewed subset of the discovery JSON lines.
// Only the contract id and fingerprint are used. Recompute all write inputs.
async function main() {
  const [path, actorId] = process.argv.slice(2);
  const target = new URL(process.env.DATABASE_URL || '');
  if (process.env.NODE_ENV !== 'development' || target.hostname !== '127.0.0.1'
    || target.port !== '55432' || target.pathname !== '/sabalanerp'
    || [...target.searchParams.keys()].some(key => key !== 'schema')
    || target.searchParams.getAll('schema').some(value => value !== 'public')) {
    throw new Error('Only sabalanerp-local is supported');
  }
  if (process.argv.length !== 4 || !path || !actorId) throw new Error('Expected reviewed JSONL path and local actor id');
  await prisma.user.findFirstOrThrow({ where: { id: actorId, isActive: true, role: 'ADMIN' }, select: { id: true } });
  const targets = new Map<string, string>();
  for (const line of (await readFile(path, 'utf8')).split(/\r?\n/).filter(Boolean)) {
    const { status, plan } = JSON.parse(line);
    if (status !== 'PLANNED' || plan?.hold !== false || typeof plan?.contractId !== 'string' || !plan.contractId
      || targets.has(plan.contractId) || !/^[a-f0-9]{64}$/.test(plan.fingerprint)) {
      throw new Error('Only unique planned contracts are accepted');
    }
    targets.set(plan.contractId, plan.fingerprint);
  }
  for (const [id, fingerprint] of targets) {
    const current = await planLegacyLoadingRepair(prisma, id);
    if (current.hold) throw new Error('Open sales correction prevents repair');
    if (current.fingerprint !== fingerprint) throw new Error('Review is stale');
    const key = `legacy-loading:${fingerprint}`;
    const contractNumber = await repairLegacyLoading(current, actorId, {
      reason: 'بازسازی شناسه و مانده بارگیری قرارداد قدیمی در محیط محلی',
      correlationId: key, idempotencyKey: key,
      effectiveAuthority: { actorRole: 'ADMIN', workspace: 'accounting', workspacePermission: 'ADMIN' },
    });
    console.log(JSON.stringify({ contractNumber, status: 'REPAIRED' }));
  }
}

void main().catch(error => {
  console.error('Local repair stopped. Earlier successful contracts remain committed.', error instanceof Error ? error.message : '');
  process.exitCode = 1;
});
