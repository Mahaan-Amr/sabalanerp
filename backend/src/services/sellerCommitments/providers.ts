import type { CommitmentEvidenceProvider } from './types';
import { finalizedContracts } from './finalizedContracts';
import { cashReceipts } from './cashReceipts';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider}> = {
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts},
  CASH_RECEIPTS: {label: 'وصول نقدی', evidence: cashReceipts},
};
