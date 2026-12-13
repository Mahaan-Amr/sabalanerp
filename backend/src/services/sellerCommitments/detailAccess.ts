import { randomUUID } from 'node:crypto';
import { resolveWorkspacePermission } from '../../middleware/workspace';
import { getEffectiveUserAccess } from '../effectiveAccessService';
import { createAuditedPartnerAuthorization } from '../partnerSales/authorization/audited';
import { salesContractAccessWhere } from '../salesContractAccess';
import { sellerDispatchInvoiceScope } from '../salesDispatchInvoice/sellerAccess';
import { authorizeSalesInvoice } from '../salesDispatchInvoice/service';
import { SalesInvoiceError } from '../salesDispatchInvoice/source';
import type { CommitmentEvidence, CommitmentEvidenceContext } from './types';

export async function visibleEvidence({db, access}: CommitmentEvidenceContext, rows: CommitmentEvidence[], label: string) {
  if ('teamSellerIds' in access) throw new Error('Team goals can only publish aggregate evidence.');
  const actor = await db.user.findUniqueOrThrow({where: {id: access.userId},
    select: {id: true, role: true, departmentId: true, isActive: true, partnerProfile: {select: {id: true}}}});
  const rights = await getEffectiveUserAccess(db, {userId: actor.id, userRole: actor.role});
  const readable = (level: string) => ['view','edit','admin'].includes(level);
  const accounting = await resolveWorkspacePermission(db, actor, 'accounting');
  const workspace = (key: string) => actor.isActive && (key === 'accounting' ? readable(accounting ?? '') :
    rights.workspaces.some(item => item.workspace === key && readable(item.permission)));
  const feature = (key: string) => rights.features.some(item => item.feature === key && readable(item.permission));
  const ids = rows.flatMap(row => row.source?.contractId ?? []);
  const contracts = ids.length && !actor.partnerProfile && workspace('sales') && feature('sales_contracts_view')
    ? await db.salesContract.findMany({where: {AND: [salesContractAccessWhere(actor), {id: {in: ids}, partnerKind: null, partnerCaseId: null}]}, select: {id: true}}) : [];
  const visibleContracts = new Set(contracts.map(contract => contract.id));
  const dispatch = new Map<string,boolean>();
  async function internalDispatch(loadingId: string) {
    if (dispatch.has(loadingId)) return dispatch.get(loadingId);
    for (const area of ['accounting','logistics'] as const) {
      if (actor.partnerProfile || !workspace(area)) continue;
      try {
        await authorizeSalesInvoice(db, {actorId: actor.id, workspace: area}, loadingId);
        dispatch.set(loadingId, true);
        return true;
      } catch (error) {
        if (!(error instanceof SalesInvoiceError) || ![403,404].includes(error.status)) throw error;
      }
    }
    dispatch.set(loadingId, false);
    return false;
  }

  const evidence: Array<Omit<CommitmentEvidence, 'amountToman' | 'source'> & {amountToman: string}> = [];
  for (const [index, {source, id, note, reference, amountToman, occurredAt}] of rows.entries()) {
    const value = {amountToman: amountToman.toFixed(), occurredAt};
    const contract = source?.contractId && visibleContracts.has(source.contractId);
    let authorized = false;
    if (source?.loadingId) {
      authorized = Boolean(await internalDispatch(source.loadingId));
    } else if (source?.kind === 'contract' && !source.caseId) {
      authorized = Boolean(contract);
    } else if (source && !actor.partnerProfile && workspace('accounting')) {
      authorized = source.kind === 'treasury' || (source.kind === 'payment' && feature('accounting_payments_manage')) ||
        (source.kind === 'contract' && feature('accounting_contracts_view'));
      if (authorized && source.caseId) {
        const decision = await createAuditedPartnerAuthorization(db, {actorId: actor.id, purpose: 'ACCOUNTING', channel: 'API'},
          {correlationId: randomUUID()}).authorize('ACCOUNTING_READ', {kind: 'CASE', id: source.caseId});
        authorized = decision.ok;
      }
    }
    if (authorized) {
      evidence.push({...value, id, reference, note});
      continue;
    }
    // A seller may have the active, wholly owned ordinary invoice through Sales. Its PDF scope
    // excludes mixed loads, voided predecessors and the internal Partner invoice.
    let safeReference = source?.caseNumber ?? (contract && source?.contractNumber) ?? label;
    if (source?.kind === 'invoice' && contract && source.contractId && source.invoiceId) {
      const scope = await sellerDispatchInvoiceScope(db, actor.id, source.contractId);
      if (scope && !scope.partner && await db.salesDispatchInvoice.findFirst({where: {...scope.where, id: source.invoiceId}, select: {id: true}}))
        safeReference = reference;
    }
    evidence.push({...value, id: 'row-' + (index + 1), reference: safeReference || label, note: source?.summary});
  }
  return evidence;
}
