import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { getEffectiveUserAccess } from '../effectiveAccessService';
import { createAuditedPartnerAuthorization } from '../partnerSales/authorization/audited';
import { readSalesInvoicePresentationPdf } from './render';
import { readPartnerCustomerInvoicePresentationPdf } from './partnerCustomerInvoice';
import { readSepidarInvoiceNumbers } from '../sepidarDispatchInvoices';

export async function sellerDispatchInvoiceScope(tx: Prisma.TransactionClient, actorId: string, contractId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId },
    select: { isActive: true, role: true, partnerProfile: { select: { id: true, state: true } } } });
  if (!actor?.isActive) return null;
  const contract = await tx.salesContract.findUnique({ where: { id: contractId },
    select: { responsibleSellerId: true, partnerCaseId: true, partnerKind: true } });
  if (!contract) return null;
  if (contract.partnerCaseId) {
    if (contract.partnerKind !== 'PARTNER_CUSTOMER' || actor.partnerProfile?.state !== 'ACTIVE') return null;
    const allowed = await createAuditedPartnerAuthorization(tx,
      { actorId, purpose: 'CUSTOMER_OUTPUT', channel: 'API' },
      { correlationId: randomUUID(), reason: 'دسترسی به فاکتور ارسالی مشتری همکار' },
    ).authorize('CUSTOMER_OUTPUT', { kind: 'CASE', id: contract.partnerCaseId });
    if (!allowed.ok) return null;
    const where: Prisma.SalesDispatchInvoiceWhereInput = {
      loading: { sourceKind: 'PARTNER_CASE', partnerCaseId: contract.partnerCaseId },
      partnerCustomerInvoice: { profileId: actor.partnerProfile.id }, voidedAt: null,
    };
    return { where, partner: true };
  }
  if (contract.partnerKind || actor.partnerProfile || contract.responsibleSellerId !== actorId) return null;
  const access = await getEffectiveUserAccess(tx, { userId: actorId, userRole: actor.role });
  if (!access.workspaces.some(item => item.workspace === 'sales') ||
      !access.features.some(item => item.feature === 'sales_contracts_view')) return null;
  const loadings = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT DISTINCT revision."loadingId" AS id
    FROM "logistics_allocation_revision_lines" line
    JOIN "logistics_allocation_revisions" revision ON revision."id" = line."revisionId"
    WHERE line."sourceContractId" = ${contractId}
      AND NOT EXISTS (
        SELECT 1 FROM "logistics_allocation_revisions" included
        JOIN "logistics_allocation_revision_lines" included_line ON included_line."revisionId" = included."id"
        LEFT JOIN "sales_contracts" contract ON contract."id" = included_line."sourceContractId"
        WHERE included."loadingId" = revision."loadingId"
          AND (included_line."sourceKind" <> 'SALES_CONTRACT' OR
            contract."responsibleSellerId" IS DISTINCT FROM ${actorId}
            OR contract."partnerCaseId" IS NOT NULL OR contract."partnerKind" IS NOT NULL)
      )
  `;
  const where: Prisma.SalesDispatchInvoiceWhereInput = { voidedAt: null, loading: {
    id: { in: loadings.map(item => item.id) }, sourceKind: 'SALES_CONTRACT', partnerCaseId: null,
  } };
  return { where, partner: false };
}

export async function readSellerDispatchInvoicePdf(tx: Prisma.TransactionClient,
  scope: NonNullable<Awaited<ReturnType<typeof sellerDispatchInvoiceScope>>>, invoiceId: string) {
  const invoice = await tx.salesDispatchInvoice.findFirst({ where: { ...scope.where, id: invoiceId },
    select: { number: true, loadingId: true, pdf: true, pdfSha256: true, snapshot: true, sourceHash: true,
      partnerCustomerInvoice: { select: { number: true, snapshot: true, pdf: true, pdfSha256: true } } } });
  if (!invoice) return null;
  if (!scope.partner) {
    const pdf = await readSalesInvoicePresentationPdf(invoice, await readSepidarInvoiceNumbers(tx, invoice.loadingId));
    return pdf && { number: invoice.number.toString(), pdf };
  }
  const document = invoice.partnerCustomerInvoice;
  if (!document) return null;
  const pdf = await readPartnerCustomerInvoicePresentationPdf(tx, document, invoice);
  return pdf && { number: document.number.toString(), pdf };
}
