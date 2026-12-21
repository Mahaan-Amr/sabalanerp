import { Prisma, type PrismaClient } from '@prisma/client';
import { generateProjectReturnInvoice, type ProjectReturnInvoiceData } from '../documents/projectReturn/projectReturnInvoicePdf';
import { readProjectReturnAllocationReview } from './projectReturnAllocations';
import { lockProjectReturnCase, withProjectReturnCaseTransaction } from './projectReturnDraftState';
import { stoneReturnSourceKey, StoneReturnAllocationError } from './stoneReturnAllocationRules';

type Tx = Prisma.TransactionClient;
const unavailable = () => new StoneReturnAllocationError(409, 'برای دریافت صورتحساب، آخرین تخصیص کامل مرجوعی را باز کنید.');

async function readInvoiceReview(tx: Tx, caseId: string, draftId: string) {
  const review = await readProjectReturnAllocationReview(tx, caseId);
  if (review.exchange || review.draft?.id !== draftId || review.allocationStatus !== 'ALLOCATION_COMPLETE' || !review.receipt.version.submittedAt) {
    throw unavailable();
  }
  return { review, receipt: review.receipt, pricedItems: review.items.filter(item => item.rows.length > 0) };
}

const displaySerial = (serial: bigint | null, draftId: string) => serial?.toString().padStart(6, '0') ?? `PR-${draftId}`;

export async function issueProjectReturnInvoicePdf(db: PrismaClient, caseId: string, draftId: string) {
  const input = await db.$transaction(async tx => {
    const { receipt, pricedItems, review } = await readInvoiceReview(tx, caseId, draftId);
    const existing = await tx.projectReturnInvoicePdf.findUnique({ where: { draftId } });
    if (existing) return { existing } as const;
    if (!pricedItems.length || pricedItems.some(item => item.allocationError || item.draftAmountRials === null)) {
      throw new StoneReturnAllocationError(409, review.postingBlock?.message ?? 'مبلغ پیش‌نویس کامل نیست.');
    }
    const pricing = JSON.stringify(pricedItems.map(item => item.priceLines));
    const totalRials = pricedItems.reduce((sum, item) => sum + BigInt(item.draftAmountRials!), 0n).toString();

    if (review.referencedTotalRials !== null && totalRials !== review.referencedTotalRials) {
      throw new StoneReturnAllocationError(409, 'مبلغ صورتحساب با فاکتور ثبت‌شدهٔ سپیدار تطبیق ندارد.');
    }

    const [buyer, projects, products] = await Promise.all([
      tx.crmCustomer.findUniqueOrThrow({ where: { id: receipt.customerId }, select: {
        nationalCode: true, address: true, city: true, phoneNumbers: { where: { isActive: true },
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { number: true } },
      } }),
      tx.projectAddress.findMany({ where: { customerId: receipt.customerId,
        id: { in: receipt.version.projects.map(project => project.projectId) } },
        select: { id: true, address: true, postalCode: true } }),
      tx.product.findMany({ where: { id: { in: pricedItems.map(item => item.productId) } }, select: { id: true, thicknessValue: true } }),
    ]);
    const projectsById = new Map(projects.map(project => [project.id, project]));
    const thicknessById = new Map(products.map(product => [product.id, product.thicknessValue.toFixed()]));
    const sellers = new Set<string>();
    const rows = pricedItems.flatMap(item => {
      const references = item.rows.map(source => {
        const seller = item.candidates.find(candidate => stoneReturnSourceKey(candidate) === stoneReturnSourceKey(source))?.sellerName;
        if (seller) sellers.add(seller);
        return `قرارداد ${source.contractNumber} · صورتحساب فروش مرجع ${source.originalInvoiceNumber}`;
      });
      return item.priceLines.map((line, index) => ({
        ...line, name: item.productName, code: item.productCode,
        references: line.sourceIndex !== undefined ? [references[line.sourceIndex]] : index === 0 ? [...new Set(references)] : [],
        thickness: thicknessById.get(item.productId), width: item.effectiveWidthMeters,
        rate: line.rate ?? item.agreedUnitRateRials!,
      }));
    });
    const [reserved] = await tx.$queryRaw<Array<{ serial: bigint }>>
      `SELECT nextval('project_return_invoice_serial_seq') AS serial`;
    const serial = reserved.serial;
    const data: ProjectReturnInvoiceData = {
      number: displaySerial(serial, draftId), issuedAt: new Date(), rows, sellers: [...sellers], visit: receipt.visit,
      buyer: { name: receipt.customerName, nationalCode: buyer.nationalCode, address: buyer.address, city: buyer.city,
        phone: buyer.phoneNumbers[0]?.number },
      projects: receipt.version.projects.map(project => ({ name: project.projectName, ...projectsById.get(project.projectId) })),
    };
    return { data, pricing, totalRials, serial } as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
  if (input.existing) return { number: displaySerial(input.existing.serial, draftId), bytes: input.existing.bytes };

  const bytes = await generateProjectReturnInvoice(input.data);
  const saved = await withProjectReturnCaseTransaction(db, async tx => {
    await lockProjectReturnCase(tx, caseId);
    const existing = await tx.projectReturnInvoicePdf.findUnique({ where: { draftId } });
    if (existing) return existing;
    const { pricedItems } = await readInvoiceReview(tx, caseId, draftId);
    if (pricedItems.some(item => item.draftAmountRials === null || item.allocationError)
      || JSON.stringify(pricedItems.map(item => item.priceLines)) !== input.pricing) throw unavailable();
    return tx.projectReturnInvoicePdf.upsert({
      where: { draftId }, update: {}, create: { draftId, bytes, serial: input.serial, totalRials: input.totalRials, issuedAt: input.data.issuedAt },
    });
  }, Prisma.TransactionIsolationLevel.ReadCommitted);
  if (!saved) throw unavailable();
  return { number: displaySerial(saved.serial, draftId), bytes: saved.bytes };
}
