import { createDispatchInvoiceProduct } from './dispatchInvoiceProduct';
import { randomUUID } from "node:crypto";
import { sourceHash } from '../salesDispatchInvoice/source';
import { Prisma } from "@prisma/client";
import {
  approvedPricingRowIntegrityHash,
  approvedPricingVersionIntegrityHash,
  canonicalApprovedPricingHash,
} from "../approvedPricing/domain";
import { pricedAllocationIntegrityHash } from "../pricedAllocationLedger";

const json = (v: unknown) => v as Prisma.InputJsonValue;
export async function tripInvoiceFixture(tx: Prisma.TransactionClient, signedAt?: Date, priceScale = 1,
  singleTrip?: { ordered: number; shipped: number }) {
  const ordered = singleTrip?.ordered ?? 3;
  const shipped = singleTrip?.shipped ?? 1.25;
  const price = (amount: number) => (amount * priceScale).toFixed(12);
  const actor = await tx.user.create({
    data: {
      email: `invoice-${randomUUID()}@example.invalid`,
      username: randomUUID(),
      password: "test-not-login",
      firstName: "آزمون",
      lastName: "فاکتور",
      profile: { create: { phone: "09121234567" } },
      role: "ADMIN",
      isActive: true,
    },
  });
  const historicalTool = await tx.subService.create({ data: {
    code: `HIST-${randomUUID()}`, namePersian: "نیم لول", pricePerMeter: 70000,
  } });
  const customer = await tx.crmCustomer.create({ data: { firstName: "مشتری", lastName: "آزمون فاکتور" } });
  const { department, product } = await createDispatchInvoiceProduct(tx);
  const project = await tx.projectAddress.create({
    data: {
      customerId: customer.id,
      projectName: "پروژه آزمون فاکتور",
      address: "نشانی فرضی",
    },
  });
  const loading = await tx.logisticsLoading.create({
    data: {
      loadingNumber: `INVOICE-TEST-${randomUUID()}`,
      customerId: customer.id,
      projectId: project.id,
      status: "FINALIZED",
      createdBy: actor.id,
    },
  });
  const batch = await tx.logisticsAllocationBatch.create({
    data: {
      loadingId: loading.id,
      idempotencyKey: randomUUID(),
      finalizedBy: actor.id,
    },
  });
  const financeIds: string[] = [];
  const candidates: string[] = [];
  const vehicle = await tx.externalVehicle.create({
    data: {
      vehicleType: "آزمون",
      statusRecordedBy: actor.id,
      createdBy: actor.id,
    },
  });
  let openTrip: { snapshot: unknown; revision: { id: string } } | undefined;
  for (let index = 0; index < (singleTrip ? 1 : 3); index++) {
    const rowId = randomUUID(),
      contractId = randomUUID(),
      versionId = randomUUID(),
      itemId = randomUUID();
    const sourceSnapshot = {
      currency: index === 0 ? "TOMAN" : "RIAL",
      customerId: customer.id,
      contractData: {
        project: { projectName: `پروژه ${index}`, address: `نشانی ذخیره‌شدهٔ قرارداد ${index}`,
          projectManagerName: "مدیر آزمون", projectManagerNumber: "09120000000" },
        products: [
          {
            rowId,
            stoneName: `سنگ مصوب ${index}`,
            length: "1.2",
            lengthUnit: "m",
            width: "40",
            widthUnit: "cm",
            description: "شرح ذخیره‌شده",
            originalTotalPrice: 13,
            totalPrice: ordered * 10 * priceScale,
            unitPrice: 11,
            tools: [{ code: "TEST-TOOL", name: "ابزار نیم‌لول",
              computedMeters: 2, pricePerMeter: 4, totalPrice: 8 },
              { toolId: historicalTool.id, code: "923218", name: index === 1 ? "نیم لول با ارز ریالی" : undefined, computedMeters: 155,
                totalPrice: 7750000, edges: { front: true, left: true } },
              { name: "ابزار رایگان تاریخی", computedMeters: 3, pricePerMeter: 0, totalPrice: 0 },
              { name: "ابزار نرخ نامعلوم", computedMeters: 3 },
              { toolId: historicalTool.id, name: "نام تاریخی ابزار", computedMeters: 2, pricePerMeter: 6, totalPrice: 12 },
              { name: "ارز تاریخی ریالی", computedMeters: 2, totalPrice: 1000000, currency: "IRR" },
              { name: "مبنای نامنطبق", computedMeters: 3, totalPrice: 600, calculationBase: "count" },
              { name: "حداقل مبهم", computedMeters: 3, totalPrice: 600, minimumQuantity: 5 },
            ],
            appliedSubServices: [{ name: "خدمت شمارشی تاریخی", calculationBase: "count", meter: 4, cost: 40 }],
            cuttingBreakdown: [{ type: "longitudinal", meters: 1, rate: 3, cost: 3 }],
            finishings: [
              { finishingId: 'length-finishing', name: 'پرداخت طولی رایگان', calculationBase: 'length', quantity: 9, unitPrice: 0, cost: 0 },
              { finishingId: 'count-finishing', name: 'پرداخت تعدادی رایگان', calculationBase: 'count', quantity: 12, unitPrice: 0, cost: 0 },
            ],
            finishingId: "test-finishing",
            finishingName: "ساب آزمون",
            finishingUnitPrice: 2,
            finishingCost: 6,
            squareMeters: ordered,
          },
          {
            rowId: `layer-${rowId}`, parentProductRowId: rowId,
            stoneName: 'لایه آزمون', length: '1.2', lengthUnit: 'm', width: '5', widthUnit: 'cm',
            quantity: 3, squareMeters: 0.18, totalPrice: 0,
            meta: { isLayer: true, layerEdges: { front: true },
              layerType: { name: 'لایه رایگان آزمون', pricePerLayer: 0 },
              layerInfo: { parentProductRowId: rowId, layerSetQuantity: 3, pricingQuantity: 3, calculationUnit: 'set' } },
          },
        ],
      },
    };
    const contract = await tx.salesContract.create({
      data: {
        id: contractId,
        ...(signedAt && { status: 'SIGNED' as const, commercialFlowVersion: 1, commercialRevision: 1,
          salesApprovalRevision: 1, customerAcceptanceRevision: 1, createdAt: signedAt }),
        contractNumber: `IT-${randomUUID()}`,
        title: "invoice test",
        titlePersian: "آزمون",
        content: "آزمون",
        customerId: customer.id,
        departmentId: department.id,
        createdBy: actor.id,
        responsibleSellerId: actor.id,
        currency: "TOMAN",
        totalAmount: ordered * 8 * priceScale,
        contractData: json(sourceSnapshot.contractData),
      },
    });
    await tx.contractItem.create({
      data: {
        id: itemId,
        contractId,
        productId: product.id,
        productRowId: rowId,
        quantity: ordered,
        unitPrice: 10 * priceScale,
        totalPrice: ordered * 10 * priceScale,
      },
    });
    const finance = await tx.accountingFinancialRecord.create({
      data: {
        kind: "INVOICE_CANDIDATE",
        sourceKind: "SALES_CONTRACT",
        contractId,
        customerId: customer.id,
        status: "ISSUED",
        amount: ordered * 8 * priceScale,
        currency: "TOMAN",
        createdBy: actor.id,
        financiallyApprovedAt: new Date(),
        financiallyApprovedBy: actor.id,
        sourceSnapshot: json(sourceSnapshot),
      },
    });
    financeIds.push(finance.id);
    const rowPayload = {
      versionId,
      contractId,
      sourceFinancialRecordId: finance.id,
      versionNumber: 1,
      contractItemId: itemId,
      productRowId: rowId,
      ordinal: 1,
      contractedQuantity: String(ordered),
      unit: "m2",
      canonicalAllInTotal: price(ordered * 10),
      discountEligible: true,
      componentEvidence: {
        base: price(ordered * 10),
        discountBasis: price(ordered * 10),
      },
    };
    const rowHash = approvedPricingRowIntegrityHash(rowPayload);
    const sourceEvidence = {
      contractNumber: contract.contractNumber,
      customer: { id: customer.id },
      project: { projectName: `پروژه ${index}` },
      financialApproval: {
        sourceSnapshotHash: canonicalApprovedPricingHash(sourceSnapshot),
      },
    };
    const root = {
      id: versionId,
      contractId,
      versionNumber: 1,
      sourceFinancialRecordId: finance.id,
      approvedAt: new Date(),
      approvedBy: actor.id,
      schemaVersion: 1,
      currency: "TOMAN",
      grossAmount: price(ordered * 10),
      discountAmount: price(ordered * 2),
      netAmount: price(ordered * 8),
      sourceEvidence,
      rowHashes: [rowHash],
    };
    const { rowHashes, ...rootData } = root;
    const version = await tx.contractApprovedPricingVersion.create({
      data: {
        ...rootData,
        sourceEvidence: json(sourceEvidence),
        origin: "FINANCIAL_APPROVAL",
        integrityHash: approvedPricingVersionIntegrityHash(root),
      },
    });
    const {
      versionId: _v,
      sourceFinancialRecordId: _f,
      versionNumber: _n,
      contractId: _c,
      ...rowData
    } = rowPayload;
    const pricingRow = await tx.contractApprovedPricingRow.create({
      data: {
        ...rowData,
        pricingVersionId: version.id,
        linkedContractItemId: itemId,
        integrityHash: rowHash,
      },
    });
    await tx.contractApprovedPricingHead.create({
      data: {
        contractId,
        currentVersionId: version.id,
        advancedAt: new Date(),
        advancedBy: actor.id,
      },
    });
    const admission = {
      driver: { firstName: "راننده", lastName: String(index) },
      plate: { plate: "۱۲-ب-۳۴۵" },
    };
    const makeTrip = async () => {
      const driver = await tx.externalDriver.create({
        data: {
          firstName: "آزمون",
          lastName: "راننده",
          nationalCode: String(Math.floor(Math.random() * 1e10)).padStart(
            10,
            "0",
          ),
          phone: "09120000000",
          statusRecordedBy: actor.id,
          createdBy: actor.id,
        },
      });
      const turn = await tx.guardDriverQueueTurn.create({
        data: {
          driverSource: "EXTERNAL",
          externalDriverId: driver.id,
          externalVehicleId: vehicle.id,
          status: !singleTrip && index === 0 ? "EXIT_RECORDED" : "LOADING_FINALIZED",
          admittedBy: actor.id,
          admissionSnapshot: json(admission),
          integrityHash: randomUUID(),
          loadingId: loading.id,
        },
      });
      const snapshot = {
        loading: {
          id: loading.id,
          number: loading.loadingNumber,
          customer: { id: customer.id, name: "مشتری آزمون" },
          project: { name: `پروژه ${index}` },
        },
        queueTurn: { admissionSnapshot: admission },
      };
      return { snapshot, revision: await tx.logisticsAllocationRevision.create({
        data: {
          batchId: batch.id,
          loadingId: loading.id,
          queueTurnId: turn.id,
          revisionNumber: 1,
          snapshot: json(snapshot),
          integrityHash: randomUUID(),
          finalizedBy: actor.id,
        },
      }) };
    };
    const { snapshot, revision } = openTrip ?? await makeTrip();
    openTrip = { snapshot, revision };
    const revisionLine = await tx.logisticsAllocationRevisionLine.create({
      data: {
        revisionId: revision.id,
        sourceContractId: contractId,
        sourceContractItemId: itemId,
        productId: product.id,
        productRowId: rowId,
        quantity: String(shipped),
        unit: "m2",
        snapshot: json({
          contractNumber: contract.contractNumber,
          productName: "نام قدیمی کاتالوگ",
        }),
        integrityHash: randomUUID(),
      },
    });
    await tx.logisticsAllocationRevisionPricing.create({
      data: {
        allocationRevisionId: revision.id,
        contractId,
        pricingVersionId: version.id,
        expectedPricingHash: version.integrityHash,
        readinessEvidenceHash: sourceHash(randomUUID()),
      },
    });
    const payload = {
      allocationRevisionId: revision.id,
      allocationRevisionLineId: revisionLine.id,
      pricingVersionId: version.id,
      pricingRowId: pricingRow.id,
      quantity: shipped.toFixed(3),
      grossAmount: price(shipped * 10),
      discountAmount: price(shipped * 2),
      netAmount: price(shipped * 8),
      consumesFinalRemainder: false,
      evidence: { ledgerSequence: 1 },
      recordedBy: actor.id,
    };
    await tx.dispatchPricedAllocationEvent.create({
      data: {
        ...payload,
        integrityHash: pricedAllocationIntegrityHash(payload),
      },
    });
    if (index === 1) continue; // Second trip carries two contracts.
    openTrip = undefined;
    await tx.logisticsAllocationRevision.update({
      where: { id: revision.id },
      data: { sealedAt: new Date() },
    });
    const candidate = await tx.accountingDispatchCandidate.create({
      data: { allocationRevisionId: revision.id, status: "ACCEPTED" },
    });
    candidates.push(candidate.id);
    await tx.accountingDispatchWaybill.create({
      data: {
        number: BigInt(
          900000 + index + Math.floor(Math.random() * 100000),
        ),
        candidateId: candidate.id,
        snapshot: json(snapshot),
        integrityHash: randomUUID(),
        issuedBy: actor.id,
      },
    });
  }
  return { actor, loading, customer, candidates, financeIds };
}
