const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
module.exports = async function seed({ load, db, f }, bounced) {
  const { readCustomerWorkspace, recordCustomerAccountOperation, recordCustomerWorkspaceTreasury } = load(
    './src/services/accountingCustomerWorkspace',
  );
  const {
    provisionCustomerAccountingProfile,
    createControlTransferPolicyPrisma,
    recognizeCustomerSalePrisma,
    createAccountingTaxRulePrisma,
  } = load('./src/services/accountingCustomerTreasuryPrisma');
  const { hashCustomerTreasuryEvidence } = load('./src/services/accountingCustomerTreasury');
  const { customer, candidates, actor, loading, financeIds } = await db.$transaction(
    (tx) => load('./src/services/__tests__/tripInvoiceFixture').tripInvoiceFixture(tx, f.common.occurredAt, 8),
    { timeout: 60000 },
  );
  const id = 'customer:' + customer.id,
    customerId = customer.id,
    historic = randomUUID();
  const newNumber = 'INV-' + randomUUID();
  if (!bounced) {
    const snapshot = await readCustomerWorkspace(f.db, {
      id,
      asOf: new Date(),
      userId: f.actor.id,
      openingBasisAt: f.common.occurredAt,
    });
    await recordCustomerAccountOperation(f.db, id, {
      ...f.common,
      kind: 'OPENING',
      amountRials: 3000n,
      idempotencyKey: randomUUID(),
      openingReview: {
        expectedSnapshotHash: snapshot.openingSnapshotHash,
        identityConfirmed: true,
        totalConfirmed: true,
        lines: [
          {
            key: 'unmatched',
            kind: 'RECEIVABLE',
            amountRials: 3000n,
            existingSourceIds: [],
            reference: 'مانده معتبر؛ انتساب در حال بررسی',
          },
        ],
      },
    });
  }
  const netRials = bounced ? 4500n : 1500n;
  await provisionCustomerAccountingProfile(f.db, {
    legalEntityId: f.book.legalEntityId,
    relationshipId: historic,
    relationshipVersion: 1,
    partySourceId: customerId,
    displayName: 'مشتری',
    approvedAt: f.common.occurredAt,
    evidence: { contractId: historic },
    actor: f.actor,
  });
  const manager = { ...f.actor, profile: 'ACCOUNTING_MANAGER' };
  const policy = await createControlTransferPolicyPrisma(f.db, {
    contractId: historic,
    version: 1,
    carriage: 'CONTRACTUAL_EXCEPTION',
    recognitionPoint: 'EXPLICIT_EXCEPTION',
    exceptionReason: 'شرط اقتصادی تأییدشده برای آزمون',
    exceptionTerms: [{ productRowId: 'row', quantity: '1', netRials: String(netRials), costRials: '0' }],
    exceptionOccurredAt: new Date('2026-10-03'),
    effectiveFrom: new Date('2026-01-01'),
    actor: manager,
  });
  const evidence = {
    id: policy.id,
    version: 1,
    type: 'CONTRACTUAL_EXCEPTION',
    occurredAt: new Date('2026-10-03'),
    contractId: historic,
    contractVersion: 1,
    productRows: [{ id: 'row', quantity: '1' }],
  };

  const command = {
    bookId: f.book.id,
    fiscalYearId: f.year.id,
    periodId: f.common.periodId,
    contractId: historic,
    contractVersion: 1,
    partySourceId: customerId,
    partyDisplayName: 'مشتری',
    commercialInvoiceNumber: 'sample',
    transferredAt: new Date('2026-10-03'),
    dueAt: f.common.occurredAt,
    policy: {
      id: policy.id,
      version: 1,
      carriage: 'CONTRACTUAL_EXCEPTION',
      recognitionPoint: 'EXPLICIT_EXCEPTION',
    },
    evidence: { ...evidence, hash: hashCustomerTreasuryEvidence(evidence) },
    lines: [
      {
        id: 'row',
        productRowId: 'row',
        description: 'فاکتور قدیمی',
        quantity: '1',
        netRials,
        taxRials: 0n,
        costRials: 0n,
        taxRule: { id: 'exempt', version: 1, citation: 'قاعده معافیت آزمون', rateBasisPoints: 0, exempt: true },
      },
    ],
    accounts: {
      receivable: f.rule.receivableAccountId,
      revenue: f.rule.revenueAccountId,
      outputTax: f.rule.outputTaxAccountId,
      inventory: f.rule.inventoryAccountId,
      cost: f.rule.costAccountId,
    },
    postingRule: { id: f.rule.id, version: 1 },
    actor: f.actor,
    idempotencyKey: randomUUID(),
    correlationId: randomUUID(),
  };
  const newRecord = await f.db.accountingFinancialRecord.create({
    data: {
      kind: 'INVOICE_CANDIDATE',
      sourceKind: 'SALES_CONTRACT',
      customerId,
      contractId: command.contractId,
      amount: String(netRials),
      systemInvoiceNumber: newNumber,
      systemInvoiceDate: new Date('2026-10-03'),
      financiallyApprovedAt: new Date('2026-10-03'),
      financiallyApprovedBy: f.actor.id,
      createdBy: f.actor.id,
    },
  });
  await createAccountingTaxRulePrisma(f.db, {
    legalEntityId: f.book.legalEntityId,
    code: 'exempt',
    version: 1,
    effectiveFrom: f.year.startsAt,
    citation: 'قاعده معافیت آزمون',
    invoiceType: 'SALE',
    invoicePattern: 'ORIGINAL',
    exempt: true,
    exemptionReason: 'معافیت فقط برای آزمون یکپارچه',
    rateBasisPoints: 0,
    allocationRule: 'PER_LINE',
    roundingRule: 'HALF_UP_IRR',
    actor: manager,
  });
  const approved = { ...command, commercialInvoiceNumber: newNumber, financialRecordId: newRecord.id };
  assert.equal((await recognizeCustomerSalePrisma(f.db, approved)).kind, 'POSTED');

  let invoice, cheque;
  if (bounced) {
    const read = () => readCustomerWorkspace(db, { id, asOf: new Date(), userId: f.actor.id });
    const post = (body) => recordCustomerWorkspaceTreasury(db, id, body);
    const common = { ...f.common, occurredAt: new Date('2026-10-04'), allocations: [] };
    await post({
      ...common,
      kind: 'RECEIPT',
      amountRials: 3000n,
      idempotencyKey: randomUUID(),
      parts: [
        {
          key: 'original',
          kind: 'CHECK',
          financialAccountId: f.financial.id,
          ledgerAccountId: f.checks.id,
          amountRials: 3000n,
          check: { serialNumber: 'original', bankName: 'بانک', dueAt: common.occurredAt },
        },
      ],
    });
    const initial = await read();
    cheque = initial.receipts[0];
    invoice = initial.openItems.find((item) => item.invoiceId);
    await post({
      ...common,
      kind: 'ALLOCATION',
      amountRials: 0n,
      receiptId: cheque.id,
      idempotencyKey: randomUUID(),
      allocations: [{ openItemId: invoice.id, amountRials: 3000n }],
    });
    await post({
      ...common,
      kind: 'CHECK_SETTLE',
      receiptId: cheque.id,
      expectedSequence: 1,
      amountRials: 0n,
      unpaidRials: 3000n,
      idempotencyKey: randomUUID(),
      financialAccountId: f.financial.id,
    });
  }
  await recordCustomerWorkspaceTreasury(db, id, {
    ...f.common,
    kind: 'RECEIPT',
    occurredAt: new Date('2026-10-06'),
    amountRials: 5000n,
    financialAccountId: f.financial.id,
    bankLedgerId: f.bank.id,
    allocations: [],
    idempotencyKey: randomUUID(),
  });
  const contractId = (await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: financeIds[0] } }))
    .contractId;

  return { invoice, cheque, id, candidates, actor, loading, contractId, newNumber };
};
