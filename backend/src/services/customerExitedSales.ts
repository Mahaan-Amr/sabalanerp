import type { Prisma } from '@prisma/client';
import type { projectCustomerAccountPrisma } from './accountingCustomerTreasuryPrisma';

type Account = Awaited<ReturnType<typeof projectCustomerAccountPrisma>>;
type Row = { id: string; label: string; contractId: string | null; at: Date; amountRials: string; voucherId: string | null };

// Only ledger sales with a verified exit qualify. A dispatch draft, reservation or
// non-exit transfer of control is not proof of dispatch.
export async function customerExitedSales(tx: Prisma.TransactionClient, account: Account | null, asOf: Date) {
  const rows: Row[] = [];
  if (!account) return rows;
  const originals = new Map<string,string>();
  for (const item of account.activityItems) {
    if (!item.invoiceId || item.kind !== 'RECEIVABLE' || item.controlEvidence.type !== 'GUARD_EXIT'
        || originals.has(item.invoiceId)) continue;
    originals.set(item.invoiceId, item.invoiceNumber);
    rows.push({ id:item.id, label:'فروش خروجی · ' + item.invoiceNumber, contractId:item.contractId,
      at:item.occurredAt, amountRials:String(item.originalRials), voucherId:item.ledgerVoucherId });
  }
  if (!originals.size) return rows;
  for (const item of account.activityItems) {
    if (!item.correctionInvoiceId || !originals.has(item.correctionInvoiceId)) continue;
    rows.push({ id:item.id, label:'اصلاح فروش · ' + originals.get(item.correctionInvoiceId), contractId:item.contractId,
      at:item.occurredAt, amountRials:String(item.kind === 'CREDIT' ? -item.originalRials : item.originalRials), voucherId:item.ledgerVoucherId });
  }
  // The negotiated customer credit can differ from the credit note gross, or be zero.
  const returns = await tx.accountingCommercialCustomerInvoice.findMany({
    where: { profileId:account.profile.id, status:'CREDIT_NOTE', referenceInvoiceId:{in:[...originals.keys()]},
      createdAt:{lte:asOf}, issuedAt:{lte:asOf} },
    select:{id:true,number:true,referenceInvoiceId:true,contractId:true,issuedAt:true,grossRials:true,ledgerVoucherId:true},
  });
  const reversals = new Set(account.activityItems.filter(item => item.sourceKind === 'PROJECT_RETURN_REVERSAL').map(item => item.id));
  const reversed = new Set(account.creditAllocations.filter(link => !link.reversedAt && link.lines.some(line => reversals.has(line.openItemId))).map(link => link.creditItemId));
  const voidNotes = new Set(account.activityItems.filter(item => reversed.has(item.id)).map(item => item.invoiceId));
  for (const note of returns) {
    if (voidNotes.has(note.id)) continue;
    rows.push({ id:note.id, label:'برگشت از فروش · ' + note.number + ' · فاکتور ' + originals.get(note.referenceInvoiceId!),
      contractId:note.contractId, at:note.issuedAt, amountRials:String(-BigInt(note.grossRials.toFixed(0))), voucherId:note.ledgerVoucherId });
  }
  return rows.sort((a,b) => b.at.getTime() - a.at.getTime());
}
