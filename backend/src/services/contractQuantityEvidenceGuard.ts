import { usesCentimetrePolicy } from './contractMetres';
import { Prisma } from '@prisma/client';
import { parseCanonicalProductGraph, projectCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { CustomerContractOutputSchema } from '@sabalanerp/partner-sales-contracts';
import {
  canonicalOptimizerDerivedLengthWitness,
  optimizerQuantityPolicyProvenanceFromAudit,
  reconcileOptimizerDerivedLongitudinalQuantity,
  type OptimizerDerivedQuantityEvidence,
} from './optimizerDerivedQuantityEvidence';
import { ApprovedPricingEvidenceError } from './approvedPricing/evidenceError';

const record = (value: unknown): Record<string, any> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null;

/**
 * Final write-boundary guard for optimizer-derived commercial quantity.
 * It is deliberately read-only: raw commercial witnesses stay untouched and a
 * failed check aborts the surrounding create/edit/sign transaction.
 */
export const assertContractQuantityEvidenceReadyForFinalization = async (
  tx: Prisma.TransactionClient,
  contractId: string,
) => {
  const contract = await tx.salesContract.findUnique({
    where: { id: contractId },
    include: {
      items: { where: { retiredAt: null } },
      deliveries: { include: { products: true } },
      productGraphState: true,
    },
  });
  if (!contract) throw new ApprovedPricingEvidenceError('Contract was not found at quantity finalization boundary');
  if (contract.partnerKind === 'PARTNER_CUSTOMER') {
    if (!contract.partnerCaseId || !contract.partnerRevision || !contract.partnerIntegrityHash) {
      throw new ApprovedPricingEvidenceError('Partner contract binding is incomplete at quantity finalization boundary');
    }
    const partnerCase = await tx.partnerSaleCase.findUnique({
      where: { id: contract.partnerCaseId },
      select: {
        id: true,
        state: true,
        headRevision: true,
        committedRevision: true,
        integrityHash: true,
        customerContractId: true,
        head: { select: { customerProjection: true } },
      },
    });
    const customerProjection = CustomerContractOutputSchema.safeParse(partnerCase?.head.customerProjection);
    if (!partnerCase || partnerCase.state !== 'COMMITTED' ||
        partnerCase.customerContractId !== contract.id ||
        partnerCase.headRevision !== contract.partnerRevision ||
        partnerCase.committedRevision === null ||
        partnerCase.integrityHash !== contract.partnerIntegrityHash ||
        !customerProjection.success ||
        customerProjection.data.revision !== contract.partnerRevision ||
        customerProjection.data.contractNumber !== contract.contractNumber) {
      throw new ApprovedPricingEvidenceError('Partner Case evidence conflicts at quantity finalization boundary');
    }
    // Partner-customer contracts intentionally do not duplicate the ordinary
    // Sales product graph. Their immutable, committed Case projection is the
    // canonical quantity and pricing witness at this boundary.
    return [];
  }
  if (!contract.productGraphState) {
    throw new ApprovedPricingEvidenceError('Canonical product graph is missing at quantity finalization boundary');
  }
  let graph: ReturnType<typeof parseCanonicalProductGraph>;
  let projection: ReturnType<typeof projectCanonicalProductGraph>;
  try {
    graph = parseCanonicalProductGraph(contract.productGraphState.graph);
    projection = projectCanonicalProductGraph(graph, 'accounting');
  } catch (error) {
    throw new ApprovedPricingEvidenceError({
      technicalDetail: error instanceof Error ? error.message : String(error),
      userMessageFa: 'ثبت نهایی انجام نشد؛ دوباره تلاش کنید',
      remediationKind: 'EVIDENCE_RECOVERY',
    });
  }
  if (graph.revision !== contract.productGraphState.revision || graph.schemaVersion !== contract.productGraphState.schemaVersion) {
    throw new ApprovedPricingEvidenceError('Canonical product graph version conflicts at quantity finalization boundary');
  }
  const graphAudit = await tx.salesContractProductGraphAudit.findUnique({
    where: { contractId_resultRevision: { contractId, resultRevision: graph.revision } },
  });
  const provenance = graphAudit
    ? optimizerQuantityPolicyProvenanceFromAudit({
        graphSchemaVersion: graph.schemaVersion,
        roundingPolicy: graph.calculationPolicy.rounding,
        graphAuditCommandId: graphAudit.commandId,
        graphAuditCommand: graphAudit.command,
      })
    : null;
  const contractData = record(contract.contractData);
  const products = Array.isArray(contractData?.products) ? contractData.products.map(record) : [];
  const wizardDeliveries = contractData?.deliveries;
  const evidence: OptimizerDerivedQuantityEvidence[] = [];

  for (const item of contract.items) {
    if (String(item.productType ?? '').toLowerCase() !== 'longitudinal' || !item.quantity.eq(0)) continue;
    const productRowId = String(item.productRowId ?? '');
    const productSnapshot = products.find(product =>
      String(product?.rowId ?? product?.productRowId ?? '') === productRowId);
    const canonicalRow = graph.rows.find(row => row.productRowId === productRowId);
    const projectedRow = projection.products.find(row => row.productRowId === productRowId);
    if (!productRowId || !productSnapshot || !canonicalRow || !projectedRow) {
      throw new ApprovedPricingEvidenceError(`Product ${productRowId || item.id} quantity sources are incomplete at finalization boundary`);
    }
    const reconciled = reconcileOptimizerDerivedLongitudinalQuantity({
      centimetres: usesCentimetrePolicy(contractData),
      graphSchemaVersion: graph.schemaVersion,
      roundingPolicy: graph.calculationPolicy.rounding,
      producer: provenance?.producer ?? null,
      producerVersion: provenance?.producerVersion ?? null,
      graphAuditCommandId: provenance?.graphAuditCommandId ?? null,
      productRowId,
      productId: item.productId,
      productType: item.productType ?? '',
      rawContractItemQuantity: item.quantity,
      productSnapshot,
      graphRequestedLengthMeters: canonicalOptimizerDerivedLengthWitness(canonicalRow, projectedRow.lengthMeters),
      persistedDeliveries: contract.deliveries,
      wizardDeliveries,
    });
    if (reconciled) evidence.push(reconciled);
  }
  return evidence;
};
