import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { readCommitmentDetails, readCommitments, saveTarget } from '../sellerCommitments/service';
import { createSalesInvoiceService } from '../salesDispatchInvoice/service';
import { commercialPricingFixture, ordinaryFixture, partnerFixture, withFixture } from './dispatchCommitmentFixture';

const metric = 'ISSUED_INVOICES';

test('manager and seller reconcile only the attributed lines of a shared invoice, including repeated downloads before exit', async () => {
  await withFixture(async (tx, client) => {
    const {issue, management, personal, colleague, source, number, loading} = await ordinaryFixture(tx);
    const {month} = await readCommitments(client, personal, {});
    const query = {month, sellerId: personal.userId, metric};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    const invoice = await issue(new Date().toISOString(), source);
    const service = createSalesInvoiceService(client);
    for (let i = 0; i < 2; i++) await service.download({actorId: management.userId, workspace: 'accounting'}, loading.id, invoice.id, false, true);
    for (const access of [personal, management]) {
      const view = await readCommitments(client, access, query);
      assert.equal(view.commitments[0].actualToman, '2000000000');
      assert.equal(view.commitments[0].percentage, 50);
      const detail = await readCommitmentDetails(client, access, query);
      assert.deepEqual(detail.evidence.map(row => [row.reference,row.amountToman]), [[number.toString(), '2000000000']]);
      assert.doesNotMatch(JSON.stringify(detail), new RegExp(source.lines[1].contractNumber));
    }
    await assert.rejects(readCommitmentDetails(client, personal, {...query, sellerId: colleague.id}), {status: 403});
  });
});

test('a seller can reconcile a share of a mixed invoice while its protected source stays private', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, number, source} = await ordinaryFixture(tx);
    // Keep an ordinary Sales workspace grant but explicitly deny source contract detail.
    await tx.workspacePermission.deleteMany({where: {userId: personal.userId, workspace: 'accounting'}});
    await tx.featurePermission.create({data: {userId: personal.userId, workspace: 'sales', feature: 'sales_contracts_view', permissionLevel: 'none'}});
    const {month} = await readCommitments(client, personal, {});
    const query = {sellerId: personal.userId, metric, month};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    const invoice = await issue(new Date().toISOString(), source);
    const detail = await readCommitmentDetails(client, personal, query);
    assert.deepEqual(detail.evidence.map(row => row.amountToman), ['2000000000']);
    const serialized = JSON.stringify(detail);
    for (const value of [invoice.id, number.toString(), source.lines[0].key, source.lines[0].contractNumber, source.lines[0].label])
      assert.ok(!serialized.includes(value), 'disclosed protected source ' + value);
    await tx.featurePermission.deleteMany({where: {userId: personal.userId, feature: 'sales_contracts_view'}});
    const mixed = await readCommitmentDetails(client, personal, query);
    assert.ok(!JSON.stringify(mixed).includes(number.toString()));
    await tx.workspacePermission.deleteMany({where: {userId: management.userId, workspace: 'accounting'}});
    await tx.roleWorkspacePermission.deleteMany({where: {role: 'ADMIN', workspace: 'accounting'}});
    await tx.featurePermission.create({data: {userId: management.userId, workspace: 'logistics', feature: 'logistics_loadings_view', permissionLevel: 'none'}});
    const technicalAdmin = await readCommitmentDetails(client, management, query);
    assert.deepEqual(technicalAdmin.evidence.map(row => row.amountToman), ['2000000000']);
    assert.ok(!JSON.stringify(technicalAdmin).includes(invoice.id) && !JSON.stringify(technicalAdmin).includes(number.toString()));
    // The existing seller invoice route permits an active ordinary invoice once all contracts belong to this seller.
    await tx.salesContract.updateMany({where: {contractNumber: {in: source.lines.map(line => line.contractNumber)}}, data: {responsibleSellerId: personal.userId}});
    const own = await readCommitmentDetails(client, personal, query);
    assert.equal(own.evidence[0].reference, number.toString());
  });
});

