import { roundContractPayableTotal } from '@sabalanerp/contract-product-graph';
import { ExactQuantityDecimal as Decimal } from './exactQuantity';
import { stoneReturnEvidenceRecord as record } from './projectReturnDispatch';
import { StoneReturnAllocationError, stoneReturnSourceKey, type AllocationSource } from './stoneReturnAllocationRules';
import type { ProjectReturnServiceRate } from './projectReturnServiceRates';

export type ProjectReturnPriceLine = {
  length: string | null; count: string | null; quantity: string; unit: string;
  rate?: string; sourceIndex?: number; amount: string; mandatoryPercents: string[];
  services: Array<{ name: string; unit: string; rate: string; quantity: string; amount: string }>;
};

type PricingCandidate = AllocationSource & {
  originalInvoicedQuantity: string;
  mandatory?: Array<{ percent: string }>;
  serviceRates?: ProjectReturnServiceRate[];
};

const round = (quantity: string) => BigInt(roundContractPayableTotal(quantity, 'IRR').roundedAmount);

export type ReturnSharePrice = {
  redeliveryAgreement?: import('./projectReturnRedelivery').Agreement;
  netRateRials?: string | null;
  soldQuantity?: string;
  selectedServices?: ProjectReturnServiceRate[];
  serviceIndexes?: number[];
};

type PricingInput = {
  unit: string; healthyCalculation: unknown; effectiveWidthMeters?: string | null;
  allocatedQuantity: string; rate: string | null;
  rows: Array<AllocationSource & ReturnSharePrice & { quantity: string }>; candidates: PricingCandidate[];
  complete: boolean; legacy: boolean;
  receivedServices?: string[];
};

export function projectReturnPricing(input: PricingInput) {
  if (input.rate !== null) return priceAtRate(input, input.rate);
  const lines: ProjectReturnPriceLine[] = [];
  const missingRates: string[] = [];
  let total = 0n;
  for (const [sourceIndex, row] of input.rows.entries()) {
    if (!row.netRateRials || !row.soldQuantity || !row.selectedServices) {
      return { amount: null, lines: [], missingRates };
    }
    const source = input.candidates.find(candidate => stoneReturnSourceKey(candidate) === stoneReturnSourceKey(row));
    const share = priceAtRate({ ...input, allocatedQuantity: row.quantity,
      complete: input.complete && input.rows.length === 1, legacy: false, receivedServices: [],
      rows: [row], candidates: [{ ...row, originalInvoicedQuantity: row.soldQuantity,
        mandatory: source?.mandatory, serviceRates: row.selectedServices }] }, row.netRateRials);
    missingRates.push(...share.missingRates);
    lines.push(...share.lines.map(line => ({ ...line, rate: row.netRateRials!, sourceIndex })));
    total += BigInt(share.amount ?? '0');
  }
  return { lines, amount: missingRates.length ? null : total.toString(), missingRates };
}

function priceAtRate(input: PricingInput, rate: string) {
  const { unit, candidates } = input;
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

// Match the allocation ledger's scale and final eligible row remainder.
// The approved discount basis excludes tools and finishings.
export function netMaterialRate(input: {
  material: string; mandatory: string; sold: string; width: string;
  discount: string; eligibleBases: string[]; index: number;
}) {
  const bases = input.eligibleBases.map(amount => new Decimal(amount));
  const total = bases.reduce((sum, amount) => sum.plus(amount), new Decimal(0));
  const discount = new Decimal(input.discount);
  const area = new Decimal(input.sold).mul(input.width);
  if (!area.gt(0) || discount.gt(total) || discount.lt(0)) return null;
  let remainder = discount;
  let net = new Decimal(input.material).plus(input.mandatory);
  bases.forEach((basis, index) => {
    const share = index === bases.length - 1 ? remainder
      : discount.mul(basis).div(total).toDecimalPlaces(12, Decimal.ROUND_DOWN);
    remainder = remainder.minus(share);
    if (input.index === index) net = net.minus(share);
  });
  return net.gte(0) ? net.div(area).toFixed() : null;
}

export function selectReturnServices(services: ProjectReturnServiceRate[], indexes: number[]) {
  if (!Array.isArray(indexes) || new Set(indexes).size !== indexes.length ||
      indexes.some(i => !Number.isSafeInteger(i) || !services[i]?.rate)) {
    throw new StoneReturnAllocationError(400, 'خدمت انتخابی یا نرخ آن در مرجع فروش معتبر نیست.');
  }
  return indexes.map(i => services[i]);
}
