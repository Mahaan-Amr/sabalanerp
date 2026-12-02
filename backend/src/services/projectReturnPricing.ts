import { roundContractPayableTotal } from '@sabalanerp/contract-product-graph';
import { ExactQuantityDecimal as Decimal } from './exactQuantity';
import { stoneReturnEvidenceRecord as record } from './projectReturnDispatch';
import { stoneReturnSourceKey, type AllocationSource } from './stoneReturnAllocationRules';
import type { ProjectReturnServiceRate } from './projectReturnServiceRates';

export type ProjectReturnPriceLine = {
  length: string | null; count: string | null; quantity: string; unit: string;
  amount: string; mandatoryPercents: string[];
  services: Array<{ name: string; unit: string; rate: string; quantity: string; amount: string }>;
};

type PricingCandidate = AllocationSource & {
  originalInvoicedQuantity: string;
  mandatory?: Array<{ percent: string }>;
  serviceRates?: ProjectReturnServiceRate[];
};

const round = (quantity: string) => BigInt(roundContractPayableTotal(quantity, 'IRR').roundedAmount);

export function projectReturnPricing(input: {
  unit: string; healthyCalculation: unknown; effectiveWidthMeters?: string | null;
  allocatedQuantity: string; rate: string;
  rows: Array<AllocationSource & { quantity: string }>; candidates: PricingCandidate[];
  complete: boolean; legacy: boolean;
  receivedServices?: string[];
}) {
  const { unit, rate, candidates } = input;
  const linear = unit === 'meter';
  const width = new Decimal(linear ? input.effectiveWidthMeters! : '1');
  const allocated = new Decimal(input.allocatedQuantity);
  const calculation = record(input.healthyCalculation);
  const groups = !input.legacy && linear && input.complete && Array.isArray(calculation.rows)
    ? calculation.rows.map(record) : [];
  const measures = groups.length ? groups.map(group => ({
    length: String(group.length), count: String(group.pieceCount), measured: new Decimal(String(group.length)).mul(String(group.pieceCount)),
  })) : [{
    length: linear ? (input.complete && !input.legacy && typeof calculation.khatRas === 'string' ? calculation.khatRas : allocated.toFixed()) : null,
    count: input.complete && typeof calculation.pieceCount === 'string' ? calculation.pieceCount : unit === 'count' ? allocated.toFixed() : null,
    measured: allocated,
  }];
  const candidateByKey = new Map(candidates.map(candidate => [stoneReturnSourceKey(candidate), candidate]));
  const sources = input.rows.map(row => ({ candidate: candidateByKey.get(stoneReturnSourceKey(row)), quantity: new Decimal(row.quantity) }));
  const mandatoryPercents = [...new Set(sources.flatMap(({ candidate }) => candidate?.mandatory?.map(charge => charge.percent) ?? []))];
  const serviceGroups = new Map<string, { name: string; unit: string; rate: string; quantity: InstanceType<typeof Decimal>; billed: bigint }>();
  const missingRates = new Set<string>();
  if (!input.legacy) for (const { candidate, quantity } of sources) {
    if (!candidate) continue;
    if (!candidate.serviceRates?.length) {
      for (const name of input.receivedServices ?? []) missingRates.add(name);
      continue;
    }
    const sold = new Decimal(candidate.originalInvoicedQuantity);
    for (const service of candidate.serviceRates) {
      if (service.rate === null) {
        missingRates.add(service.name);
        continue;
      }
      // Use the physical return measurements for like dimensions. A sealed service quantity
      // supplies the conversion for along-edge work or unlike dimensions.
      const native = service.unit === unit ? new Decimal(1)
        : linear && service.unit === 'squareMeter' ? width : null;
      const ratio = service.soldQuantity && sold.gt(0) && !(linear && service.unit === 'squareMeter')
        ? new Decimal(service.soldQuantity).div(sold) : native;
      if (ratio === null) {
        missingRates.add(service.name);
        continue;
      }
      const key = JSON.stringify([service.name, service.unit, service.rate]);
      const combined = serviceGroups.get(key) ?? { name: service.name, unit: service.unit, rate: service.rate, quantity: new Decimal(0), billed: 0n };
      combined.quantity = combined.quantity.plus(quantity.mul(ratio));
      serviceGroups.set(key, combined);
    }
  }

  let measured = new Decimal(0);
  let billedStone = 0n;
  const lines: ProjectReturnPriceLine[] = measures.map(({ length, count, measured: current }) => {
    measured = measured.plus(current);
    const cumulativeStone = round(measured.mul(width).mul(rate).toFixed());
    const stone = cumulativeStone - billedStone;
    billedStone = cumulativeStone;
    const services = [...serviceGroups.values()].map(service => {
      const amount = round(service.quantity.mul(measured).div(allocated).mul(service.rate).toFixed());
      const shownAmount = amount - service.billed;
      service.billed = amount;
      return { name: service.name, unit: service.unit, rate: service.rate,
        quantity: service.quantity.mul(current).div(allocated).toDecimalPlaces(9).toFixed(), amount: shownAmount.toString() };
    });
    return { length, count, quantity: current.mul(width).toFixed(), unit: linear ? 'squareMeter' : unit,
      amount: stone.toString(), mandatoryPercents, services };
  });
  const total = [...serviceGroups.values()].reduce((sum, service) => sum + service.billed, billedStone);
  return { lines, amount: missingRates.size ? null : total.toString(), missingRates: [...missingRates] };
}
