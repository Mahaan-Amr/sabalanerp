import type { BatchEvidenceProvider, CommitmentEvidenceProvider } from './types';
import { finalizedContracts, finalizedContractsBySeller } from './finalizedContracts';
import { cashReceipts, chequesReceived } from './customerReceipts';
import { issuedInvoices } from './issuedInvoices';
import { outboundCargo } from './outboundCargo';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider; batch?: BatchEvidenceProvider}> = {
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts, batch: finalizedContractsBySeller},
  CASH_RECEIPTS: {label: 'وصول نقدی', evidence: cashReceipts},
  CHEQUES_RECEIVED: {label: 'مبلغ چک دریافتی', evidence: chequesReceived},
  ISSUED_INVOICES: {label: 'مبلغ فاکتورهای صادرشده', evidence: issuedInvoices},
  OUTBOUND_CARGO: {label: 'ارزش بار خروجی', evidence: outboundCargo},
};
