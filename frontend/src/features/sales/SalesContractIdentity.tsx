import { ErpBadge, type ErpTone } from '@/components/erp';
import { sanitizeUiText } from '@/lib/textSanitizer';
import { contractLifecycleLabel, type ContractLifecyclePresentation } from './contractLifecyclePresentation';

const statusTone: Record<string, ErpTone> = {
  DRAFT: 'warning',
  PENDING_APPROVAL: 'warning',
  APPROVED: 'info',
  SIGNED: 'success',
  PRINTED: 'purple',
  CANCELLED: 'danger',
  EXPIRED: 'warning',
};

export function SalesContractNumber({ number }: { number: string }) {
  return <>قرارداد <bdi>{sanitizeUiText(number, '—')}</bdi></>;
}

export function SalesContractStatus({ contract }: { contract: ContractLifecyclePresentation }) {
  return <ErpBadge tone={statusTone[contract.status] ?? 'neutral'}>
    <span className="whitespace-nowrap">{contractLifecycleLabel(contract)}</span>
  </ErpBadge>;
}
