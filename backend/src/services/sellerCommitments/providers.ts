import type { CommitmentEvidenceProvider } from './types';
import { finalizedContracts } from './finalizedContracts';

export const commitmentProviders: Record<string, {label: string; evidence: CommitmentEvidenceProvider}> = {
  FINALIZED_CONTRACT: {label: 'مبلغ قراردادهای قطعی', evidence: finalizedContracts},
};
