import type { BatchEvidenceProvider, CommitmentEvidenceProvider } from './types';
import { finalizedContracts, finalizedContractsBySeller } from './finalizedContracts';
import { issuedInvoices } from './issuedInvoices';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider; batch?: BatchEvidenceProvider}> = {
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts, batch: finalizedContractsBySeller},
  ISSUED_INVOICES: {label: 'مبلغ فاکتورهای صادرشده', evidence: issuedInvoices},
};
