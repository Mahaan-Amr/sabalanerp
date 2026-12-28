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
  finishedAreas?: Record<string, { planned: string; remaining: string; conflict: boolean }>;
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

export function partnerAreaCalculation(input: PartnerAreaCalculation): PartnerAreaCalculation {
  return {
    khatRas: parseCanonicalDecimal(input.khatRas.trim() || "0"),
    pieceCount: parseCanonicalDecimal(input.pieceCount.trim() || "0"),
    plus: parseCanonicalDecimal(input.plus.trim() || "0"),
    minus: parseCanonicalDecimal(input.minus.trim() || "0"),
  };
}

export { loadingQuantity as partnerWizardQuantity, exceedsLoadingQuantity as exceedsPartnerLoadingQuantity } from "./loadingQuantity";

// Preserve the exact area presented by Logistics, including the last share of a split.
export function loadingQuantityLabel(value: string) {
  return value.replace(/[0-9.]/g, digit => digit === "." ? "٫" : "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}
