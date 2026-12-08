import { parseCanonicalProductGraph } from '@sabalanerp/contract-product-graph';
import { productQuantityPolicy } from '../approvedPricing/domain';
import { isContractRowDiscountEligible } from '../contractDiscountEvidence';
import { assertContractPayableTotal } from '../contractPayableTotal';
import { OPTIMIZER_DERIVED_QUANTITY_EVIDENCE_ORIGIN } from '../optimizerDerivedQuantityEvidence';
import { readPartnerRevisionProjections } from '../partnerSales/cases/lifecycle';
import type { CommercialFinalityFact } from '../sellerCommitments/finalizedContracts';
import { amountInToman, CommitmentDecimal } from '../sellerCommitments/money';
import type { CommitmentEvidenceContext } from '../sellerCommitments/types';

type ProductUnit = 'TOMAN' | 'M2' | 'M' | 'PIECE';
const unitFor = {M2: 'squareMeter', M: 'meter', PIECE: 'count'};
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

function exactAmount(value: unknown) {
  // Legacy JSON numbers are safe only when they retain an exact integer amount.
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+(?:\.\d{1,12})?$/.test(text)) throw new Error('Unverified commercial amount');
  return new CommitmentDecimal(text);
}

function ordinaryLines(fact: CommercialFinalityFact, productId: string, unit: ProductUnit) {
  const data = object(fact.contractData);
  if (!data || !Array.isArray(data.products)) return null;
  const rows = data.products.map(object);
  const decoded = rows.map(row => ({row, id: row?.productRowId ?? row?.rowId ?? row?.id}));
  if (decoded.some(({row, id}) => !row || typeof row.productId !== 'string' || !row.productId || typeof id !== 'string' || !id) ||
    new Set(decoded.map(item => item.id)).size !== decoded.length) return null;
  const frozen = rows as Record<string, unknown>[];
  const matching = frozen.filter(row => row.productId === productId);
  if (!matching.length) return [];
  try {
    if (unit !== 'TOMAN') return decoded.flatMap(({ row, id }) => {
      if (row?.productId !== productId) return [];
      if (typeof row.productType !== 'string' || typeof id !== 'string') throw new Error('Unverified commercial unit');
      const quantity = row.quantity;
      if (row.productType === 'longitudinal' && (quantity === 0 || typeof quantity === 'string' && /^0(?:\.0+)?$/.test(quantity))) {
        if (unit !== 'M') return [];
        const certificates = Array.isArray(fact.certifiedCommercialQuantities) ? fact.certifiedCommercialQuantities : [];
        const witnessed = certificates.map(object).filter(entry => entry?.productRowId === id);
        const certificate = witnessed[0];
        if (witnessed.length !== 1 || certificate?.unit !== 'meter' ||
          certificate.evidenceOrigin !== OPTIMIZER_DERIVED_QUANTITY_EVIDENCE_ORIGIN)
          throw new Error('Unverified optimizer-derived commercial quantity');
        const sealed = exactAmount(certificate.sealedQuantity);
        if (!sealed.gt(0)) throw new Error('Unverified optimizer-derived commercial quantity');
        return [sealed.toFixed()];
      }
      // A stair set is not interchangeable with a physical piece.
      if (row.productType === 'stair' && object(row.meta)?.isLayer === true && unit === 'PIECE') return [];
      const measured = productQuantityPolicy(row.productType, id).snapshot(row, 'Commercial line');
      return measured.unit === unitFor[unit] ? [measured.quantity] : [];
    });
    if (fact.amount === null || !fact.currency) return null;
    if (frozen.some(row => row.currency !== undefined && (typeof row.currency !== 'string' ||
      !amountInToman('1', row.currency)?.eq(amountInToman('1', fact.currency!) ?? -1)))) return null;
    const gross = frozen.map(row => exactAmount(row.totalPrice));
    assertContractPayableTotal(gross.reduce((sum, value) => sum.plus(value), new CommitmentDecimal(0)).toFixed(), data, fact.amount);
    const discount = object(data.discount);
    const discountAmount = exactAmount(discount?.amount ?? '0');
    if (discount?.enabled === true && discountAmount.isZero() || discount?.enabled === false && discountAmount.gt(0)) return null;
    const basis = discountAmount.isZero() ? [] : frozen.map(row => {
      const base = row.originalTotalPrice == null ? null : exactAmount(row.originalTotalPrice);
      return isContractRowDiscountEligible(row, base, String(row.productRowId ?? row.rowId)) ? base! : new CommitmentDecimal(0);
    });
    const basisTotal = basis.reduce((sum, value) => sum.plus(value), new CommitmentDecimal(0));
    if (discountAmount.gt(0) && (!discount || typeof discount.currency !== 'string' ||
      !amountInToman('1', discount.currency)?.eq(amountInToman('1', fact.currency) ?? -1) ||
      !basisTotal.eq(exactAmount(discount.baseSubtotal)) || discountAmount.gt(basisTotal))) return null;
    let assignedDiscount = new CommitmentDecimal(0);
    const finalEligibleIndex = basis.reduce((last, value, index) => value.gt(0) ? index : last, -1);
    return frozen.flatMap((row, index) => {
      // Match the posted pricing allocation's deterministic final-row remainder policy.
      const share = basis[index]?.gt(0) ? (index === finalEligibleIndex ? discountAmount.minus(assignedDiscount) :
        discountAmount.times(basis[index]).div(basisTotal).toDecimalPlaces(12, CommitmentDecimal.ROUND_DOWN)) : new CommitmentDecimal(0);
      assignedDiscount = assignedDiscount.plus(share);
      if (row.productId !== productId) return [];
      const net = gross[index].minus(share);
      const value = amountInToman(net, fact.currency!);
      if (!value || value.isNegative()) throw new Error('Unverified product net');
      return [value.toFixed()];
    });
  } catch {
    return null;
  }
}

