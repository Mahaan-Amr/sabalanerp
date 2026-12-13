import { parseCanonicalDecimal } from "@sabalanerp/contract-product-graph";

export type PartnerLoadingRevision = { caseId: string; revision: number; integrityHash: string };
export type LoadingMeasurementCorrection = { productRowId: string; quantity: string; unit: "meter"; reason: string };
export type PartnerAreaCalculation = { khatRas: string; pieceCount: string; plus: string; minus: string };

export type PartnerLoadingRead = {
  partnerName?: string | null;
  loadingId: string;
  loadingNumber: string;
  contractNumber: string;
  status: string;
  measurementCorrections?: LoadingMeasurementCorrection[];
  measurementCorrectableRows?: string[];
  personalTurnId: string | null;
  notes: string | null;
  selectedRowIds: string[] | null;
  remainingRows: { productRowId: string; quantity: string }[];
  areaWidthsMeters?: Record<string, string>;
  detail: {
    loadingDate: string;
    finalizedAt: string | null;
    drivers: { firstName: string | null; vehiclePlate: string | null; vehicleType: string | null; phone: string | null;
      allocation?: { id: string; revisionNumber: number; exitedAt: string | null; waybillNumbers: string[];
        lines: { productRowId: string; quantity: string; unit: string }[] };
    }[];
    lines: { id: string; name: string; unit: string; quantity: string }[];
  } | null;
  source: {
    sourceKind: "PARTNER_CASE";
    owner: PartnerLoadingRevision;
    deliveryId: string;
    plannedDate: string;
    recipient: { customerId: string; displayName: string; destination: string };
    rows: { productRowId: string; description: string; unit: string; plannedQuantity: string }[];
  };
  allocations: {
    queueTurnId: string;
    reservationActive: boolean;
    lines: { productRowId: string; quantity: string; areaCalculation?: PartnerAreaCalculation }[];
  }[];
};

export function partnerLoadingProject(loading: PartnerLoadingRead) {
  const { source, contractNumber, remainingRows } = loading;
  return {
    id: `partner:${source.owner.caseId}:${source.deliveryId}`,
    customerId: source.recipient.customerId,
    sourceKind: source.sourceKind,
    owner: source.owner,
    deliveryId: source.deliveryId,
    contractNumber,
    projectName: source.recipient.destination,
    date: source.plannedDate,
    remainingCount: remainingRows?.length ?? source.rows.length,
  };
}

const quantityScale = 30;
const scale = BigInt("1".padEnd(quantityScale + 1, "0"));
const zero = BigInt(0);

function quantityAtoms(value: string) {
  const [integer, fraction = ""] = parseCanonicalDecimal(value.trim() || "0").split(".");
  if (integer.startsWith("-") || integer.length > 15 || fraction.length > quantityScale) {
    throw new RangeError("Invalid loading quantity.");
  }
  return BigInt(integer) * scale + BigInt(fraction.padEnd(quantityScale, "0"));
}

export function partnerAreaCalculation(input: PartnerAreaCalculation): PartnerAreaCalculation {
  return {
    khatRas: parseCanonicalDecimal(input.khatRas.trim() || "0"),
    pieceCount: parseCanonicalDecimal(input.pieceCount.trim() || "0"),
    plus: parseCanonicalDecimal(input.plus.trim() || "0"),
    minus: parseCanonicalDecimal(input.minus.trim() || "0"),
  };
}

export function partnerWizardQuantity(line: PartnerAreaCalculation & {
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
    if (atoms <= zero) return "0";
    const fraction = String(atoms % scale).padStart(quantityScale, "0").replace(/0+$/, "");
    return fraction ? `${atoms / scale}.${fraction}` : String(atoms / scale);
  } catch {
    return null;
  }
}

export function exceedsPartnerLoadingQuantity(amounts: string[], remaining: string) {
  try {
    return amounts.reduce((sum, value) => sum + quantityAtoms(value), zero) > quantityAtoms(remaining);
  } catch {
    return true;
  }
}
