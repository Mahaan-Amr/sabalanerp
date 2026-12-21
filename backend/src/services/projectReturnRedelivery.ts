import type { Prisma } from '@prisma/client';
import { readBoundPricedAllocation } from './allocationPricingReadModel';
import { pricingCurrencyKind } from './approvedPricing/domain';
import { REDELIVERY, publishRedelivery } from './accountingOperationalEvidence';
import { hashSupplyChainEvidence } from './accountingSupplyChain';
import { ExactQuantityDecimal as Decimal } from './exactQuantity';

export type Agreement = { reference: string; rateRials: string };
type Reopened = { evidenceId: string; quantity: string; originalRials: string; originalQuantity: string; agreement: Agreement | null };

export function matchRedelivery(returns: Reopened[], sale: { quantity: string; netRials: string }) {
  const sold = new Decimal(sale.quantity);
  let remaining = sold;
  const links: Pick<Reopened, 'evidenceId' | 'quantity' | 'agreement'>[] = [];
  for (const row of returns) {
    if (!remaining.gt(0)) break;
    const available = new Decimal(row.quantity);
    if (!available.gt(0)) continue;
    const quantity = available.lt(remaining) ? available : remaining;
    const rate = row.agreement ? new Decimal(row.agreement.rateRials) : new Decimal(row.originalRials).div(row.originalQuantity);
    if (!rate.mul(sold).round().eq(new Decimal(sale.netRials).round())) {
      throw new RedeliveryError('نرخ ارسال مجدد با فروش اصلی مطابقت ندارد.');
    }
    links.push({ evidenceId: row.evidenceId, quantity: quantity.toFixed(), agreement: row.agreement });
    remaining = remaining.sub(quantity);
  }
  return links;
}

export class RedeliveryError extends Error {}
type Tx = Prisma.TransactionClient;
type Link = ReturnType<typeof matchRedelivery>[number] & { draftId: string; unit: string };
type Owner = { partnerLineageId?: string | null; contractItemId?: string | null; productRowId: string; unit: string };

async function activeLinks(tx: Tx, owner: Owner) {
  const allocations = await tx.logisticsAllocationRevisionLine.findMany({ where: {
    ...(owner.partnerLineageId ? { partnerLineageId: owner.partnerLineageId } : { sourceContractItemId: owner.contractItemId! }),
    productRowId: owner.productRowId, unit: owner.unit,
    revision: { successorRevision: null, candidate: { status: { notIn: ['WITHDRAWN','REJECTED','RETURNED'] } } },
  }, select: { id: true } });
  const receipts = await tx.accountingOperationalEvidenceReceipt.findMany({ where: {
    sourceType: REDELIVERY, sourceId: { in: allocations.map(line => line.id) }, sourceVersion: 1,
  } });
  return receipts.flatMap(entry => {
    if (entry.ownerWorkspace !== 'logistics' || hashSupplyChainEvidence(entry.sourcePayload) !== entry.sourceHash)
      throw new RedeliveryError('سابقهٔ ارسال مجدد معتبر نیست.');
    return (entry.sourcePayload as unknown as { links: Link[] }).links;
  });
}

export async function assertRedeliveryUnused(tx: Tx, owner: Owner & { id: string }) {
  if ((await activeLinks(tx, owner)).some(link => link.evidenceId === owner.id))
    throw new RedeliveryError('ابتدا بارگیری وابسته به ارسال مجدد را تعیین تکلیف کنید.');
}

function rials(amount: string, currency: string) {
  const kind = currency === 'IRR' ? 'RIAL' : currency === 'IRT' ? 'TOMAN' : pricingCurrencyKind(currency);
  return new Decimal(amount).mul(kind === 'TOMAN' ? 10 : 1).toFixed();
}