async function partnerLines(db: CommitmentEvidenceContext['db'], fact: CommercialFinalityFact, productId: string, unit: ProductUnit) {
  const owner = fact.partnerRevision;
  if (!owner) return null;
  const views = await readPartnerRevisionProjections(db, owner);
  if (!views?.accounting) return null;
  const revision = await db.partnerCaseRevision.findUnique({where: {caseId_revision: {caseId: owner.caseId, revision: owner.revision}},
    select: {graph: true, integrityHash: true}});
  if (revision?.integrityHash !== owner.integrityHash) return null;
  try {
    const graph = parseCanonicalProductGraph(revision.graph);
    const rowIds = new Set<string>(graph.rows.filter(row => row.catalogProductId === productId).map(row => row.productRowId));
    if (!rowIds.size) return [];
    const lines = views.accounting.products.filter(row => rowIds.has(row.productRowId));
    if (lines.length !== rowIds.size) return null;
    if (unit !== 'TOMAN') return lines.filter(row => row.unit === unitFor[unit]).map(row => row.quantity);
    const {totals} = views.accounting;
    // The pinned Sabalan wholesale envelope currently has no product discount. Retail discount
    // belongs to the partner's separate customer transaction.
    if (!exactAmount(totals.discount).isZero()) return null;
    return lines.map(row => {
      const gross = exactAmount(row.wholesaleLineTotal);
      const value = amountInToman(gross, totals.currency);
      if (!value) throw new Error('Unverified wholesale currency');
      return value.toFixed();
    });
  } catch {
    return null;
  }
}

export async function commercialProductValues(context: CommitmentEvidenceContext, facts: CommercialFinalityFact[],
  productId: string, unit: ProductUnit) {
  const values: Array<{occurredAt: Date; reference: string; value: string}> = [];
  for (const fact of facts) {
    const rows = fact.saleKind === 'ORDINARY' ? ordinaryLines(fact, productId, unit) : await partnerLines(context.db, fact, productId, unit);
    if (rows === null) return null;
    for (const value of rows) values.push({occurredAt: fact.occurredAt, reference: 'ردیف محصول در قرارداد قطعی', value});
  }
  if (!values.length && !await context.db.product.findUnique({where: {id: productId}, select: {id: true}})) return null;
  return values;
}
