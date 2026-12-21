export type Portion = { contractId: string; amountRials: bigint; contractNumber: string };
type Source = { originId: string; contractId: string; availableRials: bigint; check: boolean };
export type Selection = { contractId: string; amountRials: string; order: string[] };

export class InvalidReservation extends Error {}

export function planReservations(portions: Portion[], sources: Source[], selections?: Selection[]) {
  if (selections !== undefined && (!Array.isArray(selections) || selections.length !== portions.length))
    throw new InvalidReservation();
  return portions.map(({ contractId, amountRials }, index) => {
    const eligible = sources.filter(row => row.contractId === contractId)
      .sort((a,b) => Number(a.check) - Number(b.check));
    const choice = selections?.[index];
    if (selections && (choice?.contractId !== contractId || typeof choice.amountRials !== 'string'
      || !/^(0|[1-9]\d{0,19})$/.test(choice.amountRials) || BigInt(choice.amountRials) > amountRials
      || !Array.isArray(choice.order) || choice.order.length !== eligible.length
      || new Set(choice.order).size !== eligible.length || eligible.some(row => !choice.order.includes(row.originId))))
      throw new InvalidReservation();
    if (choice) eligible.sort((a,b) => choice.order.indexOf(a.originId) - choice.order.indexOf(b.originId));
    const target = choice ? BigInt(choice.amountRials) : amountRials;
    let remaining = target;
    const shares = eligible.map(row => {
      const amount = remaining < row.availableRials ? remaining : row.availableRials;
      remaining -= amount;
      return amount.toString();
    });
    if (choice && remaining) throw new InvalidReservation();
    return { contractId, amountRials: (target - remaining).toString(), order: eligible.map(row => row.originId), shares };
  });
}