// Shipment writers already serialize on the same contract row or Partner lineage.
// A released allocation has no active claim. Reversal evidence cancels its own return only.
export async function bindRedeliveries(tx: Tx, revisionId: string, rows: Prisma.ShipmentQuantityEvidenceCreateManyInput[],
  actorId: string, occurredAt: Date) {
  if (!rows.length) return;
  const evidence = await tx.shipmentQuantityEvidence.findMany({ where: {
    kind: 'EXCESS_RETURN_FINALIZED', OR: rows.map(row => row.partnerLineageId
      ? { partnerLineageId: row.partnerLineageId } : { contractItemId: row.contractItemId! }),
    metadata: { path: ['disposition'], equals: 'REDELIVERY' },
  }, include: { dispatchEvidence: true }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] });
  if (!evidence.length) return;
  const reversed = new Set(evidence.map(e => (e.metadata as Prisma.JsonObject).reversesReturnId));
  const open = evidence.filter(e => !reversed.has(e.id) && !(e.metadata as Prisma.JsonObject).reversesReturnId);
  if (!open.length) return;
  const pricing = await readBoundPricedAllocation(tx, revisionId);
  const local: Link[] = [];
  for (const owner of rows) {
    const matching = open.filter(e => e.unit === owner.unit && e.productRowId === owner.productRowId &&
      (owner.partnerLineageId ? e.partnerLineageId === owner.partnerLineageId : e.contractItemId === owner.contractItemId));
    if (!matching.length) continue;
    const used = [...await activeLinks(tx, owner), ...local];
    const pending: Reopened[] = [];
    for (const row of matching) {
      const remaining = used.filter(link => link.evidenceId === row.id)
        .reduce((n, link) => n.minus(link.quantity), new Decimal(row.quantity));
      if (remaining.isNegative()) throw new RedeliveryError('مقدار ارسال مجدد بیش از مرجوعی است.');
      if (remaining.isZero()) continue;
      const meta = row.metadata as Record<string,string>;
      const exit = row.dispatchEvidence?.metadata as Record<string,string> | null;
      let { originalRials, originalQuantity } = meta;
      // Use the full approved line (including services) even if only material was credited.
      if (exit?.allocationRevisionId) {
        const original = await readBoundPricedAllocation(tx, exit.allocationRevisionId);
        const line = original.lines.find(l => l.productRowId === owner.productRowId && l.unit === owner.unit &&
          (exit.allocationLineId ? l.allocationRevisionLineId === exit.allocationLineId :
            'contractItemId' in l ? l.contractItemId === owner.contractItemId : !!owner.partnerLineageId));
        if (!line) throw new RedeliveryError('ردیف فروش اصلی ارسال مجدد یافت نشد.');
        originalRials = rials(line.netAmount, original.currency);
        originalQuantity = line.quantity;
      }
      if (!originalRials || !originalQuantity) throw new RedeliveryError('نرخ اصلی ارسال مجدد قابل تأیید نیست.');
      pending.push({ evidenceId: row.id, quantity: remaining.toFixed(), originalRials, originalQuantity,
        agreement: meta.agreementReference ? { reference: meta.agreementReference, rateRials: meta.agreedRateRials } : null });
    }
    const line = pricing.lines.find(l => l.allocationRevisionLineId === owner.sourceId);
    if (!line) throw new RedeliveryError('برای ارسال مجدد، تأیید قیمت فروش لازم است.');
    const sale = { quantity: line.quantity, netRials: rials(line.netAmount, pricing.currency) };
    const links = matchRedelivery(pending, sale).map(link => {
      const row = matching.find(item => item.id === link.evidenceId)!;
      return { ...link, unit: row.unit, draftId: (row.metadata as Record<string,string>).projectReturnDraftId };
    });
    if (!links.length) continue;
    local.push(...links);
    await publishRedelivery(tx, { sourceId: owner.sourceId, occurredAt,
      sourcePayload: { revisionId, actorId, sale, links, draftIds: [...new Set(links.map(link => link.draftId))],
        pricing: pricing.pricingVersions } });
  }
}

export async function redeliveryHistory(tx: Tx, draftId: string) {
  const evidence = await tx.accountingOperationalEvidenceReceipt.findMany({ where: {
    ownerWorkspace: 'logistics', sourceType: REDELIVERY, sourceVersion: 1,
    sourcePayload: { path: ['draftIds'], array_contains: [draftId] },
  }, orderBy: { occurredAt: 'asc' } });
  const result: Array<Link & { loadingNumber: string; revisionLineId: string; invoiceNumber: string | null;
    released: boolean; occurredAt: Date }> = [];
  for (const entry of evidence) {
    if (hashSupplyChainEvidence(entry.sourcePayload) !== entry.sourceHash)
      throw new RedeliveryError('سابقهٔ ارسال مجدد معتبر نیست.');
    const { links, revisionId } = entry.sourcePayload as unknown as { links: Link[]; revisionId: string };
    const revision = await tx.logisticsAllocationRevision.findUniqueOrThrow({ where: { id: revisionId }, select: {
      queueTurnId: true, loadingId: true, candidate: { select: { status: true } }, successorRevision: { select: { id: true } },
      loading: { select: { loadingNumber: true } },
    } });
    const released = !!revision.successorRevision || ['WITHDRAWN','REJECTED','RETURNED'].includes(revision.candidate?.status ?? '');
    const invoice = released ? null : await tx.salesDispatchInvoice.findFirst({ where: {
      loadingId: revision.loadingId, queueTurnId: revision.queueTurnId, voidedAt: null,
    }, select: { number: true } });
    for (const link of links.filter(value => value.draftId === draftId)) result.push({
      ...link, loadingNumber: revision.loading.loadingNumber, revisionLineId: entry.sourceId,
      invoiceNumber: invoice?.number.toString() ?? null, released, occurredAt: entry.occurredAt,
    });
  }
  return result;
}
