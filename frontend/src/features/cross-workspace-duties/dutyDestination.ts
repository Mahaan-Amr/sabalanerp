import type { CrossWorkspaceDuty } from './crossWorkspaceDutyApi';

export const destinationDutyHref = (
  workspace: string,
  duty: Pick<CrossWorkspaceDuty, 'id' | 'status' | 'sourceActionCode' | 'destinationHref'>,
) => {
  const workspacePrefix = `/dashboard/${workspace}/`;
  if (
    (duty.status === 'OPEN' || (duty.status === 'COMPLETED' && duty.sourceActionCode === 'SELLER_DISPATCH_REVIEW'))
    && ['SALES_EDIT_CONTRACT_CORRECTION', 'PARTNER_PRICE_REVIEW', 'PARTNER_PRICE_RESULT', 'CONTRACT_DISPATCH_DECISION', 'SELLER_DISPATCH_REVIEW', 'PURCHASING_INQUIRY_REVIEW'].includes(duty.sourceActionCode)
    && duty.destinationHref?.startsWith(workspacePrefix)
  ) {
    return duty.destinationHref;
  }
  return `/dashboard/${workspace}/duties/${duty.id}`;
};
