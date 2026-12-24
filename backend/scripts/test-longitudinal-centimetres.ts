import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prisma as db } from '../src/lib/prisma';
import { createContract } from '../src/services/contractService';
import { approveOrdinarySales, markCustomerAcceptance } from '../src/services/ordinaryContractLifecycle';
import { executeAccountingAction } from '../src/services/accountingService';
import { selectLoadingTransport } from '../src/services/personalLoadingPickup';
import {
  saveCanonicalAllocationDraft,
  finalizeCanonicalLoadingAllocations,
  decideAccountingDispatchCandidate,
} from '../src/services/dispatchAllocation';
import { readShipmentQuantityProjection } from '../src/services/shipmentQuantityProjectionStore';
import { PhysicalGateExitService } from '../src/services/physicalGateExit';
import { DispatchConfirmationService } from '../src/services/dispatchConfirmation';
import { createSalesInvoiceService } from '../src/services/salesDispatchInvoice/service';

// This scenario commits. Only run it in a disposable copy of sabalanerp-local.
// The invoice renderer is stubbed. No biometric device, OTP or SMS provider is involved.
async function run() {
  const target = new URL(process.env.DATABASE_URL || '');
  assert.equal(target.host, '127.0.0.1:55432');
  assert.match(target.pathname, /^\/sabalanerp_qa_metres_[a-f0-9]{12}$/);
  const [identity] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assert.equal('/' + identity.name, target.pathname);
  const { getDeliveryTargetAmount, setDeliveryProductAmount } = await import(
    '../../frontend/src/features/contract-creation/utils/deliveryScheduleController'
  );
  const { createContractAutosaveDraft, parseContractAutosaveDraft } = await import(
    '../../frontend/src/features/contract-creation/utils/contractDraftStorage'
  );
  const { loadingQuantity, normalizeLoadingMetres } = await import(
    '../../frontend/src/features/logistics/loadingQuantity'
  );
  assert.equal(normalizeLoadingMetres('12.345'), '12.35');
  assert.equal(normalizeLoadingMetres('12.344'), '12.34');
  assert.equal(normalizeLoadingMetres('58.39999999999999'), '58.4');
  const id = randomUUID();
  const user = await db.user.create({
    data: {
      id,
      username: id,
      email: id + '@example.invalid',
      password: 'disabled',
      firstName: 'QA',
      lastName: 'Metres',
      role: 'ADMIN',
    },
  });
  const customer = await db.crmCustomer.create({
    data: {
      firstName: 'QA',
      lastName: 'Metres',
      phoneNumbers: { create: { number: '09123456789', type: 'MOBILE', isPrimary: true } },
    },
  });
  const project = await db.projectAddress.create({
    data: { customerId: customer.id, projectName: id, address: 'QA' },
  });
  const department = await db.department.findFirstOrThrow();
  const product = await db.product.findFirstOrThrow();
  const rowId = 'contract-row-' + randomUUID();
  const row = {
    rowId,
    productId: product.id,
    productType: 'longitudinal',
    length: 80,
    lengthUnit: 'cm',
    originalLength: 0.8,
    width: 40,
    widthUnit: 'cm',
    thickness: 2,
    quantity: 180,
    squareMeters: 57.6,
    totalPrice: 576000,
    originalTotalPrice: 576000,
    stoneName: 'QA 101225',
    pricePerSquareMeter: 10000,
    cuttingCost: 0,
    totalSubServiceCost: 0,
    finishingCost: 0,
    isMandatory: false,
    isCut: false,
    meta: { isLayer: false },
    longitudinalPolicyInput: {
      calculationPolicyVersion: 'calculation-v1',
      packingPolicyVersion: 'packing-v1',
      pricingPolicyVersion: 'pricing-v1',
      roundingPolicyVersion: 'rounding-v1',
      sourceBatchId: rowId + ':batch',
      motherWidthMeters: '0.4',
      widthMeters: '0.4',
      lengthMeters: '0.8',
      quantity: 180,
      lastManualField: 'quantity',
      lastManualDimension: 'length',
      lengthDisplayUnit: 'cm',
      widthDisplayUnit: 'cm',
      baseRateToman: '10000',
      mandatoryEnabled: false,
      mandatoryPercentage: '20',
      rememberedMandatoryPercentage: '20',
      sawKerfEnabled: false,
      sawKerfMeters: '0.003',
      calibrationEnabled: false,
      calibrationSelection: 'automatic',
      longitudinalCutRateToman: '0',
      calibrationCutRateToman: '0',
    },
  };
  assert.equal(
    getDeliveryTargetAmount({ ...row, length: 0.335, lengthUnit: 'm', quantity: 3 } as never),
    1.01,
  );
  const total = getDeliveryTargetAmount(row as never);
  assert.equal(total, 144);
  const delivery = setDeliveryProductAmount({ products: [] } as never, [row as never], 0, total);
  const data = {
    contractKind: 'collaboration',
    customerId: customer.id,
    projectId: project.id,
    customer,
    project,
    products: [row],
    deliveries: [delivery],
    serviceRows: [],
    discount: null,
    payment: { currency: 'تومان', totalContractAmount: 576000, payments: [] },
  };
  const draft = createContractAutosaveDraft({ wizardData: data as never, currentStep: 5 });
  const saved = parseContractAutosaveDraft(JSON.stringify(draft))!.wizardData;
  assert.equal(saved.deliveries[0].products[0].quantity, 144);
  console.log('autosave + restore', total);
  const contract = await createContract(
    {
      title: id,
      titlePersian: 'آزمون متراژ',
      content: 'QA Metres',
      customerId: customer.id,
      departmentId: department.id,
      totalAmount: 576000,
      currency: 'تومان',
      contractData: saved,
      _relations: {
        items: [
          {
            productId: product.id,
            productRowId: rowId,
            productType: 'longitudinal',
            quantity: 180,
            unitPrice: 10000,
            totalPrice: 576000,
            originalTotalPrice: 576000,
          },
        ],
        deliveries: [
          {
            deliveryDate: new Date().toISOString(),
            deliveryAddress: project.address,
            products: [{ productId: product.id, productRowId: rowId, quantity: total }],
          },
        ],
      },
    },
    user.id,
  );
  assert.equal(contract.status, 'DRAFT');
  const contractId = contract.id;
  const item = await db.contractItem.findFirstOrThrow({ where: { contractId } });
  const persisted = await db.deliveryProduct.findFirstOrThrow({ where: { productRowId: rowId } });
  assert.equal(item.quantity.toString(), '180');
  assert.equal(persisted.quantity.toString(), '144');
  console.log(
    'contract',
    contract.status,
    'pieces',
    item.quantity.toString(),
    'metres',
    persisted.quantity.toString(),
  );
  await db.$transaction((tx) =>
    approveOrdinarySales(tx, contractId, id, undefined, contract.commercialRevision),
  );
  const signed = await db.$transaction((tx) =>
    markCustomerAcceptance(tx, {
      contractId,
      revision: contract.commercialRevision,
      actorId: id,
      method: 'PAPER',
    }),
  );
  assert.equal(signed.status, 'SIGNED');
  console.log('signed');
  const actor = {
    userId: id,
    role: 'ADMIN',
    effectiveAuthority: {
      actorRole: 'ADMIN',
      workspace: 'accounting',
      workspacePermission: 'admin',
      feature: 'accounting_records_approve_void',
      featurePermission: 'edit',
    },
  };
  const created = await executeAccountingAction(
    { kind: 'CREATE_INVOICE', contractId, mode: 'FROM_CONTRACT_TOTAL', idempotencyKey: id + ':create' },
    actor,
  );
  const invoiceId = (created.affected as { financialRecordIds: string[] }).financialRecordIds[0];
  const invoice = await db.accountingFinancialRecord.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { invoiceItems: true },
  });
  assert.equal((invoice.sourceSnapshot as any).longitudinalMetresByRow[rowId], '144');
  assert.equal(invoice.invoiceItems[0].quantity.toString(), '180');
  console.log('financial draft', invoice.status, invoice.amount.toString(), invoice.currency);
  await executeAccountingAction(
    {
      kind: 'APPROVE_FINANCIAL_INVOICE',
      invoiceId,
      systemInvoiceNumber: String(Date.now()),
      systemInvoiceDate: new Date().toISOString().slice(0, 10),
      sepidarAmount: invoice.amount.toString(),
      idempotencyKey: id + ':approve',
      correlationId: id,
    },
    actor,
  );
  const approved = await db.accountingFinancialRecord.findUniqueOrThrow({ where: { id: invoiceId } });
  assert(approved.financiallyApprovedAt);
  assert.equal(approved.status, 'ISSUED');
  const pricing = await db.contractApprovedPricingRow.findFirstOrThrow({ where: { productRowId: rowId } });
  assert.equal(pricing.contractedQuantity.toString(), '144');
  console.log('financial approved', approved.status, pricing.contractedQuantity.toString(), pricing.unit);
  async function check(available: string, reserved: string, exited: string) {
    const projection = await readShipmentQuantityProjection(db, { contractId });
    const result = projection.rows.find((r) => r.contractItemId === item.id)!;
    console.log('projection', result.health, JSON.stringify(result.quantities));
    assert.equal(result.health, 'CURRENT');
    assert.equal(result.quantities!.availableToLoad, available);
    assert.equal(result.quantities!.finalizedReserved, reserved);
    assert.equal(result.quantities!.physicallyDispatched, exited);
  }
  await check('144.000', '0.000', '0.000');
  for (const [count, expected] of [
    [107, '85.6'],
    [73, '58.4'],
  ] as const) {
    const quantity = normalizeLoadingMetres(
      loadingQuantity({
        mode: 'linear',
        khatRas: '۰٫۸',
        pieceCount: String(count),
        plus: '0',
        minus: '0',
        quantity: '',
      })!,
    );
    assert.equal(quantity, expected);
    const loading = await db.logisticsLoading.create({
      data: {
        loadingNumber: 'QA-' + randomUUID(),
        customerId: customer.id,
        projectId: project.id,
        createdBy: id,
        lines: {
          create: {
            sourceContractId: contractId,
            sourceContractItemId: item.id,
            productRowId: rowId,
            productId: product.id,
            quantity,
            unit: 'meter',
            sourceSnapshot: { contractNumber: contract.contractNumber },
          },
        },
      },
    });
    const loadingId = loading.id;
    const { turn } = await selectLoadingTransport(db, { loadingId, actorId: id, mode: 'PERSONAL' });
    assert(turn);
    const allocate = (amount: string) =>
      saveCanonicalAllocationDraft(db, {
        loadingId,
        actorId: id,
        queueTurnId: turn.id,
        lines: [{ sourceContractItemId: item.id, quantity: amount, unit: 'meter', pieceCount: count }],
      });
    const finalize = () =>
      finalizeCanonicalLoadingAllocations(db, {
        loadingId,
        idempotencyKey: randomUUID(),
        actorId: id,
        effectiveAuthority: { actorRole: 'ADMIN', workspace: 'logistics', workspacePermission: 'edit' },
      });
    if (count === 73) {
      await allocate('58.41');
      await assert.rejects(finalize(), /ماندهٔ قابل بارگیری/);
      console.log('over-allocation rejected');
      await check('58.400', '0.000', '85.600');
    }
    await allocate(quantity);
    const batch = await finalize();
    const line = await db.logisticsAllocationRevisionLine.findFirstOrThrow({
      where: { revisionId: batch.revisions[0].id },
    });
    assert.equal(line.quantity.toString(), expected);
    assert.equal(
      (await db.logisticsLoading.findUniqueOrThrow({ where: { id: loadingId } })).status,
      'FINALIZED',
    );
    console.log('finalized', count, line.quantity.toString());
    if (count === 107) await check('58.400', '85.600', '0.000');
    else await check('0.000', '58.400', '85.600');
    const candidateId = batch.revisions[0].candidate!.id;
    await decideAccountingDispatchCandidate(db, {
      candidateId,
      action: 'ACCEPT',
      idempotencyKey: randomUUID(),
      actorId: id,
    });
    const waybill = await db.accountingDispatchWaybill.findFirstOrThrow({ where: { candidateId } });
    await createSalesInvoiceService(db, async () => Buffer.from('QA')).issue(
      { actorId: id, workspace: 'accounting' },
      loadingId,
      randomUUID(),
    );
    const confirmation = new DispatchConfirmationService(db, {
      connector: {} as never,
      vault: {} as never,
      otpSecret: randomUUID(),
      sendOtp: async () => assert.fail('unexpected OTP'),
    });
    const session = await confirmation.startSession({
      waybillId: waybill.id,
      actorId: id,
      workstationId: 'ACCOUNTING-WEB',
    });
    const authorization = await db.dispatchExitAuthorization.findUniqueOrThrow({
      where: { sessionId: session.id },
    });
    const gate = new PhysicalGateExitService(db, { sendBuyerSms: async () => assert.fail('unexpected SMS') });
    await gate.recordExit({
      authorizationId: authorization.id,
      actorId: id,
      idempotencyKey: randomUUID(),
      correlationId: randomUUID(),
      effectiveAuthority: { workspace: 'security' },
    });
    if (count === 107) await check('58.400', '0.000', '85.600');
    else await check('0.000', '0.000', '144.000');
  }
  console.log('PASS');
}
run().catch((error) => {
  console.error(
    error.message,
    error.technicalDetail,
    error.conflicts?.slice(0, 2),
    error.stack
      ?.split('\n')
      .filter((l: string) => l.includes(' at '))
      .slice(0, 5),
  );
  process.exitCode = 1;
});
