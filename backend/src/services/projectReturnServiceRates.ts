import { historicalServicePrintData } from './salesDispatchInvoice/historicalServices';
import { partnerPhysicalPrintDetails, partnerWholesalePrintDetails } from '../utils/partnerProductPrint';
import type { WholesalePricingBreakdown } from '@sabalanerp/partner-sales-contracts';
import type { Prisma } from '@prisma/client';
import { stoneReturnEvidenceRecord as record } from './projectReturnDispatch';

export type ProjectReturnServiceRate = { name: string; unit: string; rate: string | null; soldQuantity?: string };
const array = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim();
const unit = (value: unknown, fallback: string) => {
  if (['m', 'meter', 'length', 'متر طول'].includes(String(value))) return 'meter';
  if (['m2', 'm²', 'squareMeter', 'squareMeters', 'متر مربع', 'مترمربع'].includes(String(value))) return 'squareMeter';
  if (['count', 'piece', 'عدد'].includes(String(value))) return 'count';
  return fallback;
};
const quantity = (...values: unknown[]) => {
  const value = values.find(v => (typeof v === 'string' || typeof v === 'number') && /^\d+(\.\d+)?$/.test(String(v)));
  return value == null ? undefined : String(value);
};

export async function directProjectReturnServiceRates(tx: Prisma.TransactionClient, snapshot: Record<string, unknown>, currency?: string) {
  const decorated = record(await historicalServicePrintData(tx, { products: [snapshot] }, 'IRR', currency));
  const row = array(decorated.products)[0];
  const meta = record(row.meta);
  const services = new Map<string, ProjectReturnServiceRate>();
  const add = (name: string | undefined, serviceUnit: string, rate: unknown, soldQuantity: string | undefined,
    identity?: string, edges?: unknown) => {
    if (!name) return;
    const edgeKey = Array.isArray(edges) ? edges.map(String).sort() : [];
    const key = JSON.stringify([identity ?? name, serviceUnit, edgeKey]);
    const entry = { name, unit: serviceUnit, rate: quantity(rate) ?? null, soldQuantity };
    if (!services.has(key) || services.get(key)?.rate === null) services.set(key, entry);
  };
  for (const tool of [...array(row.tools), ...array(meta.tools)]) {
    if (tool.isGeneratedCutTool === true || tool.isAutoCut === true || /^cut-(cross|longitudinal)-/.test(String(tool.toolId))) continue;
    add(text(tool.namePersian, tool.name, tool.code, tool.toolId), unit(tool.calculationBase, 'meter'), tool.dispatchHistoricalRate,
      quantity(tool.computedMeters, tool.meters, tool.amount), text(tool.toolId, tool.sourceId, tool.id),
      tool.edges ?? tool.selectedEdges ?? tool.targetEdges);
  }
  for (const operation of array(row.appliedSubServices)) {
    if (!operation.edges && !operation.selectedEdges && !operation.targetEdges) continue;
    const saved = record(operation.subService);
    add(text(saved.namePersian, saved.name, operation.name, saved.code, operation.code),
      unit(operation.calculationBase ?? saved.calculationBase, 'meter'), operation.dispatchHistoricalRate,
      quantity(operation.quantity, operation.meter), text(operation.subServiceId, saved.id),
      operation.edges ?? operation.selectedEdges ?? operation.targetEdges);
  }
  const mainFinishing = record(meta.finishing);
  add(text(row.finishingName, mainFinishing.name, row.finishingCode, row.finishingId),
    unit(row.finishingCalculationBase ?? mainFinishing.calculationBase, 'squareMeter'),
    row.dispatchHistoricalFinishingRate, quantity(row.finishingQuantity, row.finishingSquareMeters, mainFinishing.quantity),
    text(row.finishingId, mainFinishing.id), row.finishingTargetEdges ?? mainFinishing.targetEdges);
  for (const finishing of array(row.finishings)) {
    add(text(finishing.name, finishing.code, finishing.finishingId), unit(finishing.calculationBase, 'squareMeter'),
      finishing.dispatchHistoricalRate, quantity(finishing.quantity), text(finishing.finishingId, finishing.id), finishing.targetEdges);
  }
  return [...services.values()];
}

export function partnerProjectReturnServiceRates(graph: unknown, rowId: string, sold: string, pricing?: WholesalePricingBreakdown) {
  const physical = partnerPhysicalPrintDetails(rowId, graph);
  if (!physical) return [];
  const details = pricing ? partnerWholesalePrintDetails(physical, pricing, sold) : physical;
  return details.operations.filter(operation => ['ابزار', 'پرداخت سنگ'].includes(operation.category)).map(operation => ({
    name: operation.name, unit: unit(operation.unit, operation.category === 'ابزار' ? 'meter' : 'squareMeter'),
    rate: operation.rate ?? null, soldQuantity: operation.quantity,
  }));
}
