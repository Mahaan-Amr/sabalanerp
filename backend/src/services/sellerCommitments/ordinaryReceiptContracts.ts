import { commitmentContractScope } from './contractScope';
import type { CommitmentEvidenceContext } from './types';

export async function ordinaryReceiptContracts(context: CommitmentEvidenceContext) {
  const {db, sellerId} = context;
  const contracts = await db.salesContract.findMany({where: {AND: [await commitmentContractScope(context),
    {partnerKind: null, partnerCaseId: null, OR: [{realizedSellerId: sellerId}, {realizedSellerId: null,
      reportingEvents: {some: {eventType: 'REALIZED', sellerId}}}]}]}, select: {id: true, contractNumber: true, realizedSellerId: true,
      reportingEvents: {where: {eventType: 'REALIZED', sellerId}, select: {sourceKey: true}}}});
  return new Map(contracts.filter(contract => contract.realizedSellerId === sellerId ||
    contract.reportingEvents.some(event => event.sourceKey === 'realized:' + contract.id)).map(contract => [contract.id, contract.contractNumber]));
}
