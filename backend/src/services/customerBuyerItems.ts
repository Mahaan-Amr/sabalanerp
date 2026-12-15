import { Prisma } from '@prisma/client';
import { CustomerContractOutputSchema } from '@sabalanerp/partner-sales-contracts';
import { authorizePartnerSalesCaseRead } from './partnerSales/cases/contractDetail';
import { readCurrentPartnerCaseViews } from './partnerSales/cases/lifecycle';
import { partnerCustomerPrintDetails } from '../utils/partnerProductPrint';
import { salesContractAccessWhere } from './salesContractAccess';
import { commercialDeadlinePassed } from './ordinaryContractLifecycle';

const select = {
  id: true, contractNumber: true, createdAt: true, status: true, isInactive: true,
  commercialFlowVersion: true, commercialExpiresAt: true, firstFinancialRecordAt: true, dispatchExpiryExempt: true,
  partnerKind: true, partnerCaseId: true, partnerRevision: true, partnerIntegrityHash: true,
  contractData: true, currency: true,
  productGraphState: { select: { graph: true } },
  items: { where: { retiredAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: {
    id: true, productRowId: true, productId: true, productType: true, quantity: true,
    unitPrice: true, totalPrice: true, originalTotalPrice: true, isMandatory: true, mandatoryPercentage: true,
    product: { select: { namePersian: true } },
  } },
} satisfies Prisma.SalesContractSelect;

type Contract = Prisma.SalesContractGetPayload<{ select: typeof select }>;
type Db = Prisma.TransactionClient;
type Actor = { id: string; role: string; departmentId?: string | null };
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const records = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const str = (...values: unknown[]) => values.find((value): value is string =>
  typeof value === 'string' && value.trim().length > 0);
const Decimal = Prisma.Decimal.clone({ precision: 90 });
const amount = (value: unknown) => {
  if (typeof value !== 'string' && typeof value !== 'number' && !Prisma.Decimal.isDecimal(value)) return null;
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(value))) return null;
  const decimal = new Decimal(String(value));
  return decimal.isFinite() && decimal.gte(0) ? decimal : null;
};
const firstAmount = (...values: unknown[]) => values.map(amount).find(value => value !== null) ?? null;
const asString = (value: ReturnType<typeof amount>) => value?.toFixed() ?? null;
const positiveMeasure = (...values: unknown[]) =>
  asString(values.map(amount).find(value => value?.gt(0)) ?? null);
const toToman = (value: unknown, currency: string) => {
  const decimal = amount(value);
  switch (currency.trim().toLowerCase()) {
    case 'irr': case 'rial': case 'rials': case 'ریال': return decimal?.div(10) ?? null;
    case 'irt': case 'toman': case 'تومان': return decimal;
    default: return null;
  }
};
const hasUnit = (unit: unknown, options: string[]) =>
  typeof unit === 'string' && options.includes(unit.toLowerCase().replace(/[\s‌]/g, ''));
const squareMeterUnit = (unit: unknown) => hasUnit(unit, ['squaremeter', 'm²', 'm2', 'مترمربع']);
const materialPricedByArea = (type: string | undefined, unit: unknown) =>
  type === 'longitudinal' || type === 'stair' || type === 'slab' || squareMeterUnit(unit);
const inMeters = (value: unknown, unit: unknown) => {
  const length = amount(value);
  if (hasUnit(unit, ['m', 'meter', 'متر'])) return length;
  if (hasUnit(unit, ['cm', 'centimeter', 'سانتیمتر'])) return length?.div(100) ?? null;
  if (hasUnit(unit, ['mm', 'millimeter', 'میلیمتر'])) return length?.div(1000) ?? null;
  return null;
};

function measurements(input: { type?: string; unit?: unknown; quantity?: unknown; count?: unknown;
  area?: unknown; length?: unknown; lengthUnit?: unknown }) {
  const quantity = amount(input.quantity);
  const count = amount(input.count) ?? (hasUnit(input.unit, ['count', 'piece', 'عدد', 'قطعه']) ? quantity : null);
  const area = amount(input.area) ?? (squareMeterUnit(input.unit) ? quantity : null);
  const length = inMeters(input.length, input.lengthUnit);
  const linear = hasUnit(input.unit, ['meter', 'linearmeter', 'm', 'متر', 'مترطول']) ? quantity : null;
  const linearMeters = linear ?? (input.type === 'longitudinal' ? length?.mul(count?.gt(0) ? count : 1) ?? null : null);
  return { squareMeters: asString(area), linearMeters: asString(linearMeters), pieceCount: asString(count?.gt(0) ? count : null) };
}

const snapshotProjectName = (data: RecordValue) => {
  const project = object(data.project);
  return str(project.projectName, project.title, project.name)?.trim();
};

const snapshotProjectId = (data: RecordValue) => {
  const topLevelId = str(data.projectId);
  const nestedId = str(object(data.project).id);
  return topLevelId && nestedId && topLevelId !== nestedId ? undefined : topLevelId ?? nestedId;
};

