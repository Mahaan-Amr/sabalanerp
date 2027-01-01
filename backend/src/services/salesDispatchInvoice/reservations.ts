import { Prisma } from '@prisma/client';
import { pricingCurrencyKind } from '../approvedPricing/domain';
import { advanceShares } from '../customerAdvanceRelease';
import { serializeCustomerAllocationWithin } from '../accountingCustomerAllocationFence';
import { SalesInvoiceError, sourceHash, type InvoiceSource } from './source';
import { InvalidReservation, planExitReservations, planReservations, type Portion, type Selection } from './reservationPlan';

type Tx = Prisma.TransactionClient;
const Decimal = Prisma.Decimal.clone({ precision: 100 });

// Line keys identify immutable physical allocations. A printed contract number
// may instead identify a retail document, and must never select the debtor.
export async function invoicePortions(tx: Tx, snapshot: InvoiceSource, lineRials?: Map<string,bigint>): Promise<Portion[]> {
  const allocations = await tx.logisticsAllocationRevisionLine.findMany({
    where: { id: { in: snapshot.lines.map(line => line.key) }, revisionId: { in: snapshot.evidence.map(e => e.revisionId) } },
    select: { id: true, sourceContractId: true, partnerCaseId: true },
  });
  const loading = await tx.logisticsLoading.findUniqueOrThrow({ where: { id: snapshot.loadingId }, select: { partnerCaseId: true } });
  const partner = loading.partnerCaseId ? await tx.sabalanToPartnerSaleRecord.findUniqueOrThrow({
    where: { caseId: loading.partnerCaseId }, select: { id:true, recordNumber:true },
  }) : null;
  const code = snapshot.currency.trim().toUpperCase();
  const factor = code === 'IRT' || (code !== 'IRR' && pricingCurrencyKind(snapshot.currency) === 'TOMAN') ? 10 : 1;
  const result = new Map<string, Portion>();
  let total = new Decimal(0);
  for (const line of snapshot.lines) {
    const allocation = allocations.find(item => item.id === line.key);
    const contractId = partner?.id ?? allocation?.sourceContractId;
    if (!contractId || allocation?.partnerCaseId !== loading.partnerCaseId)
      throw new SalesInvoiceError('منشأ قرارداد ردیف فاکتور نیاز به بررسی دارد.');
    const portion = result.get(contractId) ?? { contractId, contractNumber: partner?.recordNumber ?? line.contractNumber, amountRials: 0n };
    // Match invoice print rounding cumulatively, including fractional lines.
    const previous = BigInt(total.toFixed(0));
    total = total.plus(new Decimal(line.netAmount).mul(factor));
    const amountRials = BigInt(total.toFixed(0)) - previous;
    portion.amountRials += amountRials;
    lineRials?.set(line.key,amountRials);
    result.set(contractId, portion);
  }
  if (!total.eq(new Decimal(snapshot.netAmount).mul(factor)))
    throw new SalesInvoiceError('جمع ردیف‌های فاکتور با خالص آن برابر نیست.');
  return [...result.values()];
}

export async function activeReservations(tx: Tx, invoiceId: string) {
  const groups = await tx.accountingCustomerAdvanceMovement.groupBy({
    where: { invoiceId, reservedDeltaRials: { not: 0 } },
    by: ['profileId','contractId','originId','creditItemId','receiptId'],
    _sum: { reservedDeltaRials: true },
  });
  return groups.flatMap(({ _sum, originId, ...source }) => {
    const amountRials = BigInt(_sum.reservedDeltaRials!.toFixed());
    if (!originId || amountRials < 0n) throw new SalesInvoiceError('گردش رزرو فاکتور نیاز به بررسی دارد.');
    return amountRials ? [{ ...source, originId, amountRials }] : [];
  });
}

