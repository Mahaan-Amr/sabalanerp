import { normalizeStoneReturnQuantity, stoneReturnQuantityAtoms, stoneReturnQuantityScale } from './stoneReturnQuantityInput';
import type { ProjectReturnProduct } from './projectReturnReceiptApi';

type LinearRow = { length: string; pieceCount: string };
type LegacyCalculation = { khatRas: string; pieceCount: string; plus: string; minus: string };
export type ProjectReturnLinearCalculation = { rows: LinearRow[]; pieceCount?: string; lengthMeters?: string; weightTons?: string } | LegacyCalculation;

export type ProjectReturnQuantityDraft = {
  mode: 'direct' | 'linear'; direct: string; linear: LinearRow[];
  historical?: { value: string; calculation: LegacyCalculation };
};

export function emptyProjectReturnQuantity(): ProjectReturnQuantityDraft {
  return { mode: 'direct', direct: '', linear: [{ length: '', pieceCount: '' }] };
}

export function projectReturnQuantityDraft(direct: string, calculation?: ProjectReturnLinearCalculation | null): ProjectReturnQuantityDraft {
  const initial = { ...emptyProjectReturnQuantity(), direct };
  if (!calculation) return initial;
  if ('rows' in calculation) return { ...initial, mode: 'linear', linear: calculation.rows };
  // Preserve the saved result if a historical calculation used an adjustment.
  if (Number(calculation.plus) || Number(calculation.minus)) return { ...initial, historical: { value: direct, calculation } };
  return { ...initial, mode: 'linear', linear: [{ length: calculation.khatRas, pieceCount: calculation.pieceCount }] };
}

const quantityScale = BigInt(`1${'0'.repeat(stoneReturnQuantityScale)}`);

function formatQuantityAtoms(atoms: bigint) {
  const fraction = (atoms % quantityScale).toString().padStart(stoneReturnQuantityScale, '0').replace(/0+$/, '');
  return `${atoms / quantityScale}${fraction ? '.' + fraction : ''}`;
}

export function resolveProjectReturnWidth(value: string) {
  const width = normalizeStoneReturnQuantity(value, true);
  const atoms = stoneReturnQuantityAtoms(width, 'meter');
  return atoms !== null && atoms > BigInt(0) ? width : null;
}

export function resolveProjectReturnArea(quantity: string, unit: string, widthMeters: string | null) {
  if (unit === 'squareMeter') return quantity;
  if (unit !== 'meter' || widthMeters === null) return null;
  const length = stoneReturnQuantityAtoms(quantity, unit);
  const width = stoneReturnQuantityAtoms(widthMeters, unit);
  if (length === null || width === null) return null;
  const result = formatQuantityAtoms((length * width + quantityScale / BigInt(2)) / quantityScale);
  return stoneReturnQuantityAtoms(result, 'squareMeter') === null ? null : result;
}

export function resolveProjectReturnLines(input: LinearRow[]) {
  if (!input.length) return null;
  let calculated = BigInt(0);
  let count = BigInt(0);
  const rows: LinearRow[] = [];
  for (const row of input) {
    const length = normalizeStoneReturnQuantity(row.length, true);
    const pieceCount = normalizeStoneReturnQuantity(row.pieceCount, true);
    const lengthAtoms = stoneReturnQuantityAtoms(length, 'meter');
    const pieceAtoms = stoneReturnQuantityAtoms(pieceCount, 'count');
    if (!lengthAtoms || !pieceAtoms) return null;
    calculated += lengthAtoms * (pieceAtoms / quantityScale);
    count += pieceAtoms;
    rows.push({ length, pieceCount });
  }
  const lengthMeters = formatQuantityAtoms(calculated);
  const pieceCount = formatQuantityAtoms(count);
  if (stoneReturnQuantityAtoms(lengthMeters, 'meter') === null || stoneReturnQuantityAtoms(pieceCount, 'count') === null) return null;
  return { rows, pieceCount, lengthMeters };
}

export function resolveProjectReturnQuantity(draft: ProjectReturnQuantityDraft, unit: string, widthMeters?: string | null) {
  const direct = normalizeStoneReturnQuantity(draft.direct.trim() || '0', true);
  if (draft.mode === 'direct') {
    const amount = stoneReturnQuantityAtoms(direct, unit);
    if (amount === null) return null;
    if (draft.historical && amount === stoneReturnQuantityAtoms(draft.historical.value, unit)) return { value: direct, calculation: draft.historical.calculation };
    return { value: direct };
  }
  const lines = resolveProjectReturnLines(draft.linear);
  if (!lines) return null;
  const { rows, pieceCount, lengthMeters } = lines;
  switch (unit) {
    case 'meter': return { value: lengthMeters, calculation: { rows, pieceCount } };
    case 'count': return { value: pieceCount, calculation: lines };
    case 'ton': return stoneReturnQuantityAtoms(direct, unit)
      ? { value: direct, calculation: { ...lines, weightTons: direct } } : null;
    case 'squareMeter': {
      const area = resolveProjectReturnArea(lengthMeters, 'meter', widthMeters ?? null);
      return area && area !== '0' ? { value: area, calculation: lines } : null;
    }
    default: return null;
  }
}

export function projectReturnMeasurements(product: Pick<ProjectReturnProduct, 'unit' | 'suggestedWidthMeters'>,
  manualWidth: string, healthy: ProjectReturnQuantityDraft, damaged: ProjectReturnQuantityDraft) {
  const requiresWidth = product.unit === 'meter' ||
    (product.unit === 'squareMeter' && (healthy.mode === 'linear' || damaged.mode === 'linear'));
  const widthMeters = product.suggestedWidthMeters ?? (requiresWidth ? resolveProjectReturnWidth(manualWidth) : null);
  const resolve = (draft: ProjectReturnQuantityDraft) => resolveProjectReturnQuantity(draft, product.unit, widthMeters);
  return { requiresWidth, widthMeters, healthy: resolve(healthy), damaged: resolve(damaged) };
}
