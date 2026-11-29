import { Prisma, type PrismaClient } from '@prisma/client';
import { generateProjectReturnInvoice, type ProjectReturnInvoiceData } from '../documents/projectReturn/projectReturnInvoicePdf';
import { ExactQuantityDecimal } from './exactQuantity';
import { readProjectReturnAllocationReview } from './projectReturnAllocations';
import { lockProjectReturnCase, withProjectReturnCaseTransaction } from './projectReturnDraftState';
import { stoneReturnEvidenceRecord } from './projectReturnDispatch';
import { StoneReturnAllocationError } from './stoneReturnAllocationRules';

type Tx = Prisma.TransactionClient;
const unavailable = () => new StoneReturnAllocationError(409, 'برای دریافت صورتحساب، آخرین تخصیص کامل مرجوعی را باز کنید.');

async function readInvoiceReview(tx: Tx, caseId: string, draftId: string) {
  const review = await readProjectReturnAllocationReview(tx, caseId);
  if (review.draft?.id !== draftId || review.allocationStatus !== 'ALLOCATION_COMPLETE' || !review.receipt.version.submittedAt) {
    throw unavailable();
  }
  const pricedItems = review.items.filter(item => item.rows.length > 0);
  if (!pricedItems.length || pricedItems.some(item => item.allocationError || item.draftAmountRials === null)) {
    throw new StoneReturnAllocationError(409, 'برای صدور صورتحساب، نرخ و مشخصات لازم برای محاسبهٔ مبلغ همهٔ اقلام را در تخصیص کامل ذخیره کنید.');
  }
  return { receipt: review.receipt, pricedItems };
}

export async function issueProjectReturnInvoicePdf(db: PrismaClient, caseId: string, draftId: string) {
  const number = `PR-${draftId}`;
  const input = await db.$transaction(async tx => {
    const { receipt, pricedItems } = await readInvoiceReview(tx, caseId, draftId);
    const existing = await tx.projectReturnInvoicePdf.findUnique({ where: { draftId } });
    if (existing) return { existing } as const;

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
    const rows = pricedItems.map(item => {
      const isLinear = item.unit === 'meter';
      const calculation = stoneReturnEvidenceRecord(item.healthyCalculation);
      const references = item.rows.map(source => {
        const seller = item.candidates.find(candidate => candidate.contractId === source.contractId
          && candidate.productRowId === source.productRowId)?.sellerName;
        if (seller) sellers.add(seller);
        return `قرارداد ${source.contractNumber} · صورتحساب فروش مرجع ${source.originalInvoiceNumber}`;
      });
      return {
        name: `${item.productName} · ${item.productCode}`, references: [...new Set(references)],
        thickness: thicknessById.get(item.productId), width: item.effectiveWidthMeters,
        length: isLinear ? item.healthyQuantity : null,
        count: typeof calculation.pieceCount === 'string' ? calculation.pieceCount : item.unit === 'count' ? item.healthyQuantity : null,
        quantity: isLinear ? new ExactQuantityDecimal(item.allocatedQuantity).mul(item.effectiveWidthMeters!).toFixed() : item.allocatedQuantity,
        unit: isLinear ? 'squareMeter' : item.unit, rate: item.agreedUnitRateRials!, amount: item.draftAmountRials!,
      };
    });
    const data: ProjectReturnInvoiceData = {
      number, issuedAt: new Date(), rows, sellers: [...sellers], visit: receipt.visit,
      buyer: { name: receipt.customerName, nationalCode: buyer.nationalCode, address: buyer.address, city: buyer.city,
        phone: buyer.phoneNumbers[0]?.number },
      projects: receipt.version.projects.map(project => ({ name: project.projectName, ...projectsById.get(project.projectId) })),
    };
    return { data } as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 });
  if (input.existing) return { number, bytes: input.existing.bytes };

  const bytes = await generateProjectReturnInvoice(input.data);
  const saved = await withProjectReturnCaseTransaction(db, async tx => {
    await lockProjectReturnCase(tx, caseId);
    await readInvoiceReview(tx, caseId, draftId);
    return tx.projectReturnInvoicePdf.upsert({
      where: { draftId }, update: {}, create: { draftId, bytes, issuedAt: input.data.issuedAt },
    });
  }, Prisma.TransactionIsolationLevel.ReadCommitted);
  if (!saved) throw unavailable();
  return { number, bytes: saved.bytes };
}
