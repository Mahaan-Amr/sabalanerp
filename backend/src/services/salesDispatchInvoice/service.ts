import { correctPostedTrip } from './financialCorrection';
import { reservationState, tripExited, type ReservationChange } from './reservations';
import { sourceHash } from './source';
import { hasManagerialLoadingAuthority } from '../managerialLoadingAuthority';
import { authorizeSellerDispatch } from '../sellerDispatchWork';
import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { getEffectiveUserAccess } from "../effectiveAccessService";
import { resolveNarrowFeatureAccess } from "../narrowFeatureAccess";
import { createAuditedPartnerAuthorization } from "../partnerSales/authorization/audited";
import { authorizePartnerLoading } from "../partnerSales/fulfillment/loadingAuthority";
import { assertCanonicalDispatchCommandAllowed } from "../dispatchCutover";
import { auditSalesInvoice, voidSalesInvoiceInTransaction as persistInvoiceVoid } from "./lifecycle";
import { loadShipmentStatementRuntimeStateUnderLock } from "../dispatchDocuments/runtimeState";
import { isPostCutoverFinalization, isShipmentStatementFlowActive } from "../dispatchDocuments/featureGate";
import { verifyDispatchArtifactStorageUnderLock } from "../dispatchDocuments/artifactStorageLock";
import type { DispatchArtifactStorage } from "../dispatchDocuments/ports";
import { DispatchDocumentIntegrityError } from "../dispatchDocuments/service";
import { allocationPricingIntegrityVerifier } from "../dispatchDocuments/prismaSourceReader";
import { classifyLoadingDocumentPart, selectDispatchTrip } from "../loadingDocumentIssuance";
import { isRetryableDispatchTransactionError, readLegacyLoadingRecovery } from "../dispatchAllocation";
import {
  bytesHash,
  readInvoiceSource as readFrozenInvoiceSource,
  readIssuedInvoicePrint,
  SalesInvoiceError,
  invoiceSourceHash,
  type InvoiceSource,
} from "./source";
import { hasCountedProducts, renderSalesInvoicePdf, salesInvoicePdfLayoutVersion, type IssuedInvoiceSnapshot } from "./render";
import { dispatchDeliveryReceiptsAreActive } from "../dispatchDeliveryReceipts";
import { resendBuyerInvoiceCodeByInvoice } from "./buyerConfirmation";
import { issuePartnerCustomerDispatchInvoice } from "./partnerCustomerInvoice";
import { readSepidarInvoiceNumbers } from "../sepidarDispatchInvoices";
import { readBuyerDeliveryPrintStatus } from "../dispatchDocuments/buyerDeliveryPrintStatus";
export type InvoiceContext = {
  actorId: string;
  workspace: "accounting" | "logistics";
  queueTurnId?: string;
  sellerDelegation?: boolean;
  requireDispatchDocumentGate?: boolean;
  expectedRevisionIds?: readonly string[];
  expectedWaybillId?: string;
};
type LoadingIssueCommand = { id: string; fingerprint: string };
type InvoiceReceipt = { id: string; number: string };
type AreaReplacement = { invoiceId: string; widthCm: string; reason: string };
const InvoiceDecimal = Prisma.Decimal.clone({ precision: 100 });

export function correctInvoiceArea(source: InvoiceSource, correction: NonNullable<InvoiceSource['areaCorrection']>): InvoiceSource {
  const line = source.lines[0];
  if (source.lines.length !== 1 || line.cutArea || !['squareMeter','m2'].includes(line.unit) || invoiceSourceHash(source) !== correction.basisHash) {
    throw new SalesInvoiceError('مبنای مصوب این فاکتور با اصلاحیه مطابقت ندارد.', 409);
  }
  const length = new InvoiceDecimal(line.quantity);
  const width = new InvoiceDecimal(correction.widthCm).div(100);
  const area = length.mul(width);
  if (!area.isPositive() || !area.lt(length)) {
    throw new SalesInvoiceError('مساحت اصلاح‌شده باید مثبت و کمتر از مساحت فاکتور قبلی باشد.', 400);
  }
  const gross = new InvoiceDecimal(line.grossAmount).mul(width).toDecimalPlaces(12);
  const discount = new InvoiceDecimal(line.discountAmount).mul(width).toDecimalPlaces(12);
  const totals = { grossAmount: gross.toFixed(12), discountAmount: discount.toFixed(12), netAmount: gross.minus(discount).toFixed(12) };
  const print = source.print && { contacts: source.print.contacts, rows: {}, contractedGross: {} };
  return { ...source, ...totals, print, areaCorrection: correction,
    lines: [{ ...line, ...totals, quantity: area.toFixed(), width: width.toFixed(),
      details: [...line.details, `مساحت از طول ${length.toFixed()} متر و عرض ${correction.widthCm} سانتی‌متر محاسبه شد`] }] };
}

const tripScope = (queueTurnId?: string): Prisma.SalesDispatchInvoiceWhereInput =>
  queueTurnId ? { OR: [{ queueTurnId }, { queueTurnId: null }] } : {};

async function readInvoiceSource(tx: Prisma.TransactionClient, loadingId: string, queueTurnId: string | null, includePrint = false) {
  const source = await readFrozenInvoiceSource(tx, loadingId, includePrint, queueTurnId ?? undefined);
  const last = await tx.salesDispatchInvoice.findFirst({
    where: { loadingId, ...tripScope(queueTurnId ?? undefined) }, orderBy: { number: 'desc' }, select: { snapshot: true, sourceHash: true },
  });
  const snapshot = last?.snapshot as unknown as IssuedInvoiceSnapshot | undefined;
  if (!snapshot?.areaCorrection) return source;
  const { number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...issuedSource } = snapshot;
  if (invoiceSourceHash(issuedSource) !== last?.sourceHash) {
    throw new SalesInvoiceError('شاهد فاکتور اصلاح‌شده معتبر نیست.', 409);
  }
  return correctInvoiceArea(source, snapshot.areaCorrection);
}
const loadingIssueAction = "ISSUE_LOADING_DOCUMENTS";
const loadingIssueKey = (actorId: string, id: string) => `loading-issue:${actorId}:${id}`;

