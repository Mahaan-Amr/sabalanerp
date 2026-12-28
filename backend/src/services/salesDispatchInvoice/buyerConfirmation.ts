import { MAX_SMS_ATTEMPTS } from '../smsSubmission';
import { smsActivation } from '../smsTracking';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma, SalesInvoiceBuyerConfirmation } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import smsService from '../smsService';
import { assertSmsWorkerOwner } from '../recoveryRuntime';
import { readSalesInvoicePresentationPdf, type IssuedInvoiceSnapshot } from './render';
import { readSepidarInvoiceNumbers } from '../sepidarDispatchInvoices';
import { auditSalesInvoice } from './lifecycle';
import { presentOrdinaryBuyerInvoice, presentPartnerBuyerInvoice } from './buyerInvoicePresentation';
import { readPartnerCustomerInvoicePresentationPdf, type PartnerCustomerInvoiceSnapshot } from './partnerCustomerInvoice';
import { invoiceSourceHash } from './source';
import { dispatchDeliveryReceiptsAreActive } from '../dispatchDeliveryReceipts';
import { MANAGER_RECORDED_PAST_EXIT_SOURCE } from '../shipmentQuantityProjection';

const DAY_MS = 86_400_000;
const RESEND_COOLDOWN_MS = 60_000;
const VERIFIED_TTL_MS = 30 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_RESENDS = 10;

const secret = () => process.env.JWT_SECRET;

export function buyerInvoiceResendAvailableAt(row: Pick<SalesInvoiceBuyerConfirmation,
  'decidedAt' | 'linkExpiresAt' | 'codeGeneration' | 'lastRequestedAt'>, at = new Date()) {
  if (!secret() || !smsService.hasSalesInvoiceBuyerTemplate() || row.decidedAt ||
      row.linkExpiresAt <= at || row.codeGeneration >= MAX_RESENDS) return null;
  const availableAt = new Date(row.lastRequestedAt.getTime() + RESEND_COOLDOWN_MS);
  return availableAt < row.linkExpiresAt ? availableAt : null;
}

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
function sign(purpose: string, value: string) {
  const key = secret();
  if (!key) throw new Error('JWT_SECRET is required for buyer invoice confirmation.');
  return createHmac('sha256', key).update(`sales-invoice-buyer:${purpose}:${value}`).digest();
}
function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
const linkToken = (id: string) => sign('link', id).subarray(0, 16).toString('base64url');
const currentCode = (row: Pick<SalesInvoiceBuyerConfirmation, 'id' | 'codeGeneration'>) =>
  String(sign('otp', `${row.id}:${row.codeGeneration}`).readUInt32BE() % 1_000_000).padStart(6, '0');
const reviewTicket = (row: SalesInvoiceBuyerConfirmation) =>
  sign('review', `${row.id}:${row.codeGeneration}:${row.verifiedAt?.getTime()}`).toString('base64url');

