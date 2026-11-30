import { parseCanonicalDecimal } from "@sabalanerp/contract-product-graph";

export type PartnerLoadingRevision = { caseId: string; revision: number; integrityHash: string };
export type LoadingMeasurementCorrection = { productRowId: string; quantity: string; unit: "meter"; reason: string };

export type PartnerLoadingRead = {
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
  detail: {
    loadingDate: string;
    finalizedAt: string | null;
    drivers: { firstName: string | null; vehiclePlate: string | null; vehicleType: string | null; phone: string | null }[];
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
    lines: { productRowId: string; quantity: string }[];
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

export function partnerWizardQuantity(line: {
  mode: "linear" | "direct";
  quantity: string;
  khatRas: string;
  pieceCount: string;
  plus: string;
  minus: string;
}): string | null {
  try {
    let atoms: bigint;
    if (line.mode === "linear") {
      const product = quantityAtoms(line.khatRas) * quantityAtoms(line.pieceCount);
      if (product % scale !== zero) return null;
      atoms = product / scale + quantityAtoms(line.plus) - quantityAtoms(line.minus);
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
