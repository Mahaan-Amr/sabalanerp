import { longitudinalMetres, parseCanonicalDecimal } from "@sabalanerp/contract-product-graph";

const quantityScale = 30;
const scale = BigInt("1".padEnd(quantityScale + 1, "0"));
const zero = BigInt(0);

function quantityAtoms(value: string, integerLimit = 15) {
  const [integer, fraction = ""] = parseCanonicalDecimal(value.trim() || "0").split(".");
  if (integer.startsWith("-") || integer.length > integerLimit || fraction.length > quantityScale) {
    throw new RangeError("Invalid loading quantity.");
  }
  return BigInt(integer) * scale + BigInt(fraction.padEnd(quantityScale, "0"));
}

export function normalizeLoadingMetres(value: string) {
  return longitudinalMetres(value);
}

export function loadingQuantity(line: {
  khatRas: string; pieceCount: string; plus: string; minus: string;
  mode: "linear" | "direct";
  quantity: string;
}, widthMeters?: string): string | null {
  try {
    let atoms: bigint;
    if (line.mode === "linear") {
      const length = quantityAtoms(line.khatRas);
      const count = quantityAtoms(line.pieceCount);
      const linear = length * count + (quantityAtoms(line.plus) - quantityAtoms(line.minus)) * scale;
      if (widthMeters) {
        if (linear === zero && length === zero && count === zero) return "0";
        const width = quantityAtoms(widthMeters);
        if (width <= zero || length <= zero || count <= zero || count % scale !== zero) return null;
        const area = linear * width;
        if (area % (scale * scale) !== zero) return null;
        atoms = area / (scale * scale);
      } else {
        if (linear % scale !== zero) return null;
        atoms = linear / scale;
      }
    } else {
      atoms = quantityAtoms(line.quantity);
    }
    return formatQuantity(atoms);
  } catch {
    return null;
  }
}

function formatQuantity(atoms: bigint) {
  if (atoms <= zero) return "0";
  const fraction = String(atoms % scale).padStart(quantityScale, "0").replace(/0+$/, "");
  return fraction ? `${atoms / scale}.${fraction}` : String(atoms / scale);
}

export function sumLoadingQuantities(amounts: string[]) {
  return formatQuantity(amounts.reduce((sum, value) => sum + quantityAtoms(value, 35), zero));
}

export function exceedsLoadingQuantity(amounts: string[], remaining: string) {
  try {
    return amounts.reduce((sum, value) => sum + quantityAtoms(value, 35), zero) > quantityAtoms(remaining, 35);
  } catch {
    return true;
  }
}

export function remainingAfterRelatedDrafts(available: string, shares: string[]) {
  return formatQuantity(shares.reduce((balance, value) => balance - quantityAtoms(value, 35), quantityAtoms(available, 35)));
}
