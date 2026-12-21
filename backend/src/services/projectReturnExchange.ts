import type { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { publishProjectExchange, readProjectExchange } from './accountingOperationalEvidence';
import { hashSupplyChainEvidence } from './accountingSupplyChain';
import { ExactQuantityDecimal as Decimal } from './exactQuantity';
import { lockInventoryIdentities } from './inventoryIdentityLock';
import { readProjectReturnAllocationReview } from './projectReturnAllocations';
import { lockProjectReturnCase, withProjectReturnCaseTransaction } from './projectReturnDraftState';
import { lockProjectReturnVisit } from './projectReturnGuardVisits';
import { dependencies } from './projectReturnOperations';
import { projectReturnId, ProjectReturnReceiptError } from './projectReturnReceipts';
import { loadProjectReturnStocks } from './projectReturnStock';
import type { ReturnGroup } from './projectReturnSettlement';
import { readPhysicalStoneReturnQuantities } from './stoneReturnAvailability';
import { stoneReturnSourceKey } from './stoneReturnAllocationRules';

type Tx = Prisma.TransactionClient;
const conflict = (message: string): never => { throw new ProjectReturnReceiptError(409, message); };
type Review = Awaited<ReturnType<typeof readProjectReturnAllocationReview>>;

type Share = { itemId: string; party: string; quantity: string; amountRials: string };
export function equalPostedLot(rows: Share[], expected: Share) {
  const shares = rows.filter(row => row.itemId === expected.itemId);
  return shares.length > 0 && shares.every(row => row.party === expected.party)
    && shares.reduce((sum, row) => sum.plus(row.quantity), new Decimal(0)).eq(expected.quantity)
    && shares.reduce((sum, row) => sum + BigInt(row.amountRials), 0n) === BigInt(expected.amountRials);
}

function party(row: Review['items'][number]['rows'][number], customerId: string) {
  return 'financialParty' in row ? row.financialParty.kind + ':' + row.financialParty.id : 'CUSTOMER:' + customerId;
}

// Identical merchandise replaces the same approved shares, dimensions and services.
// A different product or configuration cannot inherit this valuation.
async function options(tx: Tx, review: Review, selected?: string[]) {
  const { receipt, items, draft } = review;
  if (!receipt.visit || receipt.visit.status !== 'WAITING_AT_GATE' || receipt.visit.projectReturnStatus !== 'RECEIVED'
      || receipt.legacyFinalizationId || !receipt.version.submittedAt || review.postingBlock ||
      !draft || review.issuedTotalRials || review.referencedTotalRials ||
      await tx.projectReturnPosting.findFirst({ where: { caseId: receipt.id } }) ||
      items.some(item => item.damagedQuantity !== '0' || !item.configurationKey || !item.sellerConsultation ||
        !item.draftAmountRials || BigInt(item.draftAmountRials) <= 0n || item.rows.some(row =>
          !row.netRateRials || new Decimal(row.redeliveryQuantity ?? 0).gt(0) ||
          item.candidates.find(c => stoneReturnSourceKey(c) === stoneReturnSourceKey(row))?.netAreaRate !== row.netRateRials)))
    return null;
  const state = await dependencies(tx, receipt);
  if (state.stockBlock || state.reservations.length) return null;
  type Choice = { identityId: string; available: string; locationId: string; warehouseId: string; onHand: string;
    quantity: string; unit: string; productName: string; postingId: string | null };
  const rows: { itemId: string; incomingEventId: string; quantity: string; unit: string; choices: Choice[] }[] = [];
  const lots = await tx.projectReturnVersionItem.findMany({ where: {
    inventoryIdentityId: selected ? { in: selected } : { not: null },
    version: { caseId: { not: receipt.id }, revisions: { none: {} }, returnCase: { operationStatus: 'ACTIVE' } },
    OR: [...items.map(item => ({ productId: item.productId, configurationKey: item.configurationKey, unit: item.unit,
      effectiveWidthMeters: item.effectiveWidthMeters, healthyQuantity: { gte: item.healthyQuantity } })),
      { version: { customerId: receipt.customerId }, configurationKey: { not: '' } }],
  }, orderBy: { id: 'asc' }, select: { inventoryIdentityId: true, version: { select: { caseId: true } } } });
  const ids = lots.map(lot => lot.inventoryIdentityId!);
  const [stocks, balances, reservations, layers, moved, postings] = await Promise.all([
    loadProjectReturnStocks(tx, ids),
    readPhysicalStoneReturnQuantities(tx, ids),
    tx.accountingInventoryReservation.groupBy({ by: ['identityId'], where: { identityId: { in: ids }, status: 'ACTIVE' }, _sum: { quantity: true } }),
    tx.accountingInventoryValuationLayer.findMany({ where: { identityId: { in: ids } }, select: { identityId: true } }),
    tx.accountingInventoryEvent.findMany({ where: { identityId: { in: ids }, eventType: { notIn: ['RECEIPT','SALE_RELIEF'] } }, select: { identityId: true } }),
    tx.projectReturnPosting.findMany({ where: { caseId: { in: lots.map(lot => lot.version.caseId) } },
      orderBy: { number: 'asc' }, select: { caseId: true, id: true, versionId: true, kind: true, plan: true } }),
  ]);
  const latest = new Map(postings.map(entry => [entry.caseId, entry]));
  const blocked = new Set([...layers, ...moved].map(row => row.identityId));
  const reserved = new Map(reservations.map(row => [row.identityId, row._sum.quantity]));
  for (const item of items) {
    const choices: Choice[] = [];
    const parties = new Set(item.rows.map(row => party(row, receipt.customerId)));
    if (parties.size !== 1) return null;
    for (const [identityId, stock] of stocks) {
      if (!stock || blocked.has(identityId) || stock.event.warehouseId !== 'sabalan-warehouse') continue;
      const source = stock.item;
      const posted = latest.get(source.version.caseId);
      if (posted?.kind === 'CANCEL') continue;
      const identical = source.productId === item.productId && source.configurationKey === item.configurationKey
        && source.unit === item.unit && (source.effectiveWidthMeters?.toFixed() ?? null) === item.effectiveWidthMeters
        && hashSupplyChainEvidence(source.healthyCalculation) === hashSupplyChainEvidence(item.healthyCalculation);
      const quantity = identical ? item.healthyQuantity : source.healthyQuantity.toFixed();
      // Only a complete, independently approved lot may substitute a different product.
      // Never scale an arbitrary fraction of a discounted or serviced sale.
      if (!identical) {
        if (!posted || posted.versionId !== source.versionId || !source.configurationKey) continue;
        const shares = (posted.plan as unknown as ReturnGroup[]).flatMap(group => group.rows.map(row => ({
          itemId: row.itemId, amountRials: row.amountRials, quantity: row.quantity,
          party: party(row, source.version.customerId),
        })));
        if (!equalPostedLot(shares, { itemId: source.id, party: [...parties][0], quantity, amountRials: item.draftAmountRials! })) continue;
      }
      const onHand = balances.get(identityId);
      if (!onHand) continue;
      const free = new Decimal(onHand).minus(reserved.get(identityId) ?? 0);
      if (free.gte(quantity)) choices.push({ identityId, available: free.toFixed(), quantity, unit: source.unit,
        productName: source.productName, postingId: identical ? null : posted!.id,
        locationId: stock.event.locationId, warehouseId: stock.event.warehouseId, onHand: onHand.toFixed() });
    }
    const original = state.stock.find(s => s.item.id === item.id);
    if (!original) return null;
    rows.push({ itemId: item.id, incomingEventId: original.event.id, quantity: item.healthyQuantity, unit: item.unit, choices });
  }
  return { rows, expectedDraftId: draft.id, expectedVersionId: receipt.version.id, visitId: receipt.visit.id };
}

export async function projectExchangeOptions(tx: Tx, caseId: string) {
  const exchange = await readProjectExchange(tx, caseId);
  if (exchange) return { exchange: exchange.result };
  const review = await readProjectReturnAllocationReview(tx, caseId);
  if (!review.receipt.visit || (await tx.guardDriverQueueTurn.findUniqueOrThrow({
    where: { id: review.receipt.visit.id }, select: { projectReturnReleasedAt: true },
  })).projectReturnReleasedAt) return { proposal: null };
  return { proposal: await options(tx, review) };
}

export async function exchangeProjectReturn(db: PrismaClient, caseId: string, actorId: string, body: Record<string,unknown>) {
  if (body.confirmed !== true || !Array.isArray(body.lots) || !body.lots.length || body.lots.length > 100)
    throw new ProjectReturnReceiptError(400, 'موجودی خروجی و تأیید تعویض الزامی است.');
  const lots = body.lots.map(lot => ({ itemId: projectReturnId(lot?.itemId, 'ردیف'), identityId: projectReturnId(lot?.identityId, 'موجودی'), postingId: lot?.postingId ?? null }));
  const requestId = projectReturnId(body.requestId, 'درخواست');
  const commandHash = hashSupplyChainEvidence({ caseId, actorId, body });
  const result = await withProjectReturnCaseTransaction(db, async tx => {
    await lockProjectReturnCase(tx, caseId);
    const replay = await readProjectExchange(tx, caseId);
    if (replay) return replay.commandHash === commandHash ? replay.result : conflict('این پرونده قبلاً تعویض شده است.');
    const visit = await lockProjectReturnVisit(tx, projectReturnId(body.visitId, 'مراجعه'));
    await tx.$queryRaw`SELECT id FROM guard_driver_queue_turns WHERE id = ${visit.id} FOR UPDATE`;
    if (visit.projectReturnReleasedAt || visit.exitedAt || visit.status !== 'WAITING_AT_GATE' || visit.projectReturnStatus !== 'RECEIVED')
      return conflict('این مراجعه پایان یافته است.');
    const review = await readProjectReturnAllocationReview(tx, caseId);
    const ids = lots.map(lot => lot.identityId);
    if (new Set(ids).size !== ids.length) return conflict('موجودی خروجی تکراری است.');
    await lockInventoryIdentities(tx, [...ids, ...review.items.flatMap(item => item.inventoryIdentityId ?? [])]);
    const plan = await options(tx, review, ids);
    if (!plan || plan.visitId !== visit.id || plan.expectedVersionId !== body.expectedVersionId ||
        plan.expectedDraftId !== body.expectedDraftId || plan.rows.length !== lots.length)
      return conflict('مراجعه، نسخه، نرخ فروش یا مقدار سالم قابل تعویض نیست.');
    const issues = plan.rows.map(({ choices, ...row }) => {
      const picked = lots.find(l => l.itemId === row.itemId);
      const lot = choices.find(c => c.identityId === picked?.identityId && c.postingId === picked?.postingId);
      if (!lot) return conflict('موجودی آزاد هم‌ارزش در انبار کافی نیست.');
      return { lot, movement: { ...row, incomingQuantity: row.quantity, incomingUnit: row.unit,
        quantity: lot.quantity, unit: lot.unit, productName: lot.productName, postingId: lot.postingId, identityId: lot.identityId, outgoingEventId: randomUUID() } };
    });
    const occurredAt = new Date();
    const result = { actorId, visitId: visit.id, occurredAt: occurredAt.toISOString(), movements: issues.map(i => i.movement) };
    const evidence = await publishProjectExchange(tx, { sourceId: caseId, occurredAt, sourcePayload: {
      requestId, commandHash, result, versionId: plan.expectedVersionId, draftId: plan.expectedDraftId,
      valuation: review.items.map(item => ({ itemId: item.id, amountRials: item.draftAmountRials, lines: item.priceLines })),
    } });
    for (const { lot, movement } of issues) {
      await tx.accountingInventoryEvent.create({ data: {
        id: movement.outgoingEventId, identityId: lot.identityId, eventType: 'SALE_RELIEF',
        statusAfter: new Decimal(lot.onHand).eq(movement.quantity) ? 'CONSUMED' : 'AVAILABLE',
        quantity: movement.quantity, unit: movement.unit, locationId: lot.locationId, warehouseId: lot.warehouseId,
        occurredAt, sourceType: evidence.type, sourceId: evidence.id, sourceVersion: evidence.version,
        sourceHash: evidence.hash, sourcePayload: evidence.payload as Prisma.InputJsonValue,
      } });
    }
    return result;
  });
  return result ?? conflict('موجودی تغییر کرد. پرونده را دوباره باز کنید.');
}