test('a later void corrects the locked issue month and the authorized replacement starts at Tehran midnight', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, number, source} = await ordinaryFixture(tx);
    const query = {sellerId: personal.userId, metric};
    for (const month of ['1403-12', '1404-01']) await tx.sellerCommitmentRevision.create({
      data: {...query, month, revision: 1, targetToman: '4000000000', actorId: management.userId, requestId: randomUUID()},
    });
    const first = await issue('2025-03-20T20:29:59.999Z', source);
    const period = {...query, month: '1403-12'}, next = {...query, month: '1404-01'};
    const before = await readCommitments(client, personal, period);
    assert.ok(before.locked);
    assert.equal(before.commitments[0].actualToman, '2000000000');
    const reason = 'اصلاح مقدار بار';
    await tx.salesDispatchInvoice.update({where: {id: first.id}, data: {voidedAt: new Date('2025-03-20T20:30:00Z'), voidedBy: management.userId, voidReason: reason}});
    const adjusted = {...source, currency: 'IRT', lines: source.lines.map((line,i) => i ? line : {...line, netAmount: '12345678901.123456789123'})};
    const replacement = await issue('2025-03-20T20:30:00Z', adjusted, number + 1n, first.id);
    for (const access of [personal, management]) {
      assert.equal((await readCommitments(client, access, period)).commitments[0].actualToman, '0');
      assert.equal((await readCommitments(client, access, next)).commitments[0].actualToman, '12345678901.123456789123');
      const [old] = (await readCommitmentDetails(client, access, period)).evidence;
      const [current] = (await readCommitmentDetails(client, access, next)).evidence;
      assert.deepEqual([old.reference,old.amountToman], [number.toString(), '0']);
      assert.deepEqual([current.reference,current.amountToman], [replacement.number.toString(), '12345678901.123456789123']);
      assert.match(old.note!, new RegExp(replacement.number.toString()));
      assert.match(current.note!, new RegExp(first.number.toString()));
      assert.ok(old.note!.includes(reason) && current.note!.includes(reason));
    }
  });
});

test('the Partner seller reconciles the internal wholesale invoice share without the customer resale price', async () => {
  await withFixture(async (tx, client) => {
    const {actorId, sellerId, number, caseNumber, invoice} = await partnerFixture(tx, client);
    const query = {sellerId, metric, month: '1405-07'};
    await tx.sellerCommitmentRevision.create({data: {...query, revision: 1, targetToman: '100', actorId, requestId: randomUUID()}});
    const personal = {userId: sellerId, departmentId: 'historical-department', role: 'USER', canManage: false, canCompany: false};
    for (const access of [personal, {...personal, userId: actorId, role: 'ADMIN', canCompany: true, canManage: true}]) {
      const {evidence} = await readCommitmentDetails(client, access, query);
      assert.deepEqual(evidence.map(entry => [entry.reference,entry.amountToman]), [[access.userId === sellerId ? caseNumber : number.toString(), '80']]);
      if (access.userId === sellerId) for (const secret of [invoice.id, number.toString()]) assert.ok(!JSON.stringify(evidence).includes(secret));
      assert.doesNotMatch(JSON.stringify(evidence), /RETAIL_ONLY/);
    }
  });
});

test('an invoice issued during Accounting absence credits the seller frozen with its commercial prices before realization', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, colleague, source} = await ordinaryFixture(tx);
    await commercialPricingFixture(tx, source, personal.userId, colleague.id);
    const {month} = await readCommitments(client, personal, {});
    const query = {sellerId: personal.userId, metric, month};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    await issue(new Date().toISOString(), source);
    assert.equal((await readCommitments(client, personal, query)).commitments[0].actualToman, '3070000000');
  });
});

test('a historical realization event establishes credit while unsupported assignments stay out of the invoice total', async () => {
  await withFixture(async (tx, client) => {
    const {issue, personal, management, colleague, source} = await ordinaryFixture(tx);
    const contract = await tx.salesContract.findUniqueOrThrow({where: {contractNumber: source.lines[0].contractNumber}});
    await tx.salesContract.update({where: {id: contract.id}, data: {realizedSellerId: null, createdBy: colleague.id, responsibleSellerId: colleague.id}});
    await tx.salesReportingEvent.create({data: {contractId: contract.id, eventType: 'REALIZED', sellerId: personal.userId,
      sourceKey: 'realized:' + contract.id, createdBy: personal.userId, effectiveAt: new Date('2025-01-01'), amount: '30000000000'}});
    const {month} = await readCommitments(client, personal, {});
    const query = {sellerId: personal.userId, metric, month};
    await saveTarget(client, management, {...query, targetToman: '4000000000', expectedRevision: 0, requestId: randomUUID()});
    await issue(new Date().toISOString(), source);
    assert.equal((await readCommitments(client, personal, query)).commitments[0].actualToman, '2000000000');
  });
});