function contractInfo(contract: Contract, projectName: string | null, date?: string, partnerCommercialStatus?: string) {
  const data = object(contract.contractData);
  return {
    id: contract.id, number: contract.contractNumber, projectName,
    date: date ?? str(data.contractDate, data.date, object(data.contract).date) ?? contract.createdAt.toISOString(),
    status: contract.status !== 'CANCELLED' && commercialDeadlinePassed(contract) ? 'EXPIRED' : contract.status,
    commercialFlowVersion: contract.commercialFlowVersion, isInactive: contract.isInactive,
    partnerCommercialStatus,
  };
}

function ordinaryItems(contract: Contract, projectName: string | null) {
  const products = records(object(contract.contractData).products);
  const snapshots = new Map(products.map(row => [str(row.rowId, row.productRowId, row.id), row]));
  const graph = new Map(records(object(contract.productGraphState?.graph).rows)
    .map(row => [str(row.productRowId), row]));
  // Legacy snapshots can be matched by catalog product only when both sides are unique.
  const uniqueSnapshot = (productId: string) => {
    const matches = products.filter(row => row.productId === productId || row.id === productId);
    return matches.length === 1 && contract.items.filter(item => item.productId === productId).length === 1 ? matches[0] : undefined;
  };
  return contract.items.map(item => {
    const matchedRow = item.productRowId ? snapshots.get(item.productRowId) : undefined;
    const row = matchedRow ?? uniqueSnapshot(item.productId) ?? {};
    const graphRow = graph.get(item.productRowId ?? '') ?? {};
    const commercial = object(graphRow.commercial);
    const calculation = object(commercial.calculationSnapshot);
    const legacyCurrency = str(row.currency) ?? contract.currency;
    const base = amount(commercial.baseAmountToman) ?? toToman(firstAmount(row.originalTotalPrice, item.originalTotalPrice), legacyCurrency);
    const charge = firstAmount(calculation.mandatoryAmountToman, object(calculation.mandatoryPricingLine).amountToman);
    const enabled = item.isMandatory || row.isMandatory === true || calculation.mandatoryEnabled === true || Boolean(charge?.gt(0));
    const percentage = enabled ? firstAmount(calculation.mandatoryPercentage, row.mandatoryPercentage, item.mandatoryPercentage) : null;
    const markup = enabled ? charge ?? toToman(row.mandatoryAmount, legacyCurrency)
      ?? (base && percentage ? base.mul(percentage).div(100) : null) : null;
    const after = base && markup ? base.plus(markup) : null;
    const type = str(graphRow.productType, row.productType, item.productType);
    const unit = row.unit;
    const snapshotRowId = str(row.rowId, row.productRowId, row.id === item.productId ? undefined : row.id);
    const widthRow = matchedRow || !item.productRowId || !snapshotRowId ? row : {};
    const cutPlan = object(widthRow.smartCutPlan);
    // The Sales editor interprets a unitless saved stone width in centimeters.
    const fallbackWidthUnit = type === 'longitudinal' || type === 'stair' || type === 'slab' ? 'cm' : undefined;
    // Sales restores older optimizer requests from the plan when it has a width.
    const usesRequestedCut = type === 'longitudinal' && widthRow.smartCutDerivedQuantity === true
      && cutPlan.derivedQuantity === true && amount(cutPlan.totalRequestedLengthM)?.gt(0);
    const baseRate = materialPricedByArea(type, calculation.unit ?? row.preparedUnit ?? unit)
      ? amount(commercial.baseRateToman) ?? toToman(firstAmount(row.pricePerSquareMeter, row.unitPrice), legacyCurrency)
        ?? toToman(item.unitPrice, contract.currency)
      : null;
    return {
      id: item.id, productKey: item.productId,
      name: str(graphRow.contractualTitle, row.name, row.stoneName, item.product.namePersian) ?? 'محصول بدون نام',
      contract: contractInfo(contract, projectName),
      requestedWidthMeters: positiveMeasure(commercial.requestedWidthMeters,
        usesRequestedCut ? inMeters(cutPlan.requestedWidthCm, 'cm') : null, widthRow.widthMeters,
        inMeters(widthRow.width, str(widthRow.widthUnit) ?? fallbackWidthUnit)),
      ...measurements({ type, unit, quantity: item.quantity,
        count: firstAmount(commercial.requestedQuantity, row.pieceCount, row.unit == null ? row.quantity : null),
        area: firstAmount(commercial.requestedAreaSquareMeters, row.squareMeters, row.areaSquareMeters),
        length: firstAmount(commercial.requestedLengthMeters, row.lengthMeters, row.length),
        lengthUnit: commercial.requestedLengthMeters != null || row.lengthMeters != null ? 'm' : row.lengthUnit,
      }),
      baseRatePerSquareMeterToman: asString(baseRate),
      totalToman: asString(amount(commercial.totalAmountToman) ?? toToman(item.totalPrice, contract.currency)),
      mandatory: enabled, mandatoryPercentage: asString(percentage),
      beforeToman: asString(base), afterToman: asString(after),
    };
  });
}

