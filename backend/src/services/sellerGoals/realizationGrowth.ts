import { CommitmentDecimal } from '../sellerCommitments/money';
import { tehranCivilDateKey } from '../tehranBusinessCalendar';
import { evidenceRange } from './inputs';

type DateWindow = {start: Date; end: Date};
const millisecondsPerDay = 86_400_000;

export function previousGrowthPeriod(window: DateWindow) {
  const firstDay = new Date(`${tehranCivilDateKey(window.start)}T00:00:00Z`).getTime();
  const dayAfterLast = new Date(`${tehranCivilDateKey(window.end)}T00:00:00Z`).getTime();
  return evidenceRange(
    new Date(firstDay - (dayAfterLast - firstDay)),
    new Date(firstDay - millisecondsPerDay),
  );
}

export async function realizationCountGrowth(window: DateWindow, readCount: (period: DateWindow) => Promise<string | null>) {
  const previousPeriod = previousGrowthPeriod(window);

  const [current, previous] = await Promise.all([
    readCount(window),
    readCount(previousPeriod),
  ]);
  if (current === null || previous === null) return {actual: null, evidence: []};
  const actual = growthValue(current, previous);
  if (actual === null) return {actual: null, evidence: []};
  return {
    actual,
    evidence: [
      {id: 'current-period', occurredAt: window.start, reference: 'تعداد تحقق فروش در بازهٔ هدف', value: new CommitmentDecimal(actual).plus(100).toFixed(), note: current},
      {id: 'previous-period', occurredAt: previousPeriod.start, reference: 'تعداد تحقق فروش در بازهٔ مبنا', value: '-100', note: previous},
    ],
  };
}

export function growthValue(current: string | number, previous: string | number) {
  const baseline = new CommitmentDecimal(previous);
  return baseline.gt(0) ? new CommitmentDecimal(current).times(100).div(baseline).toDecimalPlaces(2).minus(100).toFixed() : null;
}
