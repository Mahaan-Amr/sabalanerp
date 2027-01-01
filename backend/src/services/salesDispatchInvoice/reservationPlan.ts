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

type ExitSource = Source & { missedAtIssue?: boolean; currentRials: string; createdAt: Date; occurredAt: Date };

type ExitMovement = { id: string; originId: string | null; kind: string; createdAt: Date; occurredAt: Date };

export function planExitReservations(portions: Portion[], sources: ExitSource[],
  trip: { issuedAt: Date; exitedAt: Date; manual: boolean; movements: readonly ExitMovement[]; groupMovementIds?: ReadonlySet<string> }) {
  // A manual plan (even zero) is binding. Never backfill from later, backdated
  // designations when reconciling a past exit.
  if (trip.manual || trip.issuedAt > trip.exitedAt) return;
  const uncovered = portions.map(portion => {
    const held = sources.filter(row => row.contractId === portion.contractId)
      .reduce((sum, row) => sum + BigInt(row.currentRials), 0n);
    return { ...portion, amountRials: portion.amountRials - held };
  });
  // A delayed group writes at posting time. Sibling reservations and consumption
  // already reduce availability. Only exempt their exact IDs at this physical exit.
  const changedLater = new Set(trip.movements.filter(row => {
    const sibling = trip.groupMovementIds?.has(row.id) && row.occurredAt.getTime() === trip.exitedAt.getTime()
      && (row.kind === 'RESERVE' || row.kind === 'CONSUME');
    return !sibling && (row.createdAt > trip.exitedAt || row.occurredAt > trip.exitedAt);
  }).map(row => row.originId));
  const eligible = sources.filter(row => !changedLater.has(row.originId) && (row.createdAt >= trip.issuedAt || row.missedAtIssue)
    && row.createdAt <= trip.exitedAt
    && row.occurredAt <= trip.exitedAt && row.availableRials > BigInt(row.currentRials))
    .map(row => ({ ...row, availableRials: row.availableRials - BigInt(row.currentRials) }));
  if (uncovered.some(row => row.amountRials < 0n)) return;
  const extra = planReservations(uncovered, eligible);
  if (!extra.some(row => BigInt(row.amountRials) > 0n)) return;
  // Record the complete source order for future invoice reductions.
  const combined = sources.map(row => {
    const part = extra.find(item => item.contractId === row.contractId);
    const added = part?.shares[part.order.indexOf(row.originId)] ?? '0';
    return { ...row, availableRials: BigInt(row.currentRials) + BigInt(added) };
  });
  return planReservations(portions, combined.filter(row => row.availableRials > 0n));
}
