import { prisma } from '../lib/prisma';
import { legacyLoadingScope, planLegacyLoadingRepair } from '../services/legacyLoadingRepair';

// Discovery only. A maintenance operator must separately admit any write.
async function main() {
  if (process.argv.length !== 2) throw new Error('This command accepts no arguments and cannot apply repairs');
  const candidates = await prisma.salesContract.findMany({
    where: legacyLoadingScope, select: { id: true, contractNumber: true }, orderBy: { contractNumber: 'asc' },
  });
  for (const { id, contractNumber } of candidates) {
    try {
      const plan = await prisma.$transaction(async tx => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return planLegacyLoadingRepair(tx, id);
      }, { isolationLevel: 'RepeatableRead' });
      console.log(JSON.stringify({ status: plan.hold ? 'HELD_FOR_CORRECTION' : 'PLANNED', plan }));
    } catch (error) {
      console.log(JSON.stringify({ status: 'BLOCKED', contractNumber,
        reason: error instanceof Error ? error.message.split('\n')[0] : 'Evidence unavailable' }));
    }
  }
}

void main().catch(() => {
  console.error('Legacy loading discovery failed');
  process.exitCode = 1;
});