export async function registerBuyerConfirmationAtExit(
  tx: Prisma.TransactionClient,
  input: { invoiceId: string; smsIntentId: string; phoneNumber: string | null; at: Date; pastExitAt?: Date },
) {
  if (await dispatchDeliveryReceiptsAreActive(tx, input.at) || !input.phoneNumber || !secret() || !smsService.hasSalesInvoiceBuyerTemplate()) return;
  const invoice = await tx.salesDispatchInvoice.findUnique({
    where: { id: input.invoiceId },
    select: { snapshot: true, issuedAt: true, voidedAt: true, loading: { select: { partnerCaseId: true, sourceKind: true } },
      partnerCustomerInvoice: { select: { invoiceId: true } },
      buyerConfirmation: { select: { id: true } } },
  });
  if (!invoice || invoice.buyerConfirmation ||
      (invoice.voidedAt && (!input.pastExitAt || input.pastExitAt < invoice.issuedAt || input.pastExitAt >= invoice.voidedAt))) return;
  if (invoice.loading.sourceKind === 'PARTNER_CASE' && !invoice.partnerCustomerInvoice) return;
  if (invoice.loading.sourceKind === 'SALES_CONTRACT' && invoice.loading.partnerCaseId) return;
  const snapshot = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  const waybillIds = [...new Set(snapshot.evidence.map(item => item.waybillId))];
  if (!waybillIds.length) return;
  const exits = await tx.accountingDispatchWaybill.count({
    where: { id: { in: waybillIds }, OR: [{ status: 'EXIT_RECORDED' },
      ...(input.pastExitAt ? [{ physicalExit: { is: { method: MANAGER_RECORDED_PAST_EXIT_SOURCE } } }] : [])] },
  });
  if (exits !== waybillIds.length) return;

  const id = randomUUID();
  await tx.salesInvoiceBuyerConfirmation.create({ data: {
    id, invoiceId: input.invoiceId, initialSmsIntentId: input.smsIntentId,
    tokenHash: digest(linkToken(id)), phoneNumber: input.phoneNumber, lastRequestedAt: input.at,
    linkExpiresAt: new Date(input.at.getTime() + 30 * DAY_MS),
    codeExpiresAt: new Date(input.at.getTime() + DAY_MS),
  } });
  return true;
}

type ConfirmationDelivery = Pick<SalesInvoiceBuyerConfirmation, 'id' | 'codeGeneration' | 'phoneNumber' | 'codeExpiresAt'>;
export async function sendBuyerInvoiceConfirmation(row: ConfirmationDelivery, invoiceNumber: string, db = prisma):
  ReturnType<typeof smsService.sendSalesInvoiceBuyerConfirmation> {
  if (await dispatchDeliveryReceiptsAreActive(db)) return { success: false, failureKind: 'PROVIDER_REJECTION', error: 'Buyer invoice links are retired.' };
  assertSmsWorkerOwner();
  return smsService.sendSalesInvoiceBuyerConfirmation({
    phoneNumber: row.phoneNumber, invoiceNumber, token: linkToken(row.id), code: currentCode(row), expiresAt: row.codeExpiresAt,
  });
}

const receiptInvoiceScope: Prisma.SalesInvoiceBuyerConfirmationWhereInput = { OR: [
  { invoice: { voidedAt: null } },
  { initialSmsIntent: { physicalExit: { is: { method: MANAGER_RECORDED_PAST_EXIT_SOURCE } } } },
] };
const activeLink = { ...receiptInvoiceScope, decidedAt: null } as const;
const canConfirmReceipt = (row: { invoice: { voidedAt: Date | null }; initialSmsIntent: { physicalExit: { method: string } | null } }) =>
  !row.invoice.voidedAt || row.initialSmsIntent.physicalExit?.method === MANAGER_RECORDED_PAST_EXIT_SOURCE;
export async function getBuyerInvoiceConfirmation(token: string, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return null;
  const row = await db.salesInvoiceBuyerConfirmation.findFirst({
    where: { ...receiptInvoiceScope, tokenHash: digest(token), linkExpiresAt: { gt: at } },
    select: { phoneNumber: true, decidedAt: true, discrepancy: true, lastRequestedAt: true,
      invoice: { select: { number: true, partnerCustomerInvoice: { select: { number: true } } } } },
  });
  if (!row) return null;
  return {
    invoiceNumber: (row.invoice.partnerCustomerInvoice?.number ?? row.invoice.number).toString(),
    maskedPhone: `${row.phoneNumber.slice(0, 4)}••••${row.phoneNumber.slice(-2)}`,
    resendAt: new Date(row.lastRequestedAt.getTime() + RESEND_COOLDOWN_MS).toISOString(),
    status: row.decidedAt ? (row.discrepancy ? 'DISCREPANCY' : 'CONFIRMED') : 'PENDING',
  };
}

