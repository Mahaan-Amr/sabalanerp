import type { BatchEvidenceProvider, CommitmentEvidenceProvider } from './types';
import { finalizedContracts, finalizedContractsBySeller } from './finalizedContracts';
import { cashReceipts } from './cashReceipts';

import { chequesReceived } from './chequesReceived';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider; batch?: BatchEvidenceProvider}> = {
  CHEQUES_RECEIVED: {label: 'مبلغ چک دریافتی', evidence: chequesReceived},
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts, batch: finalizedContractsBySeller},
  CASH_RECEIPTS: {label: 'وصول نقدی', evidence: cashReceipts},
};