export async function releaseInvoiceReservations(tx: Tx, invoiceId: string, actorId: string, reason: string, commandKey = 'void:' + invoiceId) {
  const reservations = await activeReservations(tx, invoiceId);
  for (const id of [...new Set(reservations.map(row => row.profileId))].sort())
    await serializeCustomerAllocationWithin(tx, id);
  const occurredAt = new Date();
  for (const { amountRials, ...source } of reservations)
    await tx.accountingCustomerAdvanceMovement.create({ data: {
      ...source, actorId, reason, invoiceId, occurredAt, commandKey,
      deltaRials: 0, reservedDeltaRials: (-amountRials).toString(), kind: 'UNRESERVE',
    } });
}

export async function tripExited(tx: Tx, loadingId: string, queueTurnId: string) {
  return Boolean(await tx.logisticsAllocationRevision.findFirst({
    where: { loadingId, queueTurnId, OR: [{ physicalExit: { isNot: null } }, { manualOutageExit: { status: 'REGISTERED' } }] },
    select: { id: true },
  }));
}

export type ReservationChange = { idempotencyKey: string; version: string; selections: Selection[]; reason: string };
export async function reservationState(tx: Tx, invoiceId: string, snapshot: InvoiceSource, hash: string, knownPortions?: Portion[]) {
  const portions = knownPortions ?? await invoicePortions(tx, snapshot);
  const contracts = portions.map(p => p.contractId);
  const profiles = await tx.accountingCustomerAdvanceMovement.findMany({
    where: { contractId: { in: contracts } }, distinct: ['profileId'], select: { profileId: true },
  });
  if (profiles.length > 1) throw new SalesInvoiceError('حساب طرف قرارداد یکتا نیست.');
  const profileId = profiles[0]?.profileId;
  if (profileId) await serializeCustomerAllocationWithin(tx, profileId);
  const rows = profileId ? await tx.accountingCustomerAdvanceMovement.findMany({
    where: { profileId, contractId: { in: contracts } },
    orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    include: { receipt: { select: { sourceType: true, componentKind: true, checkInstrument: { select: { status: true, profileId: true, serialNumber: true } } } } },
  }) : [];
  const active = await activeReservations(tx, invoiceId);
  const sources = advanceShares(rows.map(row => ({ ...row, deltaRials: BigInt(row.deltaRials.toFixed()),
    reservedDeltaRials: BigInt(row.reservedDeltaRials.toFixed()) }))).flatMap(({ origin, remaining, reserved }) => {
    const current = active.find(row => row.originId === origin.id)?.amountRials ?? 0n;
    if (reserved < current || remaining < reserved) throw new SalesInvoiceError('مانده رزرو معتبر نیست.');
    const check = origin.receipt?.componentKind === 'CHECK' || origin.receipt?.sourceType === 'CHECK_INSTRUMENT';
    const instrument = origin.receipt?.checkInstrument;
    const blocked = check && (!instrument || instrument.profileId !== origin.profileId ||
      !['RECEIVED','ENDORSED','ASSIGNED','DEPOSITED','CLEARED','PARTIAL_SETTLED'].includes(instrument.status));
    const availableRials = blocked ? 0n : remaining - reserved + current;
    if (!current && !availableRials) return [];
    return [{ originId: origin.id, contractId: origin.contractId, creditItemId: origin.creditItemId,
      serialNumber: instrument?.serialNumber, status: instrument?.status, receiptId: origin.receiptId, profileId: origin.profileId, availableRials, check, currentRials: current.toString(),
      at: origin.occurredAt.toISOString() }];
  });
  const defaults = planReservations(portions, sources);
  const history = await tx.dispatchLifecycleAudit.findMany({
    where: { aggregateId: invoiceId, aggregateType: 'SALES_DISPATCH_INVOICE', eventType: 'RESERVATION' },
    orderBy: [{ recordedAt:'desc' },{ id:'desc' }],
    select: { actorId:true, recordedAt:true, payload:true, eventHash:true },
  });
  const publicSources = sources.map(row => ({ ...row, availableRials: row.availableRials.toString() }));
  const version = sourceHash({ invoiceId, hash, publicSources, ids: rows.map(row=>row.id), last: history[0]?.eventHash });
  const movements = rows.filter(row => row.invoiceId === invoiceId && !row.reservedDeltaRials.isZero())
    .map(row => ({ id: row.id, actorId: row.actorId, reason: row.reason, at: row.occurredAt.toISOString(),
      contractId: row.contractId, reference: row.receiptId ?? row.creditItemId, originId: row.originId,
      deltaRials: row.reservedDeltaRials.toFixed() }));
  const preview = { movements, version, sources: publicSources, defaults, portions: portions.map(p => ({ ...p, amountRials:p.amountRials.toString() })) };
  async function apply(actorId: string, change?: ReservationChange) {
    if (change && change.version !== version) throw new SalesInvoiceError('مانده یا فاکتور تغییر کرده است. پیش‌نمایش را تازه کنید.');
    let plan = defaults;
    if (change) {
      if (!Array.isArray(change.selections)) throw new SalesInvoiceError('انتخاب رزرو لازم است.', 400);
      try { plan = planReservations(portions, sources, change.selections); }
      catch (error) {
        if (error instanceof InvalidReservation) throw new SalesInvoiceError('مبلغ یا ترتیب منابع معتبر نیست.', 400);
        throw error;
      }
    }
    return persist(actorId, plan, new Date(), 'issue', change);
  }
  async function supplementAtExit(actorId: string, issuedAt: Date, exitedAt: Date, originalExit: boolean) {
    const manual = history.some(event => (event.payload as { idempotencyKey?: string } | null)?.idempotencyKey !== null);
    const origins = new Map(rows.map(row => [row.id, row]));
    // A later release or correction must not make funds retroactively available.
    const changedLater = new Set(rows.filter(row => row.createdAt > exitedAt || row.occurredAt > exitedAt)
      .map(row => row.originId));
    // An overlapping designation transaction can start before issue and commit after
    // its snapshot. Never revive a prior reservation, even if it has since been released.
    const previouslyReserved = new Set(rows.filter(row => !row.reservedDeltaRials.isZero()).map(row => row.originId));
    const plan = planExitReservations(portions, sources.map(source => {
      const { createdAt, occurredAt, kind } = origins.get(source.originId)!;
      return { ...source, createdAt, occurredAt,
        missedAtIssue: originalExit && kind === 'DESIGNATE' && !previouslyReserved.has(source.originId),
        availableRials: changedLater.has(source.originId) ? 0n : source.availableRials };
    }), { issuedAt, exitedAt, manual });
    if (plan) return persist(actorId, plan, exitedAt, 'exit');
  }
  async function persist(actorId: string, plan: typeof defaults, occurredAt: Date, stage: 'issue' | 'exit', change?: ReservationChange) {
    const reason = stage === 'exit' ? 'رزرو تکمیلی پیش‌دریافت قرارداد هنگام خروج قطعی' : change?.reason.trim() ?? 'رزرو خودکار هنگام صدور فاکتور سفر';
    const commandKey = 'reserve:' + invoiceId + ':' + (change?.idempotencyKey ?? stage);
    for (const item of plan) {
      for (const [index, originId] of item.order.entries()) {
        const { receiptId, creditItemId, contractId, profileId, currentRials } = sources.find(row=>row.originId === originId)!;
        const delta = BigInt(item.shares[index]) - BigInt(currentRials);
        if (delta) await tx.accountingCustomerAdvanceMovement.create({ data: {
          receiptId, creditItemId, contractId, profileId, invoiceId, originId, occurredAt, commandKey, actorId, reason,
          deltaRials: 0, reservedDeltaRials: delta.toString(), kind: delta > 0n ? 'RESERVE' : 'UNRESERVE',
        } });
      }
    }
    return { reason, plan, version, idempotencyKey: change?.idempotencyKey ?? null, fingerprint: change ? sourceHash(change) : null };
  }
  return { preview, history, apply, supplementAtExit };
}