async function findLoadingIssueReceipt(
  tx: Prisma.TransactionClient, ctx: InvoiceContext, loadingId: string, id: string,
) {
  const row = await tx.accountingDispatchCommand.findFirst({
    where: {
      actorId: ctx.actorId, action: loadingIssueAction, idempotencyKey: loadingIssueKey(ctx.actorId, id),
      candidate: { allocationRevision: { loadingId } },
    },
    select: { result: true },
  });
  return row?.result as { invoice: InvoiceReceipt; fingerprint: string } | undefined;
}
async function readLoadingReceipt(tx: Prisma.TransactionClient, ctx: InvoiceContext, loadingId: string,
  id: string, fingerprint?: string) {
  const previous = await findLoadingIssueReceipt(tx, ctx, loadingId, id);
  if (previous && fingerprint !== undefined && previous.fingerprint !== fingerprint) {
    throw new SalesInvoiceError('شناسه فرمان با درخواست قبلی مطابقت ندارد.', 409);
  }
  return previous?.invoice;
}

async function requireLoadingTrip(tx: Prisma.TransactionClient, loadingId: string, queueTurnId?: string) {
  const trips = await tx.logisticsAllocationRevision.findMany({
    where: { loadingId, queueTurnId }, distinct: ['queueTurnId'], select: { queueTurnId: true },
  });
  if (trips.length !== 1) throw new SalesInvoiceError(selectDispatchTrip, 409);
  return trips[0].queueTurnId;
}

