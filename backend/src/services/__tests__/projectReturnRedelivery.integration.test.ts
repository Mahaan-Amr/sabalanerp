import { redeliveryHistory } from '../projectReturnRedelivery';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryConcurrencyDatabase } from './shipmentStatementConcurrency/database';
import { createConcurrentPricingFixture, seedCanonicalContractTemplate } from './shipmentStatementConcurrency/pricingFixture';
import { createAuthorizedActorFixture } from './shipmentStatementConcurrency/authorityFixture';
import { decideAccountingDispatchCandidate, finalizeCanonicalLoadingAllocations } from '../dispatchAllocation';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { shipmentQuantityEvidenceIntegrityHash, readShipmentQuantityProjection } from '../shipmentQuantityProjectionStore';

const url = process.env.ACCOUNTING_LEDGER_TEST_DATABASE_URL;
test('full exit with a partial redelivery issues a distinct sale once at the approved price', { skip: !url, timeout: 350000 }, async () => {
  const temp = await createTemporaryConcurrencyDatabase({ repositoryRoot: path.resolve('..'), sourceDatabaseUrl: url!, migrateEmptySchema: true });
  const db = temp.client();
  try {
    await seedCanonicalContractTemplate(db, temp.runId);
    const f = await createConcurrentPricingFixture(db, temp.runId, temp.databaseUrl, { activateCutover: false });
    const loadingId = f.loadings[0].id;
    const item = await db.logisticsLoadingLine.findFirstOrThrow({ where: { loadingId } });
    const contractId = item.sourceContractId!;
    const balance = async () => (await readShipmentQuantityProjection(db, { contractId })).rows[0].quantities?.availableToLoad;
    const append = async (id: string, kind: 'PHYSICAL_EXIT' | 'ALLOCATION_FINALIZED' | 'EXCESS_RETURN_FINALIZED') => {
      const now = new Date();
      const returned = kind === 'EXCESS_RETURN_FINALIZED';
      const event = { id, kind, productRowId: item.productRowId!, contractId, contractItemId: item.sourceContractItemId!,
        unit: item.unit, quantity: returned ? '1.000' : '2.000', sourceId: id, sourceVersion: 1,
        sourceType: returned ? 'STONE_EXCESS_RETURN_ALLOCATION' : kind === 'PHYSICAL_EXIT' ? 'GUARD_PHYSICAL_EXIT' : 'LOGISTICS_ALLOCATION_REVISION',
        effectiveAt: now.toISOString(), recordedAt: now.toISOString(), integrityHash: '',
        ...(returned && { dispatchEvidenceId: 'original-exit', metadata: { disposition: 'REDELIVERY', returnCaseId: 'case-564',
          projectReturnDraftId: 'draft-564', actorId: f.actorId, itemId: 'item-564', originalRials: '500', originalQuantity: '1' } }),
      };
      await db.shipmentQuantityEvidence.create({ data: { ...event, effectiveAt: now, recordedAt: now, integrityHash: shipmentQuantityEvidenceIntegrityHash(event) } });
    };
    await append('original-load', 'ALLOCATION_FINALIZED');
    await append('original-exit', 'PHYSICAL_EXIT');
    assert.equal(await balance(), '0.000');
    await append('partial-return', 'EXCESS_RETURN_FINALIZED');
    assert.equal(await balance(), '1.000');
    const finalize = () => finalizeCanonicalLoadingAllocations(db, { loadingId, actorId: f.actorId, effectiveAuthority: f.effectiveAuthority, idempotencyKey: 'replacement-564' });
    const first = await finalize();
    assert.equal((await finalize()).id, first.id);
    assert.equal(await balance(), '0.000');
    const { actor, authority } = await createAuthorizedActorFixture(db, { runId: temp.runId, workspace: 'accounting',
      feature: 'accounting_dispatch_candidates_manage', workspacePermission: 'admin' });
    const revision = first.revisions[0];
    await decideAccountingDispatchCandidate(db, { candidateId: revision.candidate!.id, action: 'ACCEPT',
      actorId: actor.id, effectiveAuthority: authority, idempotencyKey: 'accept-564' });
    const invoices = createSalesInvoiceService(db, async () => Buffer.from('%PDF-test-invoice'));
    const issue = () => invoices.issue({ actorId: actor.id, workspace: 'accounting', queueTurnId: revision.queueTurnId }, loadingId, 'replacement-sale-564');
    assert.equal((await issue()).id, (await issue()).id);
    const history = await redeliveryHistory(db, 'draft-564');
    assert.equal(history.length, 1);
    assert.ok(history[0].invoiceNumber);
    assert.equal(history[0].quantity, '1');
    assert.equal(history[0].evidenceId, 'partial-return');
  } finally {
    await db.$disconnect();
    await temp.cleanup();
  }
});
