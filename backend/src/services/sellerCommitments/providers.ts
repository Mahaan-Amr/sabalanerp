import type { BatchEvidenceProvider, CommitmentEvidenceProvider } from './types';
import { finalizedContracts, finalizedContractsBySeller } from './finalizedContracts';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider; batch?: BatchEvidenceProvider}> = {
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts, batch: finalizedContractsBySeller},
};
