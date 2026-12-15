import { normalizeStoneReturnQuantity, stoneReturnQuantityAtoms, stoneReturnQuantityScale } from './stoneReturnQuantityInput';

type LinearRow = { length: string; pieceCount: string };
type LegacyCalculation = { khatRas: string; pieceCount: string; plus: string; minus: string };
export type ProjectReturnLinearCalculation = { rows: LinearRow[]; pieceCount?: string } | LegacyCalculation;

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

export function resolveProjectReturnQuantity(draft: ProjectReturnQuantityDraft, unit: string) {
  const normalize = (value: string, fallback = '') => normalizeStoneReturnQuantity(value.trim() || fallback, true);
  if (draft.mode === 'direct') {
    const value = normalize(draft.direct, '0');
    const amount = stoneReturnQuantityAtoms(value, unit);
    if (amount === null) return null;
    if (draft.historical && amount === stoneReturnQuantityAtoms(draft.historical.value, unit)) return { value, calculation: draft.historical.calculation };
    return { value };
  }
  if (unit !== 'meter' || !draft.linear.length) return null;
  let calculated = BigInt(0);
  let count = BigInt(0);
  const rows: LinearRow[] = [];
  for (const row of draft.linear) {
    const length = normalize(row.length);
    const pieceCount = normalize(row.pieceCount);
    const lengthAtoms = stoneReturnQuantityAtoms(length, unit);
    const pieceAtoms = stoneReturnQuantityAtoms(pieceCount, 'count');
    if (!lengthAtoms || !pieceAtoms) return null;
    calculated += lengthAtoms * (pieceAtoms / quantityScale);
    count += pieceAtoms;
    rows.push({ length, pieceCount });
  }
  const value = formatQuantityAtoms(calculated);
  const pieceCount = formatQuantityAtoms(count);
  return stoneReturnQuantityAtoms(value, unit) === null || stoneReturnQuantityAtoms(pieceCount, 'count') === null
    ? null : { value, calculation: { rows, pieceCount } };
}