export async function verifyBuyerInvoiceCode(token: string, code: string, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return null;
  return db.$transaction(async tx => {
    const row = await lockBuyerConfirmation(tx, token);
    if (!row || !canConfirmReceipt(row) || row.decidedAt || row.verifiedAt || row.attempts >= MAX_ATTEMPTS ||
      row.codeExpiresAt <= at || row.linkExpiresAt <= at) return null;
    if (!equal(currentCode(row), code)) {
      await tx.salesInvoiceBuyerConfirmation.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      return null;
    }
    const verified = await tx.salesInvoiceBuyerConfirmation.update({ where: { id: row.id }, data: { verifiedAt: at } });
    return { ticket: reviewTicket(verified) };
  });
}

async function lockBuyerConfirmation(tx: Prisma.TransactionClient, token: string) {
  return lockBuyerConfirmationByHash(tx, digest(token));
}

async function lockBuyerConfirmationByHash(tx: Prisma.TransactionClient, tokenHash: string) {
  await tx.$queryRaw`SELECT "id" FROM "sales_invoice_buyer_confirmations" WHERE "tokenHash" = ${tokenHash} FOR UPDATE`;
  await tx.$queryRaw`
    SELECT invoice."id" FROM "sales_dispatch_invoices" invoice
    JOIN "sales_invoice_buyer_confirmations" confirmation ON confirmation."invoiceId" = invoice."id"
    WHERE confirmation."tokenHash" = ${tokenHash} FOR SHARE OF invoice
  `;
  return tx.salesInvoiceBuyerConfirmation.findUnique({ where: { tokenHash },
    include: { invoice: { select: { voidedAt: true, number: true } },
      initialSmsIntent: { select: { physicalExit: { select: { method: true } } } } } });
}

function reviewIsAuthorized(row: SalesInvoiceBuyerConfirmation, ticket: string, at: Date, allowDecided = false) {
  return (allowDecided || !row.decidedAt) && row.linkExpiresAt > at && row.verifiedAt &&
    row.verifiedAt.getTime() + VERIFIED_TTL_MS > at.getTime() && equal(reviewTicket(row), ticket);
}

export async function readBuyerInvoicePresentation(token: string, ticket: string, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return null;
  const row = await db.salesInvoiceBuyerConfirmation.findFirst({
    where: { ...activeLink, tokenHash: digest(token), linkExpiresAt: { gt: at } },
    include: { invoice: { select: {
      number: true, sourceHash: true, snapshot: true, issuedAt: true, voidedAt: true,
      loading: { select: { sourceKind: true, partnerCaseId: true } },
      partnerCustomerInvoice: { select: { number: true, snapshot: true, pdf: true, pdfSha256: true } },
    } } },
  });
  if (!row || !reviewIsAuthorized(row, ticket, at)) return null;

  const { invoice } = row;
  const historical = invoice.voidedAt ? { historicalNotice: 'این فاکتور سابقهٔ بار هنگام خروج است و بعداً ابطال شده است.' } : {};
  if (invoice.loading.sourceKind === 'PARTNER_CASE' || invoice.loading.partnerCaseId) {
    const document = invoice.partnerCustomerInvoice;
    if (!document || digest(document.pdf) !== document.pdfSha256) return null;
    const snapshot = document.snapshot as unknown as PartnerCustomerInvoiceSnapshot;
    const number = document.number.toString();
    if (snapshot?.schemaVersion !== 1 || snapshot.number !== number) return null;
    return { invoiceNumber: number, ...presentPartnerBuyerInvoice(snapshot), ...historical };
  }

  const snapshot = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  if (snapshot?.schemaVersion !== 1) return null;
  const { number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...source } = snapshot;
  if (number !== invoice.number.toString() || issuedAt !== invoice.issuedAt.toISOString() ||
      documentStatus || invoiceSourceHash(source) !== invoice.sourceHash) return null;
  return { invoiceNumber: number, ...presentOrdinaryBuyerInvoice(snapshot), ...historical };
}