const lock = async (tx: Prisma.TransactionClient, loadingId: string) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`SALES_INVOICE:${loadingId}`}))`;
};
async function authorize(
  tx: Prisma.TransactionClient,
  ctx: InvoiceContext,
  loadingId: string,
  write = false,
) {
  if (ctx.sellerDelegation) {
    if (!await authorizeSellerDispatch(tx, ctx.actorId, loadingId, { lock: true }))
      throw new SalesInvoiceError('وظیفه فروشنده برای این بار فعال نیست.', 403);
    return;
  }
  const loading = await tx.logisticsLoading.findUnique({
    where: { id: loadingId },
    select: { sourceKind: true, partnerCaseId: true },
  });
  if (!loading) throw new SalesInvoiceError("بارگیری پیدا نشد.", 404);
  // Price-bearing internal documents never inherit a Partner profile's operational grants.
  const actor = await tx.user.findUnique({
    where: { id: ctx.actorId },
    select: {
      id: true,
      role: true,
      isActive: true,
      partnerProfile: { select: { id: true } },
    },
  });
  if (
    !actor?.isActive ||
    actor.partnerProfile ||
    (write && ctx.workspace !== "accounting")
  )
    throw new SalesInvoiceError("دسترسی مجاز نیست.", 403);
  if (loading.partnerCaseId) {
    if (ctx.workspace === "accounting") {
      const result = await createAuditedPartnerAuthorization(
        tx,
        { actorId: ctx.actorId, purpose: "ACCOUNTING", channel: "API" },
        {
          correlationId: randomUUID(),
          reason: "دسترسی فاکتور فروش بارگیری همکار",
        },
      ).authorize(write ? "ACCOUNTING_WRITE" : "ACCOUNTING_READ", {
        kind: "CASE",
        id: loading.partnerCaseId,
      });
      if (!result.ok)
        throw new SalesInvoiceError("دسترسی پرونده همکار مجاز نیست.", 403);
    } else if (
      !(
        await authorizePartnerLoading(
          tx,
          { actorId: ctx.actorId, correlationId: randomUUID() },
          loading.partnerCaseId,
          "READ",
        )
      ).ok
    )
      throw new SalesInvoiceError("دسترسی بارگیری همکار مجاز نیست.", 403);
  } else {
    await tx.$queryRaw`SELECT id FROM users WHERE id=${ctx.actorId} FOR UPDATE`;
    await tx.$queryRaw`SELECT revision FROM effective_authorization_state WHERE id=1 FOR UPDATE`;
  }
  if (hasManagerialLoadingAuthority(actor.role)) return actor.role;
  const access = await getEffectiveUserAccess(tx, {
    userId: actor.id,
    userRole: actor.role,
  });
  const workspace = access.workspaces.find(
    (w) => w.workspace === ctx.workspace,
  )?.permission;
  const feature =
    ctx.workspace === "logistics"
      ? "logistics_loadings_view"
      : write
        ? "accounting_dispatch_candidates_manage"
        : "accounting_dispatch_candidates_view";
  if (
    !(write ? ["edit", "admin"] : ["view", "edit", "admin"]).includes(
      workspace || "",
    ) ||
    !(
      await resolveNarrowFeatureAccess(tx, {
        userId: actor.id,
        role: actor.role,
        workspace: ctx.workspace,
        feature,
        requiredPermission: write ? "edit" : "view",
      })
    ).allowed
  )
    throw new SalesInvoiceError("دسترسی مجاز نیست.", 403);
  return actor.role;
}

export { authorize as authorizeSalesInvoice };

function allDriversExited(revisions: readonly {
  queueTurnId: string;
  sealedAt: Date | null;
  physicalExit: { id: string } | null;
  manualOutageExit: { status: string } | null;
}[]) {
  // Routes read newest revisions first for each turn.
  const latest = new Map<string, (typeof revisions)[number]>();
  for (const revision of revisions) if (!latest.has(revision.queueTurnId)) latest.set(revision.queueTurnId, revision);
  return latest.size > 0 && [...latest.values()].every(revision =>
    revision.sealedAt && (revision.physicalExit || revision.manualOutageExit?.status === 'REGISTERED'));
}

export { readInvoiceSource as readCurrentTripSource };

const unchangedAfterExit = 'پیش از صدور جایگزین، مبنای مالی فاکتور پس از خروج را اصلاح کنید.';
async function wasAdministrativelyVoidedAfterExit(
  tx: Prisma.TransactionClient, invoice: { id: string; sourceHash: string; voidedAt: Date | null } | undefined | null,
  currentHash: string | null | (() => Promise<string>),
) {
  if (!invoice?.voidedAt) return false;
  const audit = await tx.dispatchLifecycleAudit.findFirst({
    where: { aggregateType: 'SALES_DISPATCH_INVOICE', aggregateId: invoice.id, eventType: 'VOIDED' },
    select: { payload: true },
  });
  if (!(audit?.payload as { afterExit?: unknown } | undefined)?.afterExit) return false;
  return invoice.sourceHash === (typeof currentHash === 'function' ? await currentHash() : currentHash);
}

export async function voidSalesInvoiceInTransaction(
  tx: Prisma.TransactionClient, ctx: InvoiceContext, loadingId: string, id: string | null,
  reason: string, requireCurrent = false, onlyIfInvalidated = false,
) {
  if (
    typeof reason !== "string" ||
    reason.trim().length < 3 ||
    reason.length > 2000
  )
    throw new SalesInvoiceError("دلیل ابطال را وارد کنید.", 400);
  if (!requireCurrent || id !== null) await authorize(tx, ctx, loadingId, true);
  await lock(tx, loadingId);
  const invoice = await tx.salesDispatchInvoice.findFirst({
    where: requireCurrent ? { loadingId, ...tripScope(ctx.queueTurnId), voidedAt: null } : { id: id ?? undefined, loadingId },
  });
  if (requireCurrent && (invoice?.id ?? null) !== id)
    throw new SalesInvoiceError("وضعیت فاکتور تغییر کرده است. جدول را به‌روزرسانی کنید و دوباره تأیید کنید.", 409);
  if (requireCurrent && !invoice) return null;
  if (!invoice) throw new SalesInvoiceError("فاکتور پیدا نشد.", 404);
  if (invoice.voidedAt) return { id: invoice.id };
  const exited = await tx.logisticsAllocationRevision.findFirst({
    where: {
      loadingId, queueTurnId: invoice.queueTurnId ?? undefined,
      OR: [
        { physicalExit: { isNot: null } },
        { manualOutageExit: { status: "REGISTERED" } },
      ],
    },
  });
  if (exited || onlyIfInvalidated) {
    let currentHash: string | null = null;
    try {
      currentHash = invoiceSourceHash(await readInvoiceSource(tx, loadingId, invoice.queueTurnId));
    } catch (error) {
      if (exited || !(error instanceof SalesInvoiceError)) throw error;
    }
    if (currentHash === invoice.sourceHash)
      throw new SalesInvoiceError(
        exited ? "پس از خروج، ابتدا گردش اصلاح ارسال را تکمیل کنید."
          : "فاکتور فروش در حال حاضر معتبر است. وضعیت اسناد را به‌روزرسانی کنید.",
      );
  }
  await persistInvoiceVoid(tx, invoice, { actorId: ctx.actorId, reason: reason.trim() });
  return { id: invoice.id };
}

const transaction = async <T>(
  db: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  retryLoadingIssueReceiptRace = false,
) => {
  for (let attempt = 0; ; attempt++)
    try {
      return await db.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 60000,
        maxWait: 10000,
      });
    } catch (error) {
      const target =
        error instanceof Prisma.PrismaClientKnownRequestError
          ? error.meta?.target
          : null;
      const invoiceRace =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        ((Array.isArray(target) && (target.includes("loadingId") || target.includes("queueTurnId"))) ||
          (typeof target === "string" &&
            target.startsWith("sales_dispatch_invoices_")));
      const receiptRace = retryLoadingIssueReceiptRace &&
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" &&
        ((Array.isArray(target) && target.includes("candidateId") && target.includes("idempotencyKey")) ||
          (typeof target === "string" && target.startsWith("accounting_dispatch_commands_")));
      const retry = invoiceRace || receiptRace || isRetryableDispatchTransactionError(error);
      if (!retry) throw error;
      if (attempt >= 2)
        throw new SalesInvoiceError(
          "اطلاعات فاکتور هم‌زمان تغییر کرد؛ تازه‌سازی کنید و دوباره تلاش کنید.",
        );
    }
};
export function createSalesInvoiceService(
  db: PrismaClient,
  render = renderSalesInvoicePdf,
  documentStorage?: DispatchArtifactStorage,
  renderPartnerCustomerPdf?: (html: string) => Promise<Buffer>,
) {
  return {
    reservation: async (ctx: InvoiceContext, loadingId: string, id: string, change?: ReservationChange) =>
      transaction(db, async tx => {
        if (ctx.workspace !== 'accounting' || ctx.sellerDelegation)
          throw new SalesInvoiceError('دسترسی رزرو مجاز نیست.', 403);
        await authorize(tx, ctx, loadingId, true);
        await lock(tx, loadingId);
        const invoice = await tx.salesDispatchInvoice.findFirst({ where: { id, loadingId } });
        if (!invoice?.queueTurnId) throw new SalesInvoiceError('فاکتور سفر پیدا نشد.', 404);
        if (change !== undefined && (!change || typeof change.idempotencyKey !== 'string'
          || !/^[a-zA-Z0-9_-]{8,100}$/.test(change.idempotencyKey) || typeof change.reason !== 'string'
          || change.reason.trim().length < 3 || change.reason.length > 2000))
          throw new SalesInvoiceError('شناسه درخواست و دلیل تغییر رزرو الزامی است.', 400);
        const state = await reservationState(tx, id, invoice.snapshot as unknown as InvoiceSource, invoice.sourceHash);
        const previous = change && state.history.find(event =>
          (event.payload as any).idempotencyKey === change.idempotencyKey);
        if (previous) {
          if (previous.actorId !== ctx.actorId || (previous.payload as any).fingerprint !== sourceHash(change))
            throw new SalesInvoiceError('شناسه درخواست متعلق به تغییر دیگری است.');
          return previous.payload;
        }
        let editable = !invoice.voidedAt && !await tripExited(tx, loadingId, invoice.queueTurnId);
        if (editable) {
          try { await assertLoadingSalesInvoice(tx, loadingId, invoice.queueTurnId); }
          catch (error) {
            if (!(error instanceof SalesInvoiceError)) throw error;
            editable = false;
          }
        }
        if (!change) {
          const actorIds = [...new Set([...state.history, ...state.preview.movements].map(row => row.actorId))];
          const users = await tx.user.findMany({ where: { id: { in: actorIds } },
            select: { id: true, firstName: true, lastName: true } });
          const actorNames = Object.fromEntries(users.map(user => [user.id, [user.firstName, user.lastName].filter(Boolean).join(' ')]));
          return { ...state.preview, history: state.history, actorNames, editable };
        }
        if (!editable) throw new SalesInvoiceError('تغییر رزرو فقط پیش از خروج و با فاکتور معتبر مجاز است.');
        const result = await state.apply(ctx.actorId, change);
        await auditSalesInvoice(tx, id, 'RESERVATION', result, ctx.actorId);
        return result;
      }),
    prepareLoadingIssue: async (ctx: InvoiceContext, loadingId: string, command?: LoadingIssueCommand) =>
      transaction(db, async tx => {
        await authorize(tx, ctx, loadingId, true);
        // Old tabs can still retrieve a completed whole-loading command after a split.
        if (command) {
          const receipt = await readLoadingReceipt(tx, ctx, loadingId, command.id, command.fingerprint);
          if (receipt) return receipt;
        }
        await requireLoadingTrip(tx, loadingId, ctx.queueTurnId);
        return undefined;
      }),
    loadingIssueReceipt: async (ctx: InvoiceContext, loadingId: string, id: string, fingerprint?: string) =>
      transaction(db, async (tx) => {
        await authorize(tx, ctx, loadingId, true);
        return readLoadingReceipt(tx, ctx, loadingId, id, fingerprint);
      }),
    list: async (ctx: InvoiceContext, loadingId: string, purpose?: "print") =>
      transaction(db, async (tx) => {
        const role = await authorize(tx, ctx, loadingId);
        const rows = await tx.salesDispatchInvoice.findMany({
          where: { loadingId, ...tripScope(ctx.queueTurnId) },
          orderBy: { number: "desc" },
          select: {
            queueTurnId: true,
            id: true,
            number: true,
            sourceHash: true,
            issuedAt: true,
            voidedAt: true,
            voidReason: true,
            replacesId: true,
            splitFromId: true,
            partnerCustomerInvoice: { select: { number: true } },
            buyerConfirmation: { select: {
              decidedAt: true, discrepancy: true, linkExpiresAt: true,
              initialSmsIntent: { select: { status: true } },
            } },
          },
        });
        // A historical whole-loading invoice is still printable as a complete bundle.
        if (purpose === "print" && (ctx.queueTurnId || !rows.some(row => !row.voidedAt && row.queueTurnId === null))) {
          await requireLoadingTrip(tx, loadingId, ctx.queueTurnId);
        }
        const check = async (turn: string | null) => {
          try {
            const source = await readInvoiceSource(tx, loadingId, turn);
            return { source, hash: invoiceSourceHash(source), reason: null };
          } catch (error) {
            if (!(error instanceof SalesInvoiceError)) throw error;
            return { source: undefined, hash: null, reason: error.message };
          }
        };
        const scope = rows[0]?.queueTurnId === null ? null : ctx.queueTurnId ?? rows[0]?.queueTurnId ?? null;
        const checks = new Map<string | null, Awaited<ReturnType<typeof check>>>();
        for (const turn of new Set([scope, ...rows.map(row => row.queueTurnId)])) checks.set(turn, await check(turn));
        const { source, hash } = checks.get(scope)!;
        let { reason } = checks.get(scope)!;
        const replacementNeedsCorrection = await wasAdministrativelyVoidedAfterExit(tx, rows[0], hash);
        if (replacementNeedsCorrection) {
          reason = unchangedAfterExit;
        }
        const [revisions, cutover] = await Promise.all([
          tx.logisticsAllocationRevision.findMany({ where: { loadingId, queueTurnId: scope ?? undefined },
            orderBy: [{ queueTurnId: 'asc' }, { revisionNumber: 'desc' }],
            include: { physicalExit: { select: { id: true } }, manualOutageExit: { select: { status: true } },
              candidate: { include: { waybills: { include: {
              documentArtifacts: { select: { kind: true } }, legacyReconstruction: { select: { id: true } },
            } } } } } } ),
          tx.shipmentStatementCutover.findUnique({ where: { id: 'customer-shipment-statements' }, select: { cutoverAt: true } }),
        ]);
        const latest = new Map<string, typeof revisions[number]>();
        for (const revision of revisions) if (!latest.has(revision.queueTurnId)) latest.set(revision.queueTurnId, revision);
        const documentsComplete = Boolean(cutover && latest.size && [...latest.values()].every(revision => {
          const legacy = revision.sourceKind === 'SALES_CONTRACT' && (!cutover.cutoverAt || !isPostCutoverFinalization(revision.finalizedAt, cutover.cutoverAt));
          return classifyLoadingDocumentPart(revision, true, legacy).state === 'COMPLETE';
        }));
        const recovery = !replacementNeedsCorrection && ctx.workspace === 'accounting' && cutover && latest.size === 1 &&
          rows.length && rows.every(row => row.voidedAt) && !documentsComplete
          ? await readLegacyLoadingRecovery(tx, loadingId, cutover.cutoverAt) : null;
        const buyerLinksRetired = await dispatchDeliveryReceiptsAreActive(tx);
        return {
          ready: Boolean(hash) && !replacementNeedsCorrection,
          replacementNeedsCorrection,
          areaReplacement: replacementNeedsCorrection && ctx.workspace === 'accounting' &&
            (role === 'ADMIN' || role === 'MANAGER') && allDriversExited(revisions) &&
            source?.lines.length === 1 && !source.lines[0].cutArea && ['squareMeter','m2'].includes(source.lines[0].unit) && !source.areaCorrection
            ? { invoiceId: rows[0].id, number: rows[0].number.toString(), length: source.lines[0].quantity }
            : null,
          canVoidAfterExit: ctx.workspace === 'accounting' &&
            (role === 'ADMIN' || role === 'MANAGER') && allDriversExited(revisions),
          documentsComplete,
          blockedReason: reason,
          recovery: recovery ? {
            waybillId: recovery.waybill.id, waybillNumber: recovery.waybill.number.toString(),
            invoiceId: recovery.invoice.id, invoiceNumber: recovery.invoice.number.toString(),
          } : null,
          invoices: rows.map(({ buyerConfirmation, partnerCustomerInvoice, ...row }) => ({
            ...row,
            ...(ctx.workspace === 'accounting' && {
              customerInvoiceNumber: partnerCustomerInvoice?.number.toString() ?? null,
            }),
            ...(ctx.workspace === "accounting" && buyerConfirmation ? { buyerConfirmation: {
              decidedAt: buyerConfirmation.decidedAt,
              discrepancy: buyerConfirmation.discrepancy,
              linkExpiresAt: buyerConfirmation.linkExpiresAt,
              linkRetired: buyerLinksRetired,
              smsStatus: buyerConfirmation.initialSmsIntent.status,
            } } : {}),
            number: row.number.toString(),
            status: row.voidedAt
              ? "VOIDED"
              : row.sourceHash === checks.get(row.queueTurnId)?.hash
                ? "ISSUED"
                : "INVALIDATED",
            invalidReason:
              row.sourceHash === checks.get(row.queueTurnId)?.hash
                ? null
                : checks.get(row.queueTurnId)?.reason || "اقلام یا شواهد بارگیری تغییر کرده است.",
          })),
        };
      }),
    resendBuyerCode: async (ctx: InvoiceContext, loadingId: string, invoiceId: string) =>
      transaction(db, async tx => {
        await authorize(tx, ctx, loadingId, true);
        if (!await resendBuyerInvoiceCodeByInvoice(tx, invoiceId, loadingId, ctx.actorId)) {
          throw new SalesInvoiceError('در این لحظه امکان ارسال دوبارهٔ کد خریدار وجود ندارد.', 409);
        }
      }),
    issue: async (ctx: InvoiceContext, loadingId: string, requestKey: string, command?: LoadingIssueCommand,
      replacement?: AreaReplacement) =>
      transaction(db, async (tx) => {
        if (!requestKey?.trim() || requestKey.length > 200)
          throw new SalesInvoiceError("شناسه درخواست صدور معتبر نیست.", 400);
        const role = await authorize(tx, ctx, loadingId, true);
        if (replacement) {
          if (ctx.workspace !== 'accounting' || (role !== 'ADMIN' && role !== 'MANAGER'))
            throw new SalesInvoiceError('صدور جایگزین اصلاحی به مجوز مدیر یا ادمین حسابداری نیاز دارد.', 403);
          if (typeof replacement.widthCm !== 'string' || !/^\d{1,2}(?:\.\d{1,6})?$/.test(replacement.widthCm) ||
              typeof replacement.reason !== 'string' || replacement.reason.trim().length < 3 || replacement.reason.length > 2000)
            throw new SalesInvoiceError('عرض سنگ به سانتی‌متر و دلیل اصلاح را بررسی کنید.', 400);
        }
        await assertCanonicalDispatchCommandAllowed(tx);
        await lock(tx, loadingId);
        if (command) {
          const previous = await findLoadingIssueReceipt(tx, ctx, loadingId, command.id);
          if (previous) {
            if (ctx.queueTurnId && !await tx.salesDispatchInvoice.findFirst({
              where: { id: previous.invoice.id, loadingId, ...tripScope(ctx.queueTurnId) }, select: { id: true },
            })) throw new SalesInvoiceError('فرمان مربوط به سفر دیگری است.', 409);
            if (previous.fingerprint !== command.fingerprint) {
              throw new SalesInvoiceError('شناسه فرمان با درخواست قبلی مطابقت ندارد.', 409);
            }
            return previous.invoice;
          }
        }
        const finish = async (invoice: InvoiceReceipt) => {
          if (command) {
            const candidate = await tx.accountingDispatchCandidate.findFirst({
              where: { allocationRevisionId: { in: [...(ctx.expectedRevisionIds ?? [])] } },
              orderBy: { id: 'asc' },
              select: { id: true },
            });
            if (!candidate) throw new SalesInvoiceError('تخصیص نهایی رانندگان برای این بارگیری پیدا نشد.');
            await tx.accountingDispatchCommand.create({ data: {
              candidateId: candidate.id, actorId: ctx.actorId, action: loadingIssueAction,
              idempotencyKey: loadingIssueKey(ctx.actorId, command.id),
              result: { invoice, fingerprint: command.fingerprint },
            } });
          }
          return invoice;
        };
        if (!ctx.queueTurnId && !replacement && !ctx.requireDispatchDocumentGate) {
          const historical = await tx.salesDispatchInvoice.findUnique({
            where: { loadingId_requestKey: { loadingId, requestKey } },
            select: { id: true, number: true, queueTurnId: true },
          });
          if (historical?.queueTurnId === null) return { id: historical.id, number: historical.number.toString() };
        }
        const queueTurnId = await requireLoadingTrip(tx, loadingId, ctx.queueTurnId);
        if (ctx.requireDispatchDocumentGate) {
          const gate = await loadShipmentStatementRuntimeStateUnderLock(tx);
          if (!gate) throw new SalesInvoiceError('وضعیت گذار اسناد قابل بررسی نیست.');
          const revisions = await tx.logisticsAllocationRevision.findMany({ where: { loadingId, queueTurnId: ctx.queueTurnId },
            orderBy: [{ queueTurnId: 'asc' }, { revisionNumber: 'desc' }],
            select: { id: true, queueTurnId: true, sourceKind: true, finalizedAt: true, sealedAt: true,
              candidate: { select: { status: true, waybills: { where: { status: { in: ['ISSUED', 'EXIT_RECORDED'] } },
                select: { id: true, integrityHash: true, legacyReconstruction: { select: { allocationRevisionId: true, sourceIntegrityHash: true,
                  waybillIntegrityHash: true, pdfSha256: true, pdf: true } }, documentArtifacts: { where: { kind: { in: ['WAYBILL', 'STATEMENT'] } },
                  select: { kind: true, storageKey: true, byteLength: true, sha256: true } } } } } } } });
          const latest = new Map<string, typeof revisions[number]>();
          for (const revision of revisions) if (!latest.has(revision.queueTurnId)) latest.set(revision.queueTurnId, revision);
          if (!latest.size || [...latest.values()].some(revision => revision.sourceKind !== 'PARTNER_CASE' && gate?.cutoverAt &&
            isPostCutoverFinalization(revision.finalizedAt, gate.cutoverAt) && !isShipmentStatementFlowActive(process.env, gate))) {
            throw new SalesInvoiceError('مسیر صدور اسناد در حال حاضر فعال نیست؛ دوباره وضعیت بارگیری را بررسی کنید.');
          }
          const actualRevisionIds = [...latest.values()].map(revision => revision.id).sort();
          const expectedRevisionIds = [...(ctx.expectedRevisionIds ?? [])].sort();
          if (actualRevisionIds.length !== expectedRevisionIds.length ||
            actualRevisionIds.some((id, index) => id !== expectedRevisionIds[index])) {
            throw new SalesInvoiceError('تخصیص راننده‌ها تغییر کرده است؛ اطلاعات را دوباره بررسی کنید.');
          }
          if (ctx.expectedWaybillId && (latest.size !== 1 ||
              [...latest.values()][0].candidate?.waybills[0]?.id !== ctx.expectedWaybillId)) {
            throw new SalesInvoiceError('بارنامه صادرشده تغییر کرده است؛ اسناد را به‌روزرسانی کنید.');
          }
          const artifacts: Array<{ storageKey: string; byteLength: number; sha256: string }> = [];
          for (const revision of latest.values()) {
            const waybills = revision.candidate?.waybills ?? [];
            const documents = waybills[0]?.documentArtifacts ?? [];
            const waybill = waybills[0];
            const legacy = revision.sourceKind === 'SALES_CONTRACT' && (!gate?.cutoverAt || !isPostCutoverFinalization(revision.finalizedAt, gate.cutoverAt));
            const waybillDocuments = documents.filter(document => document.kind === 'WAYBILL');
            if (!revision.sealedAt || revision.candidate?.status !== 'ACCEPTED' || waybills.length !== 1) {
              throw new SalesInvoiceError('فایل‌های بارنامه یکی از راننده‌ها کامل نیست.');
            }
            if (legacy && waybill.legacyReconstruction && waybillDocuments.length === 0) {
              const reconstructed = waybill.legacyReconstruction;
              if (reconstructed.allocationRevisionId !== revision.id || reconstructed.waybillIntegrityHash !== waybill.integrityHash ||
                bytesHash(reconstructed.pdf) !== reconstructed.pdfSha256) throw new SalesInvoiceError('بارنامه بازسازی‌شده معتبر نیست.');
              const freshness = await allocationPricingIntegrityVerifier.assess({ transaction: tx, allocationRevisionId: revision.id,
                expectedSourceIntegrityHash: reconstructed.sourceIntegrityHash });
              if (freshness.status !== 'CURRENT') throw new SalesInvoiceError('شواهد قیمت بارگیری به بررسی نیاز دارند.');
            } else if (waybillDocuments.length !== 1 || (legacy && waybill.legacyReconstruction) ||
              (!legacy && documents.filter(document => document.kind === 'STATEMENT').length !== 1)) {
              throw new SalesInvoiceError('فایل‌های بارنامه یکی از راننده‌ها کامل نیست.');
            }
            for (const document of legacy ? waybillDocuments : documents) {
              const byteLength = Number(document.byteLength);
              if (!Number.isSafeInteger(byteLength) || byteLength < 1) throw new SalesInvoiceError('اندازه فایل سند معتبر نیست.');
              artifacts.push({ storageKey: document.storageKey, byteLength, sha256: document.sha256 });
            }
          }
          if (artifacts.length && !documentStorage) throw new SalesInvoiceError('بررسی فایل اسناد در دسترس نیست.');
          // The transaction holds the same storage-key locks used by publication
          // and removal until the invoice transaction commits.
          try {
            if (artifacts.length) await verifyDispatchArtifactStorageUnderLock({ transaction: tx, storage: documentStorage!, artifacts });
          } catch (error) {
            if (error instanceof DispatchDocumentIntegrityError) {
              throw new SalesInvoiceError('فایل بارنامه یا صورت‌حساب ناقص یا مخدوش است؛ ابتدا بازیابی اسناد را بررسی کنید.');
            }
            throw error;
          }
        }
        const replay = await tx.salesDispatchInvoice.findUnique({
          where: { loadingId_requestKey: { loadingId, requestKey } },
        });
        if (replay) {
          if (replay.queueTurnId && replay.queueTurnId !== queueTurnId) throw new SalesInvoiceError("شناسه صدور به سفر دیگری تعلق دارد.", 409);
          if (replacement) {
            const correction = (replay.snapshot as unknown as IssuedInvoiceSnapshot).areaCorrection;
            if (replay.replacesId !== replacement.invoiceId || correction?.widthCm !== replacement.widthCm ||
                correction.reason !== replacement.reason.trim())
              throw new SalesInvoiceError('شناسه صدور به درخواست دیگری تعلق دارد.', 409);
          }
          return finish({ id: replay.id, number: replay.number.toString() });
        }
        const active = await tx.salesDispatchInvoice.findFirst({
          where: { loadingId, ...tripScope(queueTurnId), voidedAt: null },
        });
        let source = await readInvoiceSource(tx, loadingId, active ? active.queueTurnId : queueTurnId, true);
        let hash = invoiceSourceHash(source);
        if (active) {
          if (replacement) throw new SalesInvoiceError('برای این بارگیری فاکتور فعال وجود دارد.', 409);
          if (active.sourceHash !== hash)
            throw new SalesInvoiceError(
              "ابتدا فاکتور قبلی را با دلیل معتبر باطل کنید.",
            );
          if (ctx.sellerDelegation &&
              !await tx.partnerCustomerDispatchInvoice.findUnique({ where: { invoiceId: active.id }, select: { invoiceId: true } })) {
            await issuePartnerCustomerDispatchInvoice(tx, active.id, active.snapshot as unknown as IssuedInvoiceSnapshot, renderPartnerCustomerPdf);
          }
          return finish({ id: active.id, number: active.number.toString() });
        }
        const predecessor = await tx.salesDispatchInvoice.findFirst({
          where: { loadingId, ...tripScope(queueTurnId) },
          orderBy: { number: "desc" },
        });
        const split = predecessor?.queueTurnId === null &&
          (predecessor.snapshot as unknown as InvoiceSource).drivers.length > 1;
        const previousBasis = split ? async () => invoiceSourceHash(await readInvoiceSource(tx, loadingId, null)) : hash;
        const needsCorrection = await wasAdministrativelyVoidedAfterExit(tx, predecessor, previousBasis);
        if (replacement) {
          if (split || !needsCorrection || predecessor?.id !== replacement.invoiceId || source.areaCorrection)
            throw new SalesInvoiceError('فاکتور قبلی برای این اصلاح آماده نیست. صفحه را تازه کنید.', 409);
          source = correctInvoiceArea(source, { basisHash: hash, widthCm: replacement.widthCm, reason: replacement.reason.trim() });
          hash = invoiceSourceHash(source);
        } else if (needsCorrection) {
          throw new SalesInvoiceError(unchangedAfterExit);
        }
        const [{ number }] = await tx.$queryRaw<
          Array<{ number: bigint }>
        >`SELECT nextval('sales_dispatch_invoice_number_seq') AS number`;
        const snapshot: IssuedInvoiceSnapshot = {
          ...source,
          pdfLayoutVersion: salesInvoicePdfLayoutVersion,
          number: number.toString(),
          issuedAt: new Date().toISOString(),
          replacesNumber: predecessor?.number.toString() ?? null,
        };
        const pdf = await render(snapshot),
          id = randomUUID();
        await tx.salesDispatchInvoice.create({
          data: {
            id,
            number,
            loadingId, queueTurnId,
            requestKey,
            sourceHash: hash,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            pdf,
            pdfSha256: bytesHash(pdf),
            issuedAt: new Date(snapshot.issuedAt),
            issuedBy: ctx.actorId,
            replacesId: split ? undefined : predecessor?.id,
            splitFromId: split ? predecessor.id : undefined,
          },
        });
        if (predecessor && !split) await correctPostedTrip(tx,{actorId:ctx.actorId,source,correctionId:id,
          reason:replacement?.reason.trim() ?? predecessor.voidReason ?? 'جایگزینی فاکتور خروج'});
        await issuePartnerCustomerDispatchInvoice(tx, id, snapshot, renderPartnerCustomerPdf);
        await auditSalesInvoice(
          tx,
          id,
          "ISSUED",
          {
            loadingId,
            number: number.toString(),
            sourceHash: hash,
            pdfSha256: bytesHash(pdf),
            replacesId: predecessor?.id ?? null, queueTurnId, split,
          },
          ctx.actorId,
        );
        if (queueTurnId && !await tripExited(tx, loadingId, queueTurnId)) {
          const state = await reservationState(tx, id, snapshot, hash);
          if (state.preview.sources.length)
            await auditSalesInvoice(tx, id, 'RESERVATION', await state.apply(ctx.actorId), ctx.actorId);
        }
        return finish({ id, number: number.toString() });
      }, Boolean(command)),
    void: async (
      ctx: InvoiceContext,
      loadingId: string,
      id: string,
      reason: string,
      onlyIfInvalidated = false,
    ) =>
      transaction(db, async (tx) => {
        return (await voidSalesInvoiceInTransaction(tx, ctx, loadingId, id, reason, false, onlyIfInvalidated))!;
      }),
    voidAfterExit: async (ctx: InvoiceContext, loadingId: string, id: string, reason: unknown, customerInvoiceNumber: unknown) =>
      transaction(db, async tx => {
        if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 2000 ||
            !(customerInvoiceNumber === null || typeof customerInvoiceNumber === 'string' && /^\d{1,19}$/.test(customerInvoiceNumber))) {
          throw new SalesInvoiceError('دلیل ابطال و فاکتورهای مرتبط را بررسی کنید.', 400);
        }
        const role = await authorize(tx, ctx, loadingId, true);
        if (ctx.workspace !== 'accounting' || (role !== 'ADMIN' && role !== 'MANAGER')) {
          throw new SalesInvoiceError('ابطال مدیریتی پس از خروج به دسترسی مدیر یا ادمین حسابداری نیاز دارد.', 403);
        }
        await lock(tx, loadingId);
        const invoice = await tx.salesDispatchInvoice.findFirst({
          where: { id, loadingId },
          include: { partnerCustomerInvoice: { select: { number: true } } },
        });
        if (!invoice) throw new SalesInvoiceError('فاکتور پیدا نشد.', 404);
        if ((invoice.partnerCustomerInvoice?.number.toString() ?? null) !== customerInvoiceNumber) {
          throw new SalesInvoiceError('فاکتور مشتری تغییر کرده است. صفحه را به‌روز کنید و دوباره تأیید کنید.', 409);
        }
        if (invoice.voidedAt) return { id: invoice.id };
        const revisions = await tx.logisticsAllocationRevision.findMany({
          where: { loadingId, queueTurnId: invoice.queueTurnId ?? undefined },
          orderBy: [{ queueTurnId: 'asc' }, { revisionNumber: 'desc' }],
          select: { queueTurnId: true, sealedAt: true,
            physicalExit: { select: { id: true } }, manualOutageExit: { select: { status: true } } },
        });
        if (!allDriversExited(revisions)) {
          throw new SalesInvoiceError(invoice.queueTurnId ? 'خروج این سفر هنوز ثبت نشده است.'
            : 'برای ابطال مدیریتی پس از خروج، خروج همه راننده‌های بارگیری باید ثبت شده باشد.', 409);
        }
        await persistInvoiceVoid(tx, invoice, {
          actorId: ctx.actorId, reason: reason.trim(), afterExit: { customerInvoiceNumber },
        });
        return { id: invoice.id };
      }),
    download: async (ctx: InvoiceContext, loadingId: string, id: string, requireCurrent = false, original = false) =>
      transaction(db, async (tx) => {
        await authorize(tx, ctx, loadingId);
        const invoice = await tx.salesDispatchInvoice.findFirst({
          where: { id, loadingId },
        });
        if (!invoice) throw new SalesInvoiceError("فاکتور پیدا نشد.", 404);
        if (bytesHash(invoice.pdf) !== invoice.pdfSha256)
          throw new SalesInvoiceError(
            "فایل فاکتور با شاهد ثبت‌شده مطابقت ندارد.",
          );
        let reason = invoice.voidReason || (invoice.voidedAt ? "فاکتور باطل شده است." : null);
        if (!reason)
          try {
            if (
              invoiceSourceHash(await readInvoiceSource(tx, loadingId, invoice.queueTurnId)) !==
              invoice.sourceHash
            )
              reason = "شواهد بارگیری تغییر کرده است.";
          } catch (error) {
            if (!(error instanceof SalesInvoiceError)) throw error;
            reason = error.message;
          }
        if (requireCurrent && reason) throw new SalesInvoiceError('فاکتور فروش معتبر برای چاپ موجود نیست.');
        const snapshot = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
        const { number: _number, issuedAt: _issuedAt, replacesNumber: _replacesNumber,
          pdfLayoutVersion: _layout, documentStatus: _status, ...issuedSource } = snapshot;
        if (invoiceSourceHash(issuedSource) !== invoice.sourceHash)
          throw new SalesInvoiceError('نسخه ذخیره‌شده فاکتور با شاهد صدور مطابقت ندارد.');
        let print = snapshot.print;
        // Historical partial cuts may have a contract length but no loaded area.
        // Refresh only the matching measurement cells, never amounts or the audit PDF.
        if (!original && !snapshot.areaCorrection && print && (snapshot.pdfLayoutVersion ?? 0) >= 5) {
          const missing = Object.entries(print.rows).filter(([, rows]) =>
            rows.some(row => row.category === 'سنگ مصرفی' && (!row.squareMeasurement || row.squareMeasurement === '—')));
          if (missing.length) {
            const refreshed = await readIssuedInvoicePrint(tx, snapshot);
            if (refreshed) {
              const rows = { ...print.rows };
              for (const [key, saved] of missing) {
                rows[key] = saved.map((row, i) => {
                  const projected = refreshed.rows[key]?.[i];
                  if (row.category !== 'سنگ مصرفی' || projected?.category !== row.category ||
                      projected.code !== row.code || projected.description !== row.description ||
                      !projected.squareMeasurement || projected.squareMeasurement === '—' ||
                      (row.squareMeasurement && row.squareMeasurement !== '—')) return row;
                  const { length, width, count, linearMeasurement, squareMeasurement } = projected;
                  return { ...row, length, width, count, linearMeasurement, squareMeasurement };
                });
              }
              print = { ...print, rows };
            }
          }
        }
        // Versions 6 and 7 already froze the other measurement inputs.
        if (!original && !snapshot.areaCorrection && snapshot.pdfLayoutVersion !== salesInvoicePdfLayoutVersion &&
            snapshot.pdfLayoutVersion !== 6 && snapshot.pdfLayoutVersion !== 7) {
          if (snapshot.pdfLayoutVersion === 5) {
            // Only quantity cells changed since v5. Keep the issued monetary breakdown intact.
            if (print && hasCountedProducts(snapshot)) {
              const refreshed = await readIssuedInvoicePrint(tx, snapshot);
              if (refreshed?.countedMeasurements) print = { ...print, countedMeasurements: refreshed.countedMeasurements };
            }
          } else {
            print = (await readIssuedInvoicePrint(tx, snapshot)) ?? print;
          }
        }
        const sepidarInvoiceNumbers = original ? [] : await readSepidarInvoiceNumbers(tx, loadingId);
        const buyerDelivery = original ? undefined : await readBuyerDeliveryPrintStatus(tx,
          snapshot.evidence?.map(item => item.waybillId) ?? []);
        const bytes = original ? invoice.pdf : await render({
          ...snapshot, print, pdfLayoutVersion: salesInvoicePdfLayoutVersion,
          documentStatus: invoice.voidedAt ? "VOIDED" : reason ? "INVALIDATED" : undefined,
        }, reason ?? undefined, sepidarInvoiceNumbers, buyerDelivery);
        await auditSalesInvoice(
          tx,
          id,
          "DOWNLOADED",
          { loadingId, status: invoice.voidedAt ? "VOIDED" : reason ? "INVALIDATED" : "ISSUED", original },
          ctx.actorId,
        );
        return { bytes, number: invoice.number.toString() };
      }),
  };
}

/** Run inside the exit transaction. The trip invoice supplements, never replaces, exit authority. */
export async function assertLoadingSalesInvoice(
  tx: Prisma.TransactionClient,
  loadingId: string,
  queueTurnId: string,
  occurredAt?: Date,
) {
  await lock(tx, loadingId);
  const matches = await tx.salesDispatchInvoice.findMany({
    where: { loadingId, ...tripScope(queueTurnId), voidedAt: null }, take: 2,
  });
  const invoice = matches.length === 1 ? matches[0] : null;
  if (!invoice)
    throw new SalesInvoiceError(
      "خروج مجاز نیست؛ فاکتور فروش سفر هنوز صادر نشده است.",
    );
  if (occurredAt && invoice.issuedAt > occurredAt)
    throw new SalesInvoiceError(
      "فاکتور فروش باید پیش از زمان واقعی خروج صادر شده باشد.",
    );
  const source = await readInvoiceSource(tx, loadingId, invoice.queueTurnId);
  if (
    !source.drivers.some(driver => driver.id === queueTurnId) ||
    invoiceSourceHash(source) !== invoice.sourceHash ||
    bytesHash(invoice.pdf) !== invoice.pdfSha256
  )
    throw new SalesInvoiceError(
      "خروج مجاز نیست؛ فاکتور سفر معتبر نیست و به اصلاح حسابداری نیاز دارد.",
    );
  return invoice.id;
}
