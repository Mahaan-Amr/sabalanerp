import { createHash } from 'node:crypto';
import { partnerPhysicalPrintDetails } from '../utils/partnerProductPrint';
import { projectReturnWidth } from './projectReturnArea';
import { stoneReturnEvidenceRecord as record } from './projectReturnDispatch';

export const emptyProjectReturnDetails = () => ({ tools: [], finishings: [], motherWidthMeters: null } as ProjectReturnProductDetails);
export type ProjectReturnProductDetails = {
  tools: string[]; finishings: string[]; motherWidthMeters: string | null;
  requestedWidthMeters?: string | null;
};
const records = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
const unique = (values: Array<string | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))].sort();

export function directProjectReturnDetails(snapshot: Record<string, unknown>, unit: string): ProjectReturnProductDetails {
  const meta = record(snapshot.meta);
  const plan = record(snapshot.smartCutPlan);
  const requestedWidth = projectReturnWidth(snapshot.requestedWidthMeters, 'm')
    ?? projectReturnWidth(plan.requestedWidthCm, 'cm')
    ?? projectReturnWidth(snapshot.widthMeters, 'm')
    ?? projectReturnWidth(snapshot.width, snapshot.widthUnit);
  const tools = [...records(snapshot.tools), ...records(meta.tools)];
  const services = records(snapshot.appliedSubServices).filter(row => row.edges || row.selectedEdges || row.targetEdges);
  return {
    tools: unique([
      ...tools.filter(row => row.isGeneratedCutTool !== true && row.isAutoCut !== true && !(typeof row.toolId === 'string' && /^cut-(cross|longitudinal)-/.test(row.toolId)))
        .map(row => text(row.namePersian, row.name, row.toolCode, row.code, row.toolId)),
      ...services.map(row => text(record(row.subService).namePersian, record(row.subService).name, row.name, row.code)),
    ]),
    finishings: unique([
      text(snapshot.finishingName, record(meta.finishing).name, snapshot.finishingCode, snapshot.finishingId),
      ...records(snapshot.finishings).map(row => text(row.namePersian, row.name, row.code, row.finishingId)),
    ]),
    motherWidthMeters: unit === 'meter' || unit === 'squareMeter' ? projectReturnWidth(snapshot.motherWidthMeters, 'm')
      ?? projectReturnWidth(plan.sourceWidthCm, 'cm')
      ?? projectReturnWidth(snapshot.originalWidth, 'cm') : null,
    ...(requestedWidth && { requestedWidthMeters: requestedWidth }),
  };
}

export function partnerProjectReturnDetails(productRowId: string, graph: unknown, unit: string): ProjectReturnProductDetails {
  const details = partnerPhysicalPrintDetails(productRowId, graph);
  const row = records(record(graph).rows).find(row => row.productRowId === productRowId);
  const commercial = record(row?.commercial);
  const catalog = records(record(graph).catalogSnapshots).find(entry => entry.catalogProductId === row?.catalogProductId
    && entry.snapshotVersion === row?.catalogSnapshotVersion);
  const legacy = directProjectReturnDetails(record(commercial.legacySnapshot), unit);
  const requestedWidth = projectReturnWidth(commercial.requestedWidthMeters, 'm') ?? legacy.requestedWidthMeters;
  const sourceWidths = unique(details?.sources.map(source => projectReturnWidth(source.width, 'm') ?? undefined) ?? []);
  return {
    tools: unique([...legacy.tools, ...(details?.operations.filter(row => row.category === 'ابزار').map(row => row.name) ?? [])]),
    finishings: unique([...legacy.finishings, ...(details?.operations.filter(row => row.category === 'پرداخت سنگ').map(row => row.name) ?? [])]),
    motherWidthMeters: (unit !== 'meter' && unit !== 'squareMeter') || sourceWidths.length > 1 ? null : sourceWidths[0]
      ?? projectReturnWidth(record(commercial.calculationSnapshot).motherWidthMeters, 'm')
      ?? projectReturnWidth(record(catalog?.facts).motherWidthMeters, 'm') ?? legacy.motherWidthMeters,
    ...(requestedWidth && { requestedWidthMeters: requestedWidth }),
  };
}

// A receipt can cover several orders cut to different widths from the same stock.
export const projectReturnConfigurationKey = ({ requestedWidthMeters: _orderWidth, ...details }: ProjectReturnProductDetails) =>
  createHash('sha256').update(JSON.stringify(details)).digest('hex');
