import { tomanMoney, ZERO } from './customerAllocationPlan';

type AllocationAmounts = {
  sourceAllocations: Array<{ allocations: Array<{ amountRials: string }> }>;
  designations?: Array<{ amountRials: string }>;
};

export function allocationCommandTotal(command: AllocationAmounts) {
  return (command.designations ?? []).reduce((total, row) => total + BigInt(row.amountRials), ZERO)
    + command.sourceAllocations.reduce((total, source) =>
      total + source.allocations.reduce((sum, line) => sum + BigInt(line.amountRials), ZERO), ZERO);
}

export function pendingAllocationSummary(
  command: AllocationAmounts & { occurredAt: string },
  ownerId: string | undefined,
  user: { id: string; firstName: string; lastName: string } | null,
  canAllocate: boolean,
) {
  if (!canAllocate || !user || !ownerId || ownerId !== user.id) return undefined;
  const operation = new Date(command.occurredAt);
  return {
    amount: tomanMoney(allocationCommandTotal(command)),
    owner: [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'شما',
    time: Number.isFinite(operation.getTime()) ? operation.toLocaleString('fa-IR', {
      timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }) : 'زمان نامشخص',
  };
}