export async function readBuyerInvoicePdf(token: string, ticket: string, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return null;
  const row = await db.salesInvoiceBuyerConfirmation.findFirst({
    where: { invoice: { voidedAt: null }, tokenHash: digest(token), linkExpiresAt: { gt: at } },
  });
  if (!row || !reviewIsAuthorized(row, ticket, at, true)) return null;
  const invoice = await db.salesDispatchInvoice.findFirst({
    where: { id: row.invoiceId, voidedAt: null }, select: { loadingId: true, pdf: true, pdfSha256: true, snapshot: true, sourceHash: true,
      loading: { select: { sourceKind: true, partnerCaseId: true } },
      partnerCustomerInvoice: { select: { number: true, snapshot: true, pdf: true, pdfSha256: true } } },
  });
  if (!invoice) return null;
  if (invoice.loading.sourceKind !== 'PARTNER_CASE' && !invoice.loading.partnerCaseId)
    return readSalesInvoicePresentationPdf(invoice, await readSepidarInvoiceNumbers(db, invoice.loadingId));
  const document = invoice.partnerCustomerInvoice;
  return document ? readPartnerCustomerInvoicePresentationPdf(db, document, invoice) : null;
}

export async function decideBuyerInvoice(token: string, ticket: string, discrepancy: string | null, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return false;
  return db.$transaction(async tx => {
    const row = await lockBuyerConfirmation(tx, token);
    if (!row || !canConfirmReceipt(row) || !reviewIsAuthorized(row, ticket, at)) return false;
    await tx.salesInvoiceBuyerConfirmation.update({ where: { id: row.id }, data: { decidedAt: at, discrepancy } });
    await auditSalesInvoice(tx, row.invoiceId, discrepancy ? 'BUYER_REPORTED_DISCREPANCY' : 'BUYER_CONFIRMED', {
      confirmationId: row.id, decidedAt: at.toISOString(),
    }, 'PUBLIC_BUYER');
    return true;
  });
}

export async function resendBuyerInvoiceCode(token: string, at = new Date(), db = prisma) {
  if (await dispatchDeliveryReceiptsAreActive(db, at)) return false;
  return db.$transaction(async tx => {
    const row = await lockBuyerConfirmation(tx, token);
    return row && canConfirmReceipt(row) ? queueBuyerInvoiceCode(tx, row, at) : false;
  });
}

export async function resendBuyerInvoiceCodeByInvoice(
  tx: Prisma.TransactionClient, invoiceId: string, loadingId: string, actorId: string, at = new Date(),
) {
  const row = await tx.salesInvoiceBuyerConfirmation.findFirst({
    where: { invoiceId, invoice: { loadingId, voidedAt: null } }, select: { tokenHash: true },
  });
  if (!row) return false;
  const current = await lockBuyerConfirmationByHash(tx, row.tokenHash);
  if (!current || current.invoice.voidedAt || !await queueBuyerInvoiceCode(tx, current, at)) return false;
  await auditSalesInvoice(tx, invoiceId, 'BUYER_CODE_RESEND_REQUESTED', { confirmationId: current.id }, actorId);
  return true;
}

async function queueBuyerInvoiceCode(tx: Prisma.TransactionClient, row: SalesInvoiceBuyerConfirmation, at: Date) {
  if (await dispatchDeliveryReceiptsAreActive(tx, at)) return false;
  const availableAt = buyerInvoiceResendAvailableAt(row, at);
  if (!availableAt || availableAt > at) return false;
  const activation = await smsActivation(tx);
  if (!activation) return false;
  const reset = await tx.dispatchBuyerSmsIntent.updateMany({
    where: { id: row.initialSmsIntentId, createdAt: { gt: activation }, attemptCount: { lt: MAX_SMS_ATTEMPTS },
      status: { notIn: ['SENDING', 'UNKNOWN'] }, unknownAt: null },
    data: { status: 'PENDING', availableAt: at, providerMessageId: null, sentAt: null, lastError: null },
  });
  if (!reset.count) return false;
  await tx.salesInvoiceBuyerConfirmation.update({ where: { id: row.id }, data: {
    codeGeneration: { increment: 1 }, attempts: 0, verifiedAt: null, lastRequestedAt: at,
    codeExpiresAt: new Date(Math.min(at.getTime() + DAY_MS, row.linkExpiresAt.getTime())),
  } });
  return true;
}