async function partnerItems(tx: Db, contract: Contract, input: { customerId: string; actor: Actor; correlationId: string }) {
  if (!contract.partnerCaseId) return [];
  const access = await authorizePartnerSalesCaseRead(tx, {
    actorId: input.actor.id, caseId: contract.partnerCaseId, correlationId: input.correlationId,
  });
  if (!access.ok) return [];
  const current = await readCurrentPartnerCaseViews(tx, contract.partnerCaseId);
  if (!current || current.row.customerContractId !== contract.id || current.row.headRevision !== contract.partnerRevision
    || current.row.integrityHash !== contract.partnerIntegrityHash) return [];
  const parsed = CustomerContractOutputSchema.safeParse(current.row.head.customerProjection);
  if (!parsed.success) return [];
  const output = parsed.data;
  const content = object(current.row.head.customerContent);
  const savedProjectName = str(output.project?.title)?.trim() ?? snapshotProjectName(content);
  const projectId = snapshotProjectId(content);
  const legacyProject = !savedProjectName && projectId ? await tx.projectAddress.findFirst({
    where: { id: projectId, customerId: input.customerId }, select: { projectName: true },
  }) : null;
  const projectName = savedProjectName ?? str(legacyProject?.projectName)?.trim() ?? null;
  const graph = current.row.head.graph;
  const print = new Map(partnerCustomerPrintDetails(output, graph).map(row => [row.productRowId, row]));
  const graphRows = new Map(records(object(graph).rows).map(row => [str(row.productRowId), row]));
  const currency = output.totals.currency;
  return output.products.filter(row => row.productType !== 'service').map(row => {
    const details = print.get(row.productRowId);
    const graphRow = graphRows.get(row.productRowId);
    const calculation = object(object(graphRow?.commercial).calculationSnapshot);
    const charges = details?.mandatory.map(charge => toToman(charge.amount, currency)) ?? [];
    const enabled = charges.length > 0 || calculation.mandatoryEnabled === true || Boolean(amount(calculation.mandatoryAmountToman)?.gt(0));
    const base = toToman(details?.materialAmount, currency);
    const after = enabled && base && charges.length && charges.every(charge => charge !== null)
      ? charges.reduce((sum, charge) => sum.plus(charge ?? 0), base) : null;
    const lineTotal = amount(row.retailLineTotal) ?? amount(row.quantity)?.mul(row.retailUnitPrice);
    return {
      id: `${contract.id}:${row.productRowId}`,
      productKey: str(graphRow?.catalogProductId, row.productCode) ?? row.description,
      name: row.description, contract: contractInfo(contract, projectName, output.contractDate, current.row.state),
      requestedWidthMeters: positiveMeasure(row.widthMeters, details?.width),
      ...measurements({ type: row.productType, unit: row.unit, quantity: row.quantity, count: row.count,
        area: row.areaSquareMeters, length: row.lengthMeters, lengthUnit: 'm' }),
      baseRatePerSquareMeterToman: materialPricedByArea(row.productType, row.unit)
        ? asString(toToman(details?.materialRate, currency)) : null,
      totalToman: asString(toToman(lineTotal, currency)),
      mandatory: enabled ? true : details?.materialAmount !== undefined ? false : null,
      mandatoryPercentage: asString(enabled ? firstAmount(details?.mandatory[0]?.percentage, calculation.mandatoryPercentage) : null),
      beforeToman: asString(base), afterToman: asString(after),
    };
  });
}

export async function readCustomerBuyerItems(tx: Db, input: {
  customerId: string; actor: Actor; includeOrdinary: boolean; correlationId: string;
}) {
  const contracts = await tx.salesContract.findMany({
    where: { customerId: input.customerId, ...salesContractAccessWhere(input.actor),
      AND: [{ OR: [
        { partnerKind: 'PARTNER_CUSTOMER' },
        ...(input.includeOrdinary ? [{ partnerKind: null, partnerCaseId: null }] : []),
      ] }] },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select,
  });
  const legacyProjectIds = new Set(contracts.flatMap(contract => {
    if (contract.partnerKind === 'PARTNER_CUSTOMER') return [];
    const data = object(contract.contractData);
    const projectId = snapshotProjectId(data);
    return projectId && !snapshotProjectName(data) ? [projectId] : [];
  }));
  const legacyProjects = legacyProjectIds.size ? await tx.projectAddress.findMany({
    where: { customerId: input.customerId, id: { in: [...legacyProjectIds] } },
    select: { id: true, projectName: true },
  }) : [];
  const projectNames = new Map(legacyProjects.map(project => [project.id, str(project.projectName)?.trim()]));
  const rows: (ReturnType<typeof ordinaryItems>[number] | Awaited<ReturnType<typeof partnerItems>>[number])[] = [];
  for (const contract of contracts) {
    if (contract.partnerKind === 'PARTNER_CUSTOMER') {
      rows.push(...await partnerItems(tx, contract, input));
    } else {
      const data = object(contract.contractData);
      const projectId = snapshotProjectId(data);
      const projectName = snapshotProjectName(data) ?? (projectId ? projectNames.get(projectId) : undefined) ?? null;
      rows.push(...ordinaryItems(contract, projectName));
    }
  }
  return rows;
}
