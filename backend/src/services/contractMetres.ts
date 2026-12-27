import { LONGITUDINAL_METRE_POLICY, longitudinalMetres } from '@sabalanerp/contract-product-graph';

type RecordData = Record<string, unknown>;
const record = (value: unknown): value is RecordData => !!value && typeof value === 'object' && !Array.isArray(value);

export const usesCentimetrePolicy = (data: unknown) =>
  record(data) && data.longitudinalMetrePolicy === LONGITUDINAL_METRE_POLICY;

export function metreRowIds(data: unknown) {
  const ids = new Set<string>();
  if (record(data) && Array.isArray(data.products)) {
    for (const product of data.products) {
      if (record(product) && product.productType === 'longitudinal' && typeof product.rowId === 'string') ids.add(product.rowId);
    }
  }
  return ids;
}

// A complete wizard save creates a new commercial revision even when its
// predecessor was signed. Partial writes cannot upgrade untouched deliveries.
export function sealEditedContractMetres(snapshot: RecordData, previous: {
  partnerKind: unknown; contractData: unknown;
}, submission: { contractData?: unknown; _relations?: { deliveries?: unknown } }) {
  const replacingSchedule = record(submission.contractData) && Array.isArray(submission._relations?.deliveries);
  return sealContractMetres(snapshot, !previous.partnerKind &&
    (replacingSchedule || usesCentimetrePolicy(previous.contractData)));
}

// Only the server selects the revision policy. Never upgrade a signed snapshot on replay.
export function sealContractMetres(data: RecordData, enabled: boolean) {
  const { longitudinalMetrePolicy: _clientPolicy, ...snapshot } = data;
  if (!enabled) return snapshot;
  const ids = metreRowIds(snapshot);
  if (!ids.size) return snapshot;
  if (Array.isArray(snapshot.deliveries)) {
    snapshot.deliveries = snapshot.deliveries.map(delivery => {
      if (!record(delivery) || !Array.isArray(delivery.products)) return delivery;
      return { ...delivery, products: delivery.products.map(item => {
        if (!record(item) || item.rowType === 'service' || !ids.has(String(item.productRowId))) return item;
        const quantity = Number(longitudinalMetres(String(item.quantity)));
        if (quantity <= 0) throw new Error('مقدار تحویل متری پس از گرد کردن باید مثبت باشد.');
        if (item.amount !== undefined && Number(longitudinalMetres(String(item.amount))) !== quantity) {
          throw new Error('مقدار و متراژ ردیف تحویل با هم سازگار نیستند.');
        }
        return { ...item, quantity, ...(item.amount !== undefined ? { amount: quantity } : {}) };
      }) };
    });
  }
  return { ...snapshot, longitudinalMetrePolicy: LONGITUDINAL_METRE_POLICY };
}

// Keep invoice item quantities in pieces. The separate metre witness is frozen
// with the invoice and checked against the approved graph before dispatch.
export function accountingMetreWitnesses(data: unknown): Record<string, string> | undefined {
  if (!usesCentimetrePolicy(data) || !record(data) || !Array.isArray(data.products)) return undefined;
  const rows: Array<[string, string]> = [];
  for (const product of data.products) {
    if (!record(product) || product.productType !== 'longitudinal') continue;
    const plan = product.smartCutPlan;
    const original = product.originalLength;
    const useOriginal = product.lengthUnit === 'cm' && typeof original === 'number' && original * 100 === product.length;
    const metres = product.smartCutDerivedQuantity === true && record(plan) && Number(product.quantity) === 0
      ? longitudinalMetres(String(plan.totalRequestedLengthM))
      : longitudinalMetres(String(useOriginal ? original : product.length), String(product.quantity),
          product.lengthUnit === 'cm' && !useOriginal ? 'cm' : 'm');
    if (!product.rowId || Number(metres) <= 0) throw new Error('متراژ ردیف قرارداد پس از گرد کردن باید مثبت باشد.');
    rows.push([String(product.rowId), metres]);
  }
  return Object.fromEntries(rows);
}
